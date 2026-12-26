/**
 * @fileoverview Exercise exact-title lookup and its continuation boundary on Finlex list pages.
 * @module tests/integration/finlex-title-resolution.int.test
 */

import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { getDocument, pageDocuments } from '@/services/finlex/client.js';
import {
  derivedStatuteTitle,
  isRenamedAct,
  resolveStatute,
  stripTrailingParenthetical,
} from '@/services/finlex/identity.js';
import { expressionUri, parseDocuments } from '@/services/finlex/xml.js';
import { base, expectTextParity, expression, page, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

const title = 'Koeasetuksen muuttamisesta';

async function lookupTitle(year: number, count: number) {
  const paths = Array.from(
    { length: count },
    (_, i) => `/akn/fi/act/statute/${year}/${i + 1}/fin@`,
  );
  const cursors: (string | null)[] = [];
  let pages = 0;
  let documents = 0;
  const http = createFetchMock([], {
    onUnhandled(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/list')) {
        expect(url.searchParams.get('titleContains')).toBe(title);
        const cursor = url.searchParams.get('lastSeen');
        cursors.push(cursor);
        const offset = cursor === null ? 0 : paths.indexOf(cursor) + 1;
        if (cursor !== null && offset === 0) throw new Error('Invalid continuation path.');
        return Response.json(
          paths
            .slice(offset, offset + 10)
            .map((path) => ({ akn_uri: `http://data.finlex.fi${path}` })),
        );
      }
      if (url.pathname.endsWith('/act/statute')) {
        expect(url.searchParams.get('titleContains')).toBe(title);
        const cursor = url.searchParams.get('lastSeen');
        const offset = cursor === null ? 0 : paths.indexOf(cursor) + 1;
        pages++;
        return page(
          ...paths.slice(offset, offset + 10).map((path) => {
            const name = path === paths.at(-1) ? title : `${title} ja voimaantulosta`;
            return expression(path, `<preface><p><docTitle>${name}</docTitle></p></preface>`);
          }),
        );
      }
      const path = url.pathname.slice(url.pathname.indexOf('/akn/'));
      if (!paths.includes(path)) throw new Error(`Unexpected expression: ${path}`);
      documents++;
      const name = path === paths.at(-1) ? title : `${title} ja voimaantulosta`;
      return new Response(
        expression(path, `<preface><p><docTitle>${name}</docTitle></p></preface>`),
      );
    },
  });
  http.install();
  try {
    const run = await runToolContract(lookupCitationTool, { citations: [`SK ${title}`] });
    expectTextParity(run);
    return { result: run.structuredContent, cursors, pages, documents };
  } finally {
    http.restore();
  }
}

describe('exact statute titles', () => {
  it('resolves the last exact match in a complete three-page result from XML list pages (#102)', async () => {
    const { result, cursors, pages, documents } = await lookupTitle(1927, 30);
    expect(result).toMatchObject({ results: [{ status: 'found', number: '30/1927' }] });
    expect(cursors).toEqual([
      null,
      '/akn/fi/act/statute/1927/10/fin@',
      '/akn/fi/act/statute/1927/20/fin@',
      '/akn/fi/act/statute/1927/30/fin@',
    ]);
    expect(pages).toBe(3);
    expect(documents).toBe(0);
  });

  it('reports a broad title without returning partial evidence or fetching pages/individual acts', async () => {
    const { result, cursors, pages, documents } = await lookupTitle(1928, 31);
    expect(result).toMatchObject({
      results: [
        {
          status: 'not_found',
          stage: 'lookup',
          guidance: expect.stringContaining('filaw_search_statutes'),
        },
      ],
    });
    expect(cursors).toHaveLength(4);
    expect(pages).toBe(0);
    expect(documents).toBe(0);
  });

  it('resolves Skjutvapenlag (9 candidates) in 3 requests, fetches PDF stubs, and falls back on oversized/Timeout while propagating abort (#102)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const skjutPaths = [
      `${consRoot}/1998/1/swe@20260001`,
      ...Array.from({ length: 8 }, (_, i) => `${consRoot}/200${i + 1}/${10 + i}/swe@20260001`),
    ];
    const qSkjut = 'limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Skjutvapenlag';
    const pdfUri = `${enactedRoot}/2025/501/fin@`;
    const otherPdfUri = `${enactedRoot}/2025/502/fin@`;
    const qPdf = 'limit=10&langAndVersion=fin%40&sortBy=number&titleContains=PdfTestilaki';

    const http = stubFinlex([
      {
        match: `${base + consRoot}/list?${qSkjut}`,
        respond: Response.json(skjutPaths.map((akn_uri) => ({ akn_uri }))),
      },
      {
        match: `${base + consRoot}?${qSkjut}`,
        respond: page(
          ...skjutPaths.map((uri, i) =>
            expression(
              uri,
              `<preface><p><docTitle>${i === 0 ? 'Skjutvapenlag' : `Lag om ändring av skjutvapenlagen ${i}`}</docTitle></p></preface>`,
            ),
          ),
        ),
      },
      {
        match: `${base + consRoot}/1998/1/swe@latest`,
        respond: new Response(
          expression(
            `${consRoot}/1998/1/swe@20260001`,
            '<preface><p><docTitle>Skjutvapenlag</docTitle></p></preface><body><p>1 §</p></body>',
          ),
        ),
      },
      // as_enacted PDF stub match must call fetchDocument for full XML; non-matching PDF stub does not.
      {
        match: `${base + enactedRoot}/list?${qPdf}`,
        respond: Response.json([{ akn_uri: pdfUri }, { akn_uri: otherPdfUri }]),
      },
      {
        match: `${base + enactedRoot}?${qPdf}`,
        respond: page(
          expression(
            pdfUri,
            '<preface><p><docTitle>PdfTestilaki</docTitle></p></preface><body><componentRef src="main.pdf"/></body>',
            { format: 'pdf' },
          ),
          expression(
            otherPdfUri,
            '<preface><p><docTitle>PdfTestilaki muu</docTitle></p></preface><body><componentRef src="main.pdf"/></body>',
            { format: 'pdf' },
          ),
        ),
      },
      {
        match: base + pdfUri,
        respond: new Response(
          expression(
            pdfUri,
            '<preface><p><docTitle>PdfTestilaki</docTitle></p></preface><body><section><num>1 §</num><p>Full XML</p></section></body>',
          ),
        ),
      },
    ]);
    try {
      const signal = new AbortController().signal;
      // 1. Skjutvapenlag: 1 /list + 1 XML page + 1 @latest GET = 3 requests.
      const skjut = await resolveStatute('Skjutvapenlag', 'consolidated', 'swe', signal);
      expect(skjut).toMatchObject({ status: 'found', number: '1/1998' });
      expect(http.calls).toHaveLength(3);

      // 2. as_enacted PDF stub: 1 /list + 1 XML page + 1 full XML GET for matched stub (0 for unmatched stub).
      const beforePdf = http.calls.length;
      const pdfRes = await resolveStatute('PdfTestilaki', 'as_enacted', 'fin', signal);
      expect(pdfRes).toMatchObject({ status: 'found', number: '501/2025', uri: pdfUri });
      expect(http.calls.slice(beforePdf)).toHaveLength(3);
      expect(http.calls.some(({ request }) => request.url === base + otherPdfUri)).toBe(false);

      // 3. Fallback on finlex_response_too_large and Timeout, and rethrow caller AbortSignal.
      const fallbackUri = `${enactedRoot}/2024/601/fin@`;
      const fallbackXml = parseDocuments(
        expression(fallbackUri, '<preface><p><docTitle>Fallbacklaki</docTitle></p></preface>'),
      )[0];
      const fetched: string[] = [];
      const mockList = async () => [{ akn_uri: fallbackUri }];
      const mockDoc = async (uri: string) => {
        fetched.push(uri);
        return fallbackXml;
      };
      const resOversized = await resolveStatute(
        'Fallbacklaki',
        'as_enacted',
        'fin',
        signal,
        undefined,
        mockDoc,
        mockList,
        async () => {
          throw serializationError('Too large', { reason: 'finlex_response_too_large' });
        },
      );
      expect(resOversized).toMatchObject({ status: 'found', number: '601/2024' });
      expect(fetched).toEqual([fallbackUri]);

      fetched.length = 0;
      const resTimeout = await resolveStatute(
        'Fallbacklaki',
        'as_enacted',
        'fin',
        signal,
        undefined,
        mockDoc,
        mockList,
        async () => {
          throw timeout('Page timed out');
        },
      );
      expect(resTimeout).toMatchObject({ status: 'found', number: '601/2024' });
      expect(fetched).toEqual([fallbackUri]);

      const aborted = new AbortController();
      aborted.abort(new Error('caller cancelled'));
      await expect(
        resolveStatute(
          'Fallbacklaki',
          'as_enacted',
          'fin',
          aborted.signal,
          undefined,
          mockDoc,
          mockList,
          async () => {
            throw new McpError(JsonRpcErrorCode.Timeout, 'timeout after abort');
          },
        ),
      ).rejects.toThrow('caller cancelled');
    } finally {
      http.restore();
    }
  });

  it('never poisons @latest cache from pageDocuments and resolves renamed acts (including trailing parentheticals) to @latest with notice (#96)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const old917 = `${consRoot}/2014/917/fin@20171115`;
    const latest917 = `${consRoot}/2014/917/fin@20260527`;
    const old132 = `${consRoot}/1999/132/fin@20230752`;
    const latest132 = `${consRoot}/1999/132/fin@20261308`;
    const oldSwe917 = `${consRoot}/2014/917/swe@20171115`;
    const latestSwe917 = `${consRoot}/2014/917/swe@20260527`;
    const unrenamedParen = `${consRoot}/2021/888/fin@20210888`;
    const makeRenamed = (uri: string, docTitle: string, note: string) =>
      `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act contains="multipleVersions" name="main"><meta><identification source="#organization_fi.finlex"><FRBRExpression><FRBRuri value="${uri}"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification><proprietary source="#organization_fi.finlex"><finlex:isInForce value="true"/><finlex:noteEditorial>${note}</finlex:noteEditorial></proprietary></meta><preface><p><docTitle>${docTitle}</docTitle></p></preface><body><p>Teksti.</p></body></act></akomaNtoso>`;

    const http = stubFinlex([
      // Cache poisoning check: pageDocuments on 917/2014 must not overwrite @latest
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Tietoyhteiskuntakaari`,
        respond: page(
          makeRenamed(old917, 'Tietoyhteiskuntakaari', 'nimike muutettu L:lla 68/2018'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Tietoyhteiskuntakaari`,
        respond: Response.json([{ akn_uri: old917 }]),
      },
      {
        match: `${base + consRoot}/2014/917/fin@latest`,
        respond: new Response(
          makeRenamed(
            latest917,
            'Laki sähköisen viestinnän palveluista',
            'nimike muutettu L:lla 68/2018',
          ),
        ),
      },
      // Swedish renamed act
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Informationssamh%C3%A4llsbalk`,
        respond: Response.json([{ akn_uri: oldSwe917 }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Informationssamh%C3%A4llsbalk`,
        respond: page(
          makeRenamed(oldSwe917, 'Informationssamhällsbalk', 'rubrik ändrats genom L 68/2018'),
        ),
      },
      {
        match: `${base + consRoot}/2014/917/swe@latest`,
        respond: new Response(
          makeRenamed(
            latestSwe917,
            'Lag om tjänster inom elektronisk kommunikation',
            'rubrik ändrats genom L 68/2018',
          ),
        ),
      },
      // Trailing parenthetical on renamed act 132/1999
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Maank%C3%A4ytt%C3%B6-+ja+rakennuslaki`,
        respond: Response.json([{ akn_uri: old132 }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Maank%C3%A4ytt%C3%B6-+ja+rakennuslaki`,
        respond: page(
          makeRenamed(
            old132,
            'Maankäyttö- ja rakennuslaki (Alueidenkäyttölaki)',
            'nimike muutettu L:lla 752/2023',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=Maank%C3%A4ytt%C3%B6-+ja+rakennuslaki&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + consRoot}/1999/132/fin@latest`,
        respond: new Response(
          makeRenamed(latest132, 'Alueidenkäyttölaki', 'nimike muutettu L:lla 752/2023'),
        ),
      },
      // Current title of renamed act 132/1999: NO notice
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Alueidenk%C3%A4ytt%C3%B6laki`,
        respond: Response.json([{ akn_uri: latest132 }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Alueidenk%C3%A4ytt%C3%B6laki`,
        respond: page(
          makeRenamed(latest132, 'Alueidenkäyttölaki', 'nimike muutettu L:lla 752/2023'),
        ),
      },
      // Unrenamed act with trailing parenthetical must NOT strip parenthetical
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Testilaki`,
        respond: Response.json([{ akn_uri: unrenamedParen }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Testilaki`,
        respond: page(
          expression(
            unrenamedParen,
            '<preface><p><docTitle>Testilaki (lisäys)</docTitle></p></preface>',
          ),
        ),
      },
    ]);
    try {
      const signal = new AbortController().signal;
      // Prime @latest, then call pageDocuments with superseded 2017 row, then re-read @latest.
      const before = await getDocument(`${consRoot}/2014/917/fin@latest`, signal);
      expect(before && expressionUri(before)).toBe(latest917);
      await pageDocuments(
        'statute-consolidated',
        {
          limit: 10,
          langAndVersion: 'fin@latest',
          sortBy: 'number',
          titleContains: 'Tietoyhteiskuntakaari',
        },
        signal,
      );
      const after = await getDocument(`${consRoot}/2014/917/fin@latest`, signal);
      expect(after && expressionUri(after)).toBe(latest917);

      // filaw_lookup_citation surfaces notice for former titles and omits notice for current title.
      const lookup = await runToolContract(lookupCitationTool, {
        citations: [
          'Tietoyhteiskuntakaari',
          'Maankäyttö- ja rakennuslaki',
          'Alueidenkäyttölaki',
          'Testilaki',
        ],
      });
      expectTextParity(lookup);
      const parsed = lookupCitationTool.output.parse(lookup.structuredContent);
      expect(parsed.results[0]).toMatchObject({
        status: 'found',
        number: '917/2014',
        uri: latest917,
        title: 'Laki sähköisen viestinnän palveluista',
        notice: expect.stringContaining('Laki sähköisen viestinnän palveluista'),
      });
      expect(parsed.results[1]).toMatchObject({
        status: 'found',
        number: '132/1999',
        uri: latest132,
        title: 'Alueidenkäyttölaki',
        notice: expect.stringContaining('Alueidenkäyttölaki'),
      });
      expect(parsed.results[2]).toMatchObject({
        status: 'found',
        number: '132/1999',
        uri: latest132,
        title: 'Alueidenkäyttölaki',
      });
      expect(parsed.results[2]?.status === 'found' && parsed.results[2].notice).toBeUndefined();
      expect(parsed.results[3]).toMatchObject({ status: 'not_found', stage: 'lookup' });

      // Swedish renamed act (including definite form Informationssamhällsbalken combining #96 + #100).
      const sweLookup = await runToolContract(lookupCitationTool, {
        language: 'swe',
        citations: ['Informationssamhällsbalken'],
      });
      expectTextParity(sweLookup);
      expect(lookupCitationTool.output.parse(sweLookup.structuredContent).results[0]).toMatchObject(
        {
          status: 'found',
          number: '917/2014',
          uri: latestSwe917,
          title: 'Lag om tjänster inom elektronisk kommunikation',
          notice: expect.stringContaining('Lag om tjänster inom elektronisk kommunikation'),
        },
      );
    } finally {
      http.restore();
    }
  });

  it('resolves Swedish definite and definite-genitive titles while preserving om/angående titles and bare words (#100)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const tsl = `${consRoot}/2001/55/swe@20260412`;
    const rl = `${consRoot}/1889/39-001/swe@20261331`;
    const ok = `${consRoot}/1734/4-000/swe@20260001`;
    const off = `${consRoot}/1999/621/swe@20251079`;
    const pl = `${consRoot}/1999/731/swe@20180817`;
    const inf = `${consRoot}/1889/39-101/swe@20030539`;
    const mil = `${consRoot}/2014/713/swe@20240001`;

    const http = stubFinlex([
      {
        match: `${base + consRoot}/1999/731/swe@latest`,
        respond: new Response(
          expression(pl, '<preface><p><docTitle>Finlands grundlag</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=arbetsavtalslag`,
        respond: Response.json([{ akn_uri: tsl }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=arbetsavtalslag`,
        respond: page(
          expression(tsl, '<preface><p><docTitle>Arbetsavtalslag</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/2001/55/swe@latest`,
        respond: new Response(
          expression(tsl, '<preface><p><docTitle>Arbetsavtalslag</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=strafflag`,
        respond: Response.json([{ akn_uri: rl }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=strafflag`,
        respond: page(expression(rl, '<preface><p><docTitle>Strafflag</docTitle></p></preface>')),
      },
      {
        match: `${base + consRoot}/1889/39-001/swe@latest`,
        respond: new Response(
          expression(rl, '<preface><p><docTitle>Strafflag</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=R%C3%A4tteg%C3%A5ngsbalk`,
        respond: Response.json([{ akn_uri: ok }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=R%C3%A4tteg%C3%A5ngsbalk`,
        respond: page(
          expression(ok, '<preface><p><docTitle>Rättegångsbalk</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/1734/4-000/swe@latest`,
        respond: new Response(
          expression(ok, '<preface><p><docTitle>Rättegångsbalk</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Lag+om+offentlighet+i+myndigheternas+verksamhet`,
        respond: Response.json([{ akn_uri: off }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Lag+om+offentlighet+i+myndigheternas+verksamhet`,
        respond: page(
          expression(
            off,
            '<preface><p><docTitle>Lag om offentlighet i myndigheternas verksamhet</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + enactedRoot}/list?limit=10&langAndVersion=swe%40&sortBy=number&titleContains=Lag+om+offentlighet+i+myndigheternas+verksamhet&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + consRoot}/1999/621/swe@latest`,
        respond: new Response(
          expression(
            off,
            '<preface><p><docTitle>Lag om offentlighet i myndigheternas verksamhet</docTitle></p></preface>',
          ),
        ),
      },
      // Negative controls (om / angående kept intact; bare Lagen/Balken/Förordningen not stripped)
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=F%C3%B6rordning+om+inf%C3%B6rande+av+strafflagen`,
        respond: Response.json([{ akn_uri: inf }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=F%C3%B6rordning+om+inf%C3%B6rande+av+strafflagen`,
        respond: page(
          expression(
            inf,
            '<preface><p><docTitle>Förordning om införande av strafflagen</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + enactedRoot}/list?limit=10&langAndVersion=swe%40&sortBy=number&titleContains=F%C3%B6rordning+om+inf%C3%B6rande+av+strafflagen&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + consRoot}/1889/39-101/swe@latest`,
        respond: new Response(
          expression(
            inf,
            '<preface><p><docTitle>Förordning om införande av strafflagen</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Statsr%C3%A5dets+f%C3%B6rordning+om+milj%C3%B6skydd`,
        respond: Response.json([{ akn_uri: mil }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Statsr%C3%A5dets+f%C3%B6rordning+om+milj%C3%B6skydd`,
        respond: page(
          expression(
            mil,
            '<preface><p><docTitle>Statsrådets förordning om miljöskydd</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + enactedRoot}/list?limit=10&langAndVersion=swe%40&sortBy=number&titleContains=Statsr%C3%A5dets+f%C3%B6rordning+om+milj%C3%B6skydd&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + consRoot}/2014/713/swe@latest`,
        respond: new Response(
          expression(
            mil,
            '<preface><p><docTitle>Statsrådets förordning om miljöskydd</docTitle></p></preface>',
          ),
        ),
      },
      {
        match:
          /titleContains=(?:Lagen|Balken|F%C3%B6rordningen|Lagens|Balkens|F%C3%B6rordningens)(?:&|$)/,
        respond: Response.json([]),
      },
    ]);
    try {
      const run = await runToolContract(lookupCitationTool, {
        language: 'swe',
        citations: [
          'arbetsavtalslagen 7:3',
          'arbetsavtalslagens 7 kap. 3 §',
          'strafflagen 21 kap. 1 §',
          'strafflagens 21 kap. 1 §',
          'Rättegångsbalken 17 kap. 14 §',
          'Rättegångsbalkens 17 kap. 14 §',
          'Lagen om offentlighet i myndigheternas verksamhet',
          'grundlagen 6 §',
          'grundlagens 6 §',
          'Förordning om införande av strafflagen',
          'Statsrådets förordning om miljöskydd',
          'Lagen',
          'Balken',
          'Förordningen',
        ],
      });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results.slice(0, 11).map((r) => (r.status === 'found' ? r.number : r.status))).toEqual(
        [
          '55/2001',
          '55/2001',
          '39-001/1889',
          '39-001/1889',
          '4-000/1734',
          '4-000/1734',
          '621/1999',
          '731/1999',
          '731/1999',
          '39-101/1889',
          '713/2014',
        ],
      );
      expect(results.slice(11).map((r) => r.status)).toEqual([
        'not_found',
        'not_found',
        'not_found',
      ]);
      // Bare words must never be queried stripped as Lag/Balk/Förordning.
      expect(
        http.calls.some(({ request }) =>
          /titleContains=(?:Lag|Balk|F%C3%B6rordning)(?:&|$)/.test(request.url),
        ),
      ).toBe(false);
    } finally {
      http.restore();
    }
  });

  it('recovers multi-word consolidated titles via as_enacted fallback, unfiltered repealing pass, and overflow warnings (#107)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const poliisiTitle =
      'Sisäministeriön asetus poliisin suoritteiden maksullisuudesta vuonna 2015';
    const poliisiEnacted = `${enactedRoot}/2014/1023/fin@`;
    const poliisiCons = `${consRoot}/2014/1023/fin@20151323`;
    const repealTitle =
      'Valtioneuvoston asetus valmiuslain 87 §:ssä tarkoitetun asetuksen kumoamisesta';
    const repealEnacted = `${enactedRoot}/2020/445/fin@`;
    const repealCons = `${consRoot}/2020/445/fin@20200445`;
    const overflowTitle = 'Laki yleisestä maksusta';
    const overflowCons = `${consRoot}/2022/10/fin@20220010`;
    const overflowPaths = Array.from({ length: 31 }, (_, i) => `${enactedRoot}/2022/${i + 1}/fin@`);
    let unfilteredCalledOnOverflow = false;

    const http = createFetchMock(
      [
        // 1. 1023/2014: consolidated /list misses due to embedded \r\n; as_enacted new-statute finds it; NBSP preserved in returned title.
        {
          match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=${encodeURIComponent(poliisiTitle).replaceAll('%20', '+')}`,
          respond: Response.json([]),
        },
        {
          match: `${base + enactedRoot}/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=${encodeURIComponent(poliisiTitle).replaceAll('%20', '+')}&categoryStatute=new-statute`,
          respond: Response.json([{ akn_uri: poliisiEnacted }]),
        },
        {
          match: `${base + enactedRoot}?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=${encodeURIComponent(poliisiTitle).replaceAll('%20', '+')}&categoryStatute=new-statute`,
          respond: page(
            expression(
              poliisiEnacted,
              `<preface><p><docTitle>${poliisiTitle}</docTitle></p></preface>`,
            ),
          ),
        },
        {
          match: `${base + consRoot}/2014/1023/fin@latest`,
          respond: new Response(
            expression(
              poliisiCons,
              '<preface><p><docTitle>Sisäministeriön asetus poliisin suoritteiden maksullisuudesta vuonna\u00a0&#13;\n2015</docTitle></p></preface>',
            ),
          ),
        },
        // 2. 445/2020 repealing act: both consolidated and new-statute miss; unfiltered as_enacted finds it.
        {
          match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=${encodeURIComponent(repealTitle).replaceAll('%20', '+')}`,
          respond: Response.json([]),
        },
        {
          match: `${base + enactedRoot}/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=${encodeURIComponent(repealTitle).replaceAll('%20', '+')}&categoryStatute=new-statute`,
          respond: Response.json([]),
        },
        {
          match: `${base + enactedRoot}/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=${encodeURIComponent(repealTitle).replaceAll('%20', '+')}`,
          respond: Response.json([{ akn_uri: repealEnacted }]),
        },
        {
          match: `${base + enactedRoot}?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=${encodeURIComponent(repealTitle).replaceAll('%20', '+')}`,
          respond: page(
            expression(
              repealEnacted,
              `<preface><p><docTitle>${repealTitle}</docTitle></p></preface>`,
            ),
          ),
        },
        {
          match: `${base + consRoot}/2020/445/fin@latest`,
          respond: new Response(
            expression(repealCons, `<preface><p><docTitle>${repealTitle}</docTitle></p></preface>`),
          ),
        },
        // 3. Overflow on as_enacted new-statute (>30) keeps consolidated found + notice and skips unfiltered pass.
        {
          match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=${encodeURIComponent(overflowTitle).replaceAll('%20', '+')}`,
          respond: Response.json([{ akn_uri: overflowCons }]),
        },
        {
          match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=${encodeURIComponent(overflowTitle).replaceAll('%20', '+')}`,
          respond: page(
            expression(
              overflowCons,
              `<preface><p><docTitle>${overflowTitle}</docTitle></p></preface>`,
            ),
          ),
        },
        {
          match: `${base + consRoot}/2022/10/fin@latest`,
          respond: new Response(
            expression(
              overflowCons,
              `<preface><p><docTitle>${overflowTitle}</docTitle></p></preface>`,
            ),
          ),
        },
      ],
      {
        onUnhandled(request) {
          const url = new URL(request.url);
          if (
            url.pathname === '/finlex/avoindata/v1/akn/fi/act/statute/list' &&
            url.searchParams.get('titleContains') === overflowTitle
          ) {
            if (!url.searchParams.get('categoryStatute')) {
              unfilteredCalledOnOverflow = true;
              return Response.json([]);
            }
            const cursor = url.searchParams.get('lastSeen');
            const offset = cursor === null ? 0 : overflowPaths.indexOf(cursor) + 1;
            return Response.json(
              overflowPaths.slice(offset, offset + 10).map((akn_uri) => ({ akn_uri })),
            );
          }
          throw new Error(`Unexpected Finlex request: ${request.url}`);
        },
      },
    );
    http.install();
    try {
      const signal = new AbortController().signal;
      // 445/2020 has `87 §` in its title; verify directly through resolveStatute (used by get_statute/get_provision/list_amendments).
      const repealResolved = await resolveStatute(repealTitle, 'consolidated', 'fin', signal);
      expect(repealResolved).toMatchObject({
        status: 'found',
        number: '445/2020',
        uri: repealCons,
      });

      const lookup = await runToolContract(lookupCitationTool, {
        citations: [poliisiTitle, overflowTitle],
      });
      expectTextParity(lookup);
      const { results } = lookupCitationTool.output.parse(lookup.structuredContent);
      expect(results[0]).toMatchObject({
        status: 'found',
        number: '1023/2014',
        uri: poliisiCons,
        title: 'Sisäministeriön asetus poliisin suoritteiden maksullisuudesta vuonna\u00a0 2015',
      });
      expect(results[1]).toMatchObject({
        status: 'found',
        number: '10/2022',
        uri: overflowCons,
        notice: expect.stringContaining('as_enacted'),
      });
      expect(unfilteredCalledOnOverflow).toBe(false);
    } finally {
      http.restore();
    }
  });

  it('normalizes NFD and collapsed whitespace in lookup_citation while echoing raw citations verbatim and deduplicating batch requests (#108)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const oyl = `${consRoot}/2006/624/fin@20260001`;
    const perinta = `${consRoot}/1999/513/fin@20260001`;
    const pl = `${consRoot}/1999/731/fin@20180817`;
    const http = stubFinlex([
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Osakeyhti%C3%B6laki`,
        respond: Response.json([{ akn_uri: oyl }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Osakeyhti%C3%B6laki`,
        respond: page(
          expression(oyl, '<preface><p><docTitle>Osakeyhtiölaki</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/2006/624/fin@latest`,
        respond: new Response(
          expression(oyl, '<preface><p><docTitle>Osakeyhtiölaki</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Laki+saatavien+perinn%C3%A4st%C3%A4`,
        respond: Response.json([{ akn_uri: perinta }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Laki+saatavien+perinn%C3%A4st%C3%A4`,
        respond: page(
          expression(
            perinta,
            '<preface><p><docTitle>Laki saatavien perinnästä</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + enactedRoot}/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=Laki+saatavien+perinn%C3%A4st%C3%A4&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + consRoot}/1999/513/fin@latest`,
        respond: new Response(
          expression(
            perinta,
            '<preface><p><docTitle>Laki saatavien perinnästä</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + consRoot}/1999/731/fin@latest`,
        respond: new Response(
          expression(pl, '<preface><p><docTitle>Suomen perustuslaki</docTitle></p></preface>'),
        ),
      },
    ]);
    try {
      const rawNfd = 'Osakeyhtiölaki'.normalize('NFD');
      const rawDouble = 'Laki  saatavien perinnästä';
      const rawNbsp = 'Laki\u00a0saatavien perinnästä';
      const rawAlias = 'Suomen  perustuslaki';
      const run = await runToolContract(lookupCitationTool, {
        citations: ['Osakeyhtiölaki', rawNfd, rawDouble, rawNbsp, rawAlias],
      });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results.map((r) => r.citation)).toEqual([
        'Osakeyhtiölaki',
        rawNfd,
        rawDouble,
        rawNbsp,
        rawAlias,
      ]);
      expect(results.map((r) => (r.status === 'found' ? r.number : r.status))).toEqual([
        '624/2006',
        '624/2006',
        '513/1999',
        '513/1999',
        '731/1999',
      ]);
      // Batch dedup: Osakeyhtiölaki (3 reqs) + Laki saatavien perinnästä (4 reqs) + PL alias (1 req) = 8 total.
      expect(http.calls).toHaveLength(8);
    } finally {
      http.restore();
    }
  });

  it('keeps title normalization, derivation, renamed-act detection, and parenthetical stripping linear on adversarial inputs', () => {
    const collapse = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
    expectLinearScan((n) => '  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n), collapse);
    expectLinearScan((n) => `${'§1 x'.repeat(Math.ceil(n / 4)).slice(0, n)}\ny`, collapse);
    expectLinearScan((n) => `${'('.repeat(n)}title`, stripTrailingParenthetical);
    expectLinearScan(
      (n) => `${'('.repeat(Math.ceil(n / 2))}a${')'.repeat(Math.floor(n / 2))}`,
      stripTrailingParenthetical,
    );
    expectLinearScan((n) => `${'a '.repeat(Math.ceil(n / 2))}lagen`, derivedStatuteTitle);
    expectLinearScan((n) => `Lagen ${'x'.repeat(n)} om strafflagen`, derivedStatuteTitle);
    const doc = parseDocuments(
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act name="main"><meta><proprietary><finlex:noteEditorial>nimike muutettu L:lla 68/2018</finlex:noteEditorial></proprietary></meta></act></akomaNtoso>',
    )[0];
    expect(doc && isRenamedAct(doc)).toBe(true);
  }, 0);

  it('handles as_enacted overflow on ambiguous/not_found, 404 consolidated copies, XML-over-PDF preference, batch fetchPage dedup, and parenthesized Swedish definite disambiguation', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const signal = new AbortController().signal;

    // 1. Overflow on not_found puts warning in guidance; overflow on ambiguous puts warning in guidance.
    const many = Array.from({ length: 31 }, (_, i) => ({
      akn_uri: `${enactedRoot}/2023/${i + 1}/fin@`,
    }));
    const ambigA = `${consRoot}/2000/1/fin@20000001`;
    const ambigB = `${consRoot}/2010/1/fin@20100001`;
    const ambigDocA = parseDocuments(
      expression(ambigA, '<preface><p><docTitle>Laki yhteisestä asiasta</docTitle></p></preface>'),
    )[0]!;
    const ambigDocB = parseDocuments(
      expression(ambigB, '<preface><p><docTitle>Laki yhteisestä asiasta</docTitle></p></preface>'),
    )[0]!;
    const mockOverflowList: typeof import('@/services/finlex/client.js').listDocuments = async (
      type,
      params,
    ) => {
      if (type === 'statute-consolidated') {
        return params.titleContains === 'Laki yhteisestä asiasta'
          ? [{ akn_uri: ambigA }, { akn_uri: ambigB }]
          : [];
      }
      const last = typeof params.lastSeen === 'string' ? params.lastSeen : undefined;
      const offset = last ? many.findIndex((r) => r.akn_uri === last) + 1 : 0;
      return many.slice(offset, offset + 10);
    };
    const resNotFoundOverflow = await resolveStatute(
      'Laki olemattomasta asiasta',
      'consolidated',
      'fin',
      signal,
      undefined,
      async () => undefined,
      mockOverflowList,
      async () => [],
    );
    expect(resNotFoundOverflow).toMatchObject({
      status: 'not_found',
      guidance: expect.stringContaining('as_enacted'),
    });

    const resAmbigOverflow = await resolveStatute(
      'Laki yhteisestä asiasta',
      'consolidated',
      'fin',
      signal,
      undefined,
      async (uri) => (uri.includes('/2000/1/') ? ambigDocA : ambigDocB),
      mockOverflowList,
      async () => [ambigDocA, ambigDocB],
    );
    expect(resAmbigOverflow).toMatchObject({
      status: 'ambiguous',
      guidance: expect.stringContaining('as_enacted'),
    });

    // 2. as_enacted match with 404 at consolidated @latest is excluded cleanly.
    const enactedOnly = `${enactedRoot}/2023/999/fin@`;
    const enactedOnlyDoc = parseDocuments(
      expression(
        enactedOnly,
        '<preface><p><docTitle>Laki ilman ajantasaista</docTitle></p></preface>',
      ),
    )[0]!;
    const resNoConsCopy = await resolveStatute(
      'Laki ilman ajantasaista',
      'consolidated',
      'fin',
      signal,
      undefined,
      async () => undefined,
      async (type) => (type === 'statute' ? [{ akn_uri: enactedOnly }] : []),
      async (type) => (type === 'statute' ? [enactedOnlyDoc] : []),
    );
    expect(resNoConsCopy).toMatchObject({ status: 'not_found', found: false });

    // 3. as_enacted page with PDF first and XML second prefers XML with zero extra fetchDocument calls.
    const dualUri = `${enactedRoot}/2025/777/fin@`;
    const dualPdf = parseDocuments(
      expression(
        dualUri,
        '<preface><p><docTitle>Kaksoislaki</docTitle></p></preface><body><componentRef src="main.pdf"/></body>',
        {
          format: 'pdf',
        },
      ),
    )[0]!;
    const dualXml = parseDocuments(
      expression(
        dualUri,
        '<preface><p><docTitle>Kaksoislaki</docTitle></p></preface><body><p>XML text</p></body>',
      ),
    )[0]!;
    let docFetches = 0;
    const resXmlPref = await resolveStatute(
      'Kaksoislaki',
      'as_enacted',
      'fin',
      signal,
      undefined,
      async () => {
        docFetches++;
        return dualXml;
      },
      async () => [{ akn_uri: dualUri }],
      async () => [dualPdf, dualXml],
    );
    expect(resXmlPref).toMatchObject({ status: 'found', number: '777/2025', uri: dualUri });
    expect(docFetches).toBe(0);

    // 4. matchParenthesizedCandidate resolves Swedish definite/definite-genitive & batch fetchPage dedup shares one page request.
    const rl1 = `${consRoot}/1889/39-001/swe@20261331`;
    const rl2 = `${consRoot}/1889/39-101/swe@20030539`;
    const skjut1 = `${consRoot}/1998/1/swe@20260001`;
    const http = stubFinlex([
      {
        match: `${base + consRoot}/1889/39/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&startYear=1889&endYear=1889`,
        respond: Response.json([{ akn_uri: rl1 }, { akn_uri: rl2 }]),
      },
      {
        match: base + rl1,
        respond: new Response(
          expression(rl1, '<preface><p><docTitle>Strafflag</docTitle></p></preface>'),
        ),
      },
      {
        match: base + rl2,
        respond: new Response(
          expression(
            rl2,
            '<preface><p><docTitle>Förordning om införande av strafflagen</docTitle></p></preface>',
          ),
        ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Skjutvapenlag`,
        respond: Response.json([{ akn_uri: skjut1 }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=swe%40latest&sortBy=number&titleContains=Skjutvapenlag`,
        respond: page(
          expression(skjut1, '<preface><p><docTitle>Skjutvapenlag</docTitle></p></preface>'),
        ),
      },
      {
        match: `${base + consRoot}/1998/1/swe@latest`,
        respond: new Response(
          expression(skjut1, '<preface><p><docTitle>Skjutvapenlag</docTitle></p></preface>'),
        ),
      },
    ]);
    try {
      const paren = await resolveStatute('Strafflagens (39/1889)', 'consolidated', 'swe', signal);
      expect(paren).toMatchObject({ status: 'found', number: '39-001/1889' });

      // Two distinct citations (definite vs indefinite) that query the same XML page share one fetchPage call!
      const beforeBatch = http.calls.length;
      const batch = await runToolContract(lookupCitationTool, {
        language: 'swe',
        citations: ['Skjutvapenlagen 1 §', 'Skjutvapenlag 2 §'],
      });
      expectTextParity(batch);
      expect(lookupCitationTool.output.parse(batch.structuredContent).results).toMatchObject([
        { status: 'found', number: '1/1998' },
        { status: 'found', number: '1/1998' },
      ]);
      const batchCalls = http.calls.slice(beforeBatch).map(({ request }) => request.url);
      const pageCalls = batchCalls.filter(
        (u) => u.includes('/statute-consolidated?') && u.includes('titleContains=Skjutvapenlag'),
      );
      expect(pageCalls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('degrades cleanly on as_enacted fallback failures (404/403/422/429/500/timeout/malformed XML) while rethrowing caller abort (V2-F1)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const enactedRoot = '/akn/fi/act/statute';
    const consUri = `${consRoot}/2020/70001/fin@20200701`;
    const consUri2 = `${consRoot}/2021/70002/fin@20210702`;
    const consDoc = parseDocuments(
      expression(consUri, '<preface><p><docTitle>Laki kokeilu 70001</docTitle></p></preface>'),
    )[0]!;
    const consDoc2 = parseDocuments(
      expression(consUri2, '<preface><p><docTitle>Laki kokeilu 70001</docTitle></p></preface>'),
    )[0]!;
    const signal = new AbortController().signal;

    const failureErrors = [
      new McpError(JsonRpcErrorCode.NotFound, '404'),
      new McpError(JsonRpcErrorCode.Forbidden, '403'),
      new McpError(JsonRpcErrorCode.ValidationError, '422'),
      new McpError(JsonRpcErrorCode.RateLimited, '429'),
      new McpError(JsonRpcErrorCode.ServiceUnavailable, '500'),
      timeout('as_enacted timed out'),
      serializationError('Malformed XML', { reason: 'invalid_finlex_xml' }),
    ];

    for (const err of failureErrors) {
      const res = await resolveStatute(
        'Laki kokeilu 70001',
        'consolidated',
        'fin',
        signal,
        undefined,
        async (uri) => (uri.includes('/2020/70001/') ? consDoc : undefined),
        async (type) => {
          if (type === 'statute') throw err;
          return [{ akn_uri: consUri }];
        },
        async (type) => {
          if (type === 'statute') throw err;
          return [consDoc];
        },
      );
      expect(res, err.message).toMatchObject({
        status: 'found',
        number: '70001/2020',
        uri: consUri,
        notice: expect.stringContaining('as_enacted'),
      });
    }

    // Ambiguous consScan + failing as_enacted keeps both candidates with fallback failure in guidance.
    const ambigRes = await resolveStatute(
      'Laki kokeilu 70001',
      'consolidated',
      'fin',
      signal,
      undefined,
      async (uri) => (uri.includes('/2020/70001/') ? consDoc : consDoc2),
      async (type) => {
        if (type === 'statute') throw new McpError(JsonRpcErrorCode.ServiceUnavailable, '500');
        return [{ akn_uri: consUri }, { akn_uri: consUri2 }];
      },
      async () => [consDoc, consDoc2],
    );
    expect(ambigRes).toMatchObject({
      status: 'ambiguous',
      guidance: expect.stringContaining('as_enacted'),
    });

    // Empty consScan + failing as_enacted returns not_found with fallback failure in guidance.
    const missRes = await resolveStatute(
      'Laki puuttuva 70009',
      'consolidated',
      'fin',
      signal,
      undefined,
      async () => undefined,
      async (type) => {
        if (type === 'statute') throw new McpError(JsonRpcErrorCode.ServiceUnavailable, '500');
        return [];
      },
      async () => [],
    );
    expect(missRes).toMatchObject({
      status: 'not_found',
      found: false,
      guidance: expect.stringContaining('as_enacted'),
    });

    // Enacted candidate hydration error degrades without failing consScan match.
    const enactedUri = `${enactedRoot}/2022/70003/fin@`;
    const enactedDoc = parseDocuments(
      expression(enactedUri, '<preface><p><docTitle>Laki kokeilu 70001</docTitle></p></preface>'),
    )[0]!;
    const hydrateErrRes = await resolveStatute(
      'Laki kokeilu 70001',
      'consolidated',
      'fin',
      signal,
      undefined,
      async (uri) => {
        if (uri.includes('/2020/70001/')) return consDoc;
        if (uri.includes('/2022/70003/')) {
          throw new McpError(JsonRpcErrorCode.ServiceUnavailable, '500 on enacted hydrate');
        }
        return;
      },
      async (type) => (type === 'statute' ? [{ akn_uri: enactedUri }] : [{ akn_uri: consUri }]),
      async (type) => (type === 'statute' ? [enactedDoc] : [consDoc]),
    );
    expect(hydrateErrRes).toMatchObject({
      status: 'found',
      number: '70001/2020',
      notice: expect.stringContaining('as_enacted'),
    });

    // Caller abort during as_enacted scan or hydration must rethrow.
    const abortScan = new AbortController();
    abortScan.abort(new Error('caller cancelled scan'));
    await expect(
      resolveStatute(
        'Laki kokeilu 70001',
        'consolidated',
        'fin',
        abortScan.signal,
        undefined,
        async () => consDoc,
        async (type) => {
          if (type === 'statute')
            throw new McpError(JsonRpcErrorCode.ServiceUnavailable, 'after abort');
          return [{ akn_uri: consUri }];
        },
        async () => [consDoc],
      ),
    ).rejects.toThrow('caller cancelled scan');

    const abortHydrate = new AbortController();
    await expect(
      resolveStatute(
        'Laki kokeilu 70001',
        'consolidated',
        'fin',
        abortHydrate.signal,
        undefined,
        async (uri) => {
          if (uri.includes('/2020/70001/')) return consDoc;
          abortHydrate.abort(new Error('caller cancelled hydrate'));
          throw new McpError(JsonRpcErrorCode.Timeout, 'timeout after abort');
        },
        async (type) => (type === 'statute' ? [{ akn_uri: enactedUri }] : [{ akn_uri: consUri }]),
        async (type) => (type === 'statute' ? [enactedDoc] : [consDoc]),
      ),
    ).rejects.toThrow('caller cancelled hydrate');
  });

  it('degrades consolidated resolveToLatest on 404 and non-abort errors with an unrefreshed notice while rethrowing abort (V2-F3)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const oldUri = `${consRoot}/2014/90917/fin@20171115`;
    const renamedXml = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act contains="multipleVersions" name="main"><meta><identification source="#organization_fi.finlex"><FRBRExpression><FRBRuri value="${oldUri}"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification><proprietary source="#organization_fi.finlex"><finlex:isInForce value="true"/><finlex:noteEditorial>nimike muutettu L:lla 68/2018</finlex:noteEditorial></proprietary></meta><preface><p><docTitle>Tietoyhteiskuntakaari90917</docTitle></p></preface><body><p>Vanha.</p></body></act></akomaNtoso>`;
    const oldDoc = parseDocuments(renamedXml)[0]!;
    const signal = new AbortController().signal;

    const latestOutcomes: { label: string; respond: () => Promise<undefined> }[] = [
      { label: '404', respond: async () => undefined },
      {
        label: '403',
        respond: async () => {
          throw new McpError(JsonRpcErrorCode.Forbidden, '403');
        },
      },
      {
        label: '422',
        respond: async () => {
          throw new McpError(JsonRpcErrorCode.ValidationError, '422');
        },
      },
      {
        label: '429',
        respond: async () => {
          throw new McpError(JsonRpcErrorCode.RateLimited, '429');
        },
      },
      {
        label: '500',
        respond: async () => {
          throw new McpError(JsonRpcErrorCode.ServiceUnavailable, '500');
        },
      },
      {
        label: 'timeout',
        respond: async () => {
          throw timeout('timed out');
        },
      },
      {
        label: 'malformed_xml',
        respond: async () => {
          throw serializationError('bad xml', { reason: 'invalid_finlex_xml' });
        },
      },
    ];

    for (const { label, respond } of latestOutcomes) {
      const res = await resolveStatute(
        'Tietoyhteiskuntakaari90917',
        'consolidated',
        'fin',
        signal,
        undefined,
        respond,
        async () => [{ akn_uri: oldUri }],
        async () => [oldDoc],
      );
      expect(res, label).toMatchObject({
        status: 'found',
        number: '90917/2014',
        uri: oldUri,
        notice: expect.stringContaining('@latest'),
      });
    }

    // Ambiguous consolidated matches where @latest fails on one candidate surface the notice in guidance.
    const secondUri = `${consRoot}/2018/90918/fin@20180918`;
    const secondDoc = parseDocuments(
      expression(
        secondUri,
        '<preface><p><docTitle>Tietoyhteiskuntakaari90917</docTitle></p></preface>',
      ),
    )[0]!;
    const ambigRes = await resolveStatute(
      'Tietoyhteiskuntakaari90917',
      'consolidated',
      'fin',
      signal,
      undefined,
      async (uri) => {
        if (uri.includes('/2014/90917/')) return;
        return secondDoc;
      },
      async () => [{ akn_uri: oldUri }, { akn_uri: secondUri }],
      async () => [oldDoc, secondDoc],
    );
    expect(ambigRes).toMatchObject({
      status: 'ambiguous',
      guidance: expect.stringContaining('@latest'),
    });

    // Caller abort during resolveToLatest must rethrow.
    const ac = new AbortController();
    await expect(
      resolveStatute(
        'Tietoyhteiskuntakaari90917',
        'consolidated',
        'fin',
        ac.signal,
        undefined,
        async () => {
          ac.abort(new Error('caller cancelled latest'));
          throw new McpError(JsonRpcErrorCode.ServiceUnavailable, 'after abort');
        },
        async () => [{ akn_uri: oldUri }],
        async () => [oldDoc],
      ),
    ).rejects.toThrow('caller cancelled latest');
  });

  it('falls back from fetchPage to per-row fetchDocument on 500/429/403/422/malformed XML while rethrowing abort (V2-F4)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const uri = `${consRoot}/2024/60601/fin@20240601`;
    const doc = parseDocuments(
      expression(uri, '<preface><p><docTitle>Sivulaki60601</docTitle></p></preface>'),
    )[0]!;
    const signal = new AbortController().signal;

    const pageErrors = [
      new McpError(JsonRpcErrorCode.ServiceUnavailable, '500'),
      new McpError(JsonRpcErrorCode.RateLimited, '429'),
      new McpError(JsonRpcErrorCode.Forbidden, '403'),
      new McpError(JsonRpcErrorCode.ValidationError, '422'),
      serializationError('Malformed XML', { reason: 'invalid_finlex_xml' }),
    ];

    for (const err of pageErrors) {
      const fetched: string[] = [];
      const res = await resolveStatute(
        'Sivulaki60601',
        'consolidated',
        'fin',
        signal,
        undefined,
        async (target) => {
          fetched.push(target);
          return doc;
        },
        async () => [{ akn_uri: uri }],
        async () => {
          throw err;
        },
      );
      expect(res, err.message).toMatchObject({ status: 'found', number: '60601/2024', uri });
      expect(fetched).toContain(uri);
    }

    const ac = new AbortController();
    ac.abort(new Error('caller aborted page'));
    await expect(
      resolveStatute(
        'Sivulaki60601',
        'consolidated',
        'fin',
        ac.signal,
        undefined,
        async () => doc,
        async () => [{ akn_uri: uri }],
        async () => {
          throw new McpError(JsonRpcErrorCode.ServiceUnavailable, '500 after abort');
        },
      ),
    ).rejects.toThrow('caller aborted page');
  });

  it('forwards minVersion through filaw_lookup_citation dedup so stale cached @latest refreshes (V2-F5)', async () => {
    const consRoot = '/akn/fi/act/statute-consolidated';
    const oldUri = `${consRoot}/2020/55501/fin@20240101`;
    const newUri = `${consRoot}/2020/55501/fin@20250901`;
    const latestPath = `${consRoot}/2020/55501/fin@latest`;
    let serveNew = false;

    const http = stubFinlex([
      {
        match: base + latestPath,
        respond: () =>
          new Response(
            expression(
              serveNew ? newUri : oldUri,
              `<preface><p><docTitle>Versiolaki55501</docTitle></p></preface>`,
            ),
          ),
      },
      {
        match: `${base + consRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Versiolaki55501`,
        respond: () => Response.json([{ akn_uri: newUri }]),
      },
      {
        match: `${base + consRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Versiolaki55501`,
        respond: () =>
          page(
            expression(newUri, '<preface><p><docTitle>Versiolaki55501</docTitle></p></preface>'),
          ),
      },
    ]);
    try {
      // Prime @latest cache with 20240101.
      const primed = await getDocument(latestPath, new AbortController().signal);
      expect(primed && expressionUri(primed)).toBe(oldUri);

      // Advance upstream to 20250901 and query via filaw_lookup_citation.
      serveNew = true;
      const run = await runToolContract(lookupCitationTool, {
        citations: ['Versiolaki55501'],
      });
      expectTextParity(run);
      const parsed = lookupCitationTool.output.parse(run.structuredContent);
      expect(parsed.results[0]).toMatchObject({
        status: 'found',
        number: '55501/2020',
        uri: newUri,
      });
    } finally {
      http.restore();
    }
  });
});
