/** @fileoverview Statute reads and dated reconstruction against synthetic Finlex responses. */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { parsePrintedAnnexLabel } from '@/services/finlex/statute-history.js';
import { first, markdown, parseDocuments, repealNoticeTarget } from '@/services/finlex/xml.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

const statute = '99/2001';
const work = '/akn/fi/act/statute-consolidated/2001/99';
const original = '/akn/fi/act/statute/2001/99/fin@';
const previous = `${work}/fin@20230001`;
const latest = `${work}/fin@20240010`;
const date = '2025-06-15';
const section = 'chp_7__sec_3a';
const moment = `${section}__subsec_2`;
const item = `${moment}__para_1`;
const catalog = new URL(`${base}/akn/fi/act/statute-consolidated/list`);
const swedishVersions = Array.from({ length: 9 }, (_, index) => `${work}/swe@2024000${index + 1}`);

function catalogPage(version: string | null, lastSeen: string | null) {
  return (request: { url: string }) => {
    const url = new URL(request.url);
    return (
      url.origin === catalog.origin &&
      url.pathname === catalog.pathname &&
      url.searchParams.get('langAndVersion') === version &&
      url.searchParams.get('lastSeen') === lastSeen
    );
  };
}

function change(number: number, start?: string, end?: string, year = 2024) {
  return `<finlex:statuteReference>
    <finlex:ref href="/akn/fi/act/statute/${year}/${number}">${number}/${year}</finlex:ref>
    <finlex:inForce>
      ${start ? `<finlex:dateEntryIntoForce date="${start}"/>` : ''}
      ${end ? `<finlex:dateInForceEnd date="${end}"/>` : ''}
    </finlex:inForce>
    <finlex:noteEditorial>muutt. 7 luvun säännöksiä</finlex:noteEditorial>
  </finlex:statuteReference>`;
}

function snapshot(uri: string, amended = false, extraMeta = '') {
  const amendment = amended
    ? `<finlex:amendedBy>
        ${change(2, '2025-01-01', '2025-06-14')}
        ${change(10, '2026-01-01')}
        ${change(1, '2023-02-01', undefined, 2023)}
        ${change(3)}
        ${change(1, '2025-01-01')}
       </finlex:amendedBy>`
    : '';
  const body = `<preface><p><docTitle>Testilaki</docTitle></p></preface>
    <body><chapter eId="chp_7"><num>7 luku</num><heading>Menettely</heading>
      <section eId="${section}"><num>3 a §</num><heading>Hakemus</heading>
        <subsection eId="${section}__subsec_1"><content><p>Ensimmäinen momentti.</p></content></subsection>
        <subsection eId="${moment}"><paragraph eId="${item}${amended ? 'v20240010' : ''}">
          <num>1)</num><content><p>${amended ? 'Tuleva kohta.' : 'Aiempi kohta.'}</p></content>
        </paragraph><paragraph eId="${moment}__para_2${amended ? 'v20240001' : ''}">
          <num>2)</num><content><p>${amended ? 'Voimassa oleva kohta.' : 'Vanha toinen kohta.'}</p></content>
        </paragraph></subsection>
      </section>
      <section eId="chp_7__sec_4${amended ? 'v20240002' : ''}"><num>4 §</num>
        <content><p>${amended ? 'Väliaikainen säännös.' : 'Edeltävä säännös.'}</p></content>
      </section>
      <section eId="chp_7__sec_5${amended ? 'v20240010' : ''}"><num>5 §</num>
        <content><p>${amended ? '5 § on kumottu.' : 'Kumottava säännös.'}</p></content>
      </section>
      <section eId="chp_7__sec_6${amended ? 'v20240003' : ''}"><num>6 §</num>
        <content><p>Päivää vailla.</p></content>
      </section>
      ${amended ? '<section eId="chp_7__sec_9v20240010"><num>9 §</num><content><p>Uusi säännös.</p></content></section>' : ''}
    </chapter><chapter eId="chp_8"><num>8 luku</num><heading>Muut säännökset</heading>
      <section eId="chp_8__sec_3a"><num>3 a §</num><content><p>Toinen luku.</p></content></section>
    </chapter>
    ${
      amended
        ? `<hcontainer name="amendmentEntryIntoForceAndApplianceProvisions">
      <hcontainer name="entryIntoForce" eId="entryIntoForce_20240010"><heading>10/2024</heading>
        <content><p>Tämä laki tulee voimaan 1.1.2026.</p>
        <p>Aiempiin hakemuksiin sovelletaan aiempia säännöksiä.</p>
        <p><ref href="/akn/fi/doc/government-proposal/2024/7">HE 7/2024</ref>, TyVM 3/2024, EV 9/2024</p></content>
      </hcontainer></hcontainer>`
        : ''
    }
    </body>`;
  return new Response(
    expression(uri, body, {
      meta: `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <finlex:isInForce value="true"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="2001-03-01"/></finlex:inForce>
        ${amendment}
        ${extraMeta}
      </proprietary>`,
    }),
  );
}

const decreeWork = '/akn/fi/act/statute-consolidated/2024';

function decreeReferences(count: number) {
  return `<finlex:issuedUnderThisAct>${Array.from(
    { length: count },
    (_, index) => `<finlex:ref href="${decreeWork}/${index + 1}">${index + 1}/2024</finlex:ref>`,
  ).join('')}</finlex:issuedUnderThisAct>`;
}

function useDecreeFixture(
  count: number,
  statuteNumber = 98,
  reply?: (request: Request) => Response | Promise<Response>,
) {
  const selected = latest.replace('/99/', `/${statuteNumber}/`);
  const selectedOriginal = original.replace('/99/', `/${statuteNumber}/`);
  const selectedPrevious = previous.replace('/99/', `/${statuteNumber}/`);
  return stubFinlex([
    {
      match: base + selected.replace('20240010', 'latest'),
      respond: () => snapshot(selected, false, decreeReferences(count)),
    },
    { match: base + selectedPrevious, respond: () => snapshot(selectedPrevious) },
    { match: base + selectedOriginal, respond: () => snapshot(selectedOriginal) },
    { match: /\/swe@/, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: (request) =>
        Response.json(
          new URL(request.url).searchParams.has('lastSeen')
            ? []
            : [{ akn_uri: selected }, { akn_uri: selectedPrevious }],
        ),
    },
    {
      match: /\/statute-foreign-language-translation\/list\?/,
      respond: () => Response.json([]),
    },
    {
      match: /\/2024\/\d+\/fin@latest$/,
      respond:
        reply ??
        ((request) =>
          snapshot(
            new URL(request.url).pathname
              .replace('/finlex/avoindata/v1', '')
              .replace('latest', '20240001'),
          )),
    },
  ]);
}

describe('decree references', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeAll(() => {
    vi.setSystemTime(new Date('2025-06-14T20:00:00Z'));
  });
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http.restore());

  it('retains the decree identity and title on the outline', async () => {
    http = useDecreeFixture(1);
    const run = await runToolContract(filawGetStatute, {
      statute: '98/2001',
      version: '20240010',
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      issued_under_this_act: [
        { number: '1/2024', uri: `${decreeWork}/1/fin@20240001`, title: 'Testilaki' },
      ],
    });
  });

  it.each([undefined, '7 luku', 'entry_into_force'])(
    'keeps ordered references without flooding the pacer for part %s',
    async (part) => {
      const number = part === undefined ? 95 : part === '7 luku' ? 96 : 97;
      http = useDecreeFixture(163, number);
      const run = await runToolContract(filawGetStatute, {
        statute: `${number}/2001`,
        version: '20240010',
        ...(part && { part }),
      });
      expectTextParity(run);
      const data = filawGetStatute.output.parse(run.structuredContent);
      expect(data.status).toBe('found');
      expect(data.issued_under_this_act?.map((row) => row.number)).toEqual(
        Array.from({ length: 163 }, (_, index) => `${index + 1}/2024`),
      );
      if (part) {
        expect(data.issued_under_this_act?.[0]).toEqual({
          number: '1/2024',
          uri: `${decreeWork}/1`,
        });
        expect(http.calls.some(({ request }) => request.url.includes(`${decreeWork}/`))).toBe(
          false,
        );
      } else {
        expect(data.notices?.join(' ')).toMatch(/budget prevented \d+ decree title lookups/);
        expect(data.issued_under_this_act?.at(-1)).toEqual({
          number: '163/2024',
          uri: `${decreeWork}/163`,
        });
      }
    },
  );

  it('counts an attempted missing or timed-out title separately from untouched references', async () => {
    http = useDecreeFixture(3, 94, (request) => {
      if (request.url.endsWith('/1/fin@latest')) return new Response(null, { status: 404 });
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true,
        });
      });
    });
    const run = await runToolContract(filawGetStatute, {
      statute: '94/2001',
      version: '20240010',
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      notices: [
        'Decree titles unavailable after lookup (2).',
        'The lookup budget prevented 1 decree title lookups.',
      ],
      issued_under_this_act: [1, 2, 3].map((number) => ({
        number: `${number}/2024`,
        uri: `${decreeWork}/${number}`,
      })),
    });
    const urls = http.calls.map(({ request }) => request.url);
    expect(urls.indexOf(`${base}${latest.replace('/99/', '/94/')}/main.pdf`)).toBeLessThan(
      urls.indexOf(`${base}${decreeWork}/1/fin@latest`),
    );
    expect(urls).toContain(`${base}${decreeWork}/2/fin@latest`);
    expect(urls).not.toContain(`${base}${decreeWork}/3/fin@latest`);
  });

  it('propagates cancellation during optional title hydration', async () => {
    const controller = new AbortController();
    http = useDecreeFixture(3, 93, () => {
      controller.abort();
      return new Response(null, { status: 404 });
    });
    const run = await runToolContract(
      filawGetStatute,
      { statute: '93/2001', version: '20240010' },
      { context: { signal: controller.signal } },
    );
    expect(run.isError).toBe(true);
    expect(run.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(JSON.stringify(run.content)).toMatch(/cancelled|aborted/i);
  });
});

it('keeps sections in their own division when chapter numbers restart', async () => {
  const uri = '/akn/fi/act/statute/1992/999-001/fin@';
  const parts = [
    [2, 20],
    [3, 54],
  ].map(([part, section]) => {
    const chapter = `part_${part}__chp_3`;
    return `<part eId="part_${part}"><chapter eId="${chapter}"><num>3 luku</num><section eId="${chapter}__sec_${section}"><num>${section} §</num><content><p>Osa ${part}.</p></content></section></chapter></part>`;
  });
  const http = stubFinlex([
    { match: base + uri, respond: new Response(expression(uri, `<body>${parts.join('')}</body>`)) },
    { match: base + uri.replace('/fin@', '/swe@'), respond: new Response(null, { status: 404 }) },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: () => Response.json([]) },
  ]);
  try {
    for (const part of [undefined, '3 luku']) {
      const run = await runToolContract(filawGetStatute, {
        statute: '999-001/1992',
        collection: 'as_enacted',
        part,
      });
      expectTextParity(run);
      const { chapters } = filawGetStatute.output.parse(run.structuredContent);
      expect(
        chapters?.map(({ path, sections }) => [path, sections?.map((row) => row.path)]),
      ).toEqual([
        ['part_2__chp_3', ['part_2__chp_3__sec_20']],
        ['part_3__chp_3', ['part_3__chp_3__sec_54']],
      ]);
    }
  } finally {
    http.restore();
  }
});

describe('Finlex statute contracts', () => {
  let http: ReturnType<typeof stubFinlex>;

  beforeAll(() => {
    vi.setSystemTime(new Date('2025-06-14T22:00:00Z'));
  });

  beforeEach(() => {
    http = stubFinlex([
      { match: `${base}${work}/fin@latest`, respond: snapshot(latest, true) },
      { match: base + latest, respond: snapshot(latest, true) },
      { match: base + previous, respond: snapshot(previous) },
      {
        match: `${base}${latest}/main.pdf`,
        respond: new Response(null, { headers: { 'Content-Type': 'application/pdf' } }),
      },
      { match: base + original, respond: snapshot(original) },
      { match: /\/99\/swe@/, respond: new Response(null, { status: 404 }) },
      {
        match: catalogPage('fin@latest', null),
        respond: Response.json([{ akn_uri: base + latest }, { akn_uri: base + previous }]),
      },
      {
        match: catalogPage(null, null),
        respond: Response.json(
          [latest, ...swedishVersions].map((uri) => ({ akn_uri: base + uri })),
        ),
      },
      {
        match: catalogPage(null, `${work}/swe@20240009`),
        respond: Response.json([{ akn_uri: base + previous }]),
      },
      {
        match: catalogPage(null, `${base}${work}/swe@20240009`),
        respond: Response.json([]),
      },
      { match: /\/statute\/list\?/, respond: Response.json([{ akn_uri: base + original }]) },
      {
        match: /\/statute-foreign-language-translation\/list\?/,
        respond: Response.json([
          {
            akn_uri: `${base}/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010`,
          },
        ]),
      },
      {
        match: `${base}/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010`,
        respond: new Response(
          expression(
            '/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010',
            '<body><componentRef showAs="main.pdf" src="main.pdf"/></body>',
            {
              format: 'pdf',
              meta: '<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex"><finlex:translationType value="file"/></proprietary>',
            },
          ),
        ),
      },
    ]);
  });

  afterEach(() => {
    http.restore();
  });

  it('reconstructs a section from independently dated items and preserves selector order', async () => {
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof: date,
      provisions: [
        '7:3a',
        { chapter: '7', section: '3a', subsection: 2 },
        '7 luku 3 a § 2 mom. 1 kohta',
        '3 a §',
        '7:99',
        '7:3a',
      ],
    });
    expectTextParity(run);
    const data = filawGetProvision.output.parse(run.structuredContent);
    expect(data).toMatchObject({
      asof: date,
      expression_uri: latest,
      first_served_version: '20230001',
    });
    expect(data.provisions?.map(({ status }) => status)).toEqual([
      'found',
      'found',
      'not_yet_in_force',
      'ambiguous',
      'not_found',
      'found',
    ]);
    const [whole, subsection, point, ambiguous, missing, repeat] = data.provisions ?? [];
    expect(whole?.in_force_wording).toMatch(
      /Ensimmäinen momentti\.[\s\S]*Aiempi kohta\.[\s\S]*Voimassa oleva kohta\./,
    );
    expect(whole?.in_force_wording).not.toContain('Tuleva kohta.');
    expect(whole?.snapshot_wording).toContain('Tuleva kohta.');
    expect(whole?.markdown).toBeUndefined();
    expect(subsection?.in_force_wording).toMatch(/Aiempi kohta\.[\s\S]*Voimassa oleva kohta\./);
    expect(subsection?.in_force_wording).not.toContain('Ensimmäinen momentti.');
    expect(point).toMatchObject({
      address: { chapter: '7', section: '3a', subsection: 2, item: 1 },
      predecessor: 'established',
      snapshot_wording: expect.stringContaining('Tuleva kohta.'),
      in_force_wording: expect.stringContaining('Aiempi kohta.'),
      evidence: [
        expect.objectContaining({
          path: item,
          expression_uri: latest,
          act: '10/2024',
          effective_from: '2026-01-01',
        }),
        expect.objectContaining({ path: item, expression_uri: previous, act: statute }),
      ],
    });
    expect(ambiguous).toMatchObject({
      candidates: [
        { chapter: '7', section: '3a' },
        { chapter: '8', section: '3a' },
      ],
      guidance: 'Choose a chapter or subsection from the candidates.',
    });
    expect(missing?.guidance).toContain('filaw_get_statute');
    expect(repeat).toEqual(whole);
  });

  it.each([
    ['2025-06-14', 'found', 'found'],
    ['2025-06-15', 'unresolved', 'found'],
    ['2026-01-01', 'unresolved', 'repealed'],
  ])('evaluates temporary expiry and repeal on %s', async (asof, temporary, repeal) => {
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof,
      provisions: ['7:4', '7:5', '7:6'],
    });
    expectTextParity(run);
    const data = filawGetProvision.output.parse(run.structuredContent);
    expect(data.provisions?.map(({ status }) => status)).toEqual([temporary, repeal, 'unresolved']);
    const [temporaryResult, repealResult, undated] = data.provisions ?? [];
    if (temporary === 'unresolved') {
      expect(temporaryResult).toMatchObject({
        unresolved: [{ path: 'chp_7__sec_4', reason: 'unconfirmed_restoration' }],
        evidence: [
          expect.objectContaining({ effective_to: '2025-06-14', act: '2/2024' }),
          expect.objectContaining({ expression_uri: previous }),
        ],
      });
      expect(temporaryResult?.in_force_wording).toBeUndefined();
    } else {
      expect(temporaryResult?.in_force_wording).toContain('Väliaikainen säännös.');
    }
    expect(
      repeal === 'repealed' ? repealResult?.markdown : repealResult?.in_force_wording,
    ).toContain(repeal === 'repealed' ? 'on kumottu' : 'Kumottava säännös.');
    expect(repealResult?.evidence?.[0]).toMatchObject({
      act: '10/2024',
      effective_from: '2026-01-01',
    });
    expect(undated).toMatchObject({
      unresolved: [{ path: 'chp_7__sec_6', reason: 'missing_commencement' }],
      snapshot_wording: expect.stringContaining('Päivää vailla.'),
    });
  });

  it('distinguishes a missing predecessor from absence before the original act commenced', async () => {
    const unresolved = await runToolContract(filawGetProvision, {
      statute,
      asof: date,
      provisions: ['7:9'],
    });
    expectTextParity(unresolved);
    expect(unresolved.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'not_yet_in_force',
          predecessor: 'unresolved',
          snapshot_wording: expect.stringContaining('Uusi säännös.'),
          unresolved: [{ path: 'chp_7__sec_9', reason: 'missing_predecessor' }],
        },
      ],
    });
    const absent = await runToolContract(filawGetProvision, {
      statute,
      asof: '2001-02-28',
      provisions: ['7:3a'],
    });
    expectTextParity(absent);
    expect(absent.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'not_found',
          guidance: expect.stringContaining('filaw_get_statute'),
        },
      ],
    });
  });

  it('reads the outline, exact chapter, commencement text, and original statute', async () => {
    const outline = await runToolContract(filawGetStatute, { statute, asof: date });
    expectTextParity(outline);
    expect(filawGetStatute.output.parse(outline.structuredContent).translations).toHaveLength(1);
    expect(outline.structuredContent).toMatchObject({
      status: 'found',
      statute,
      title_fin: 'Testilaki',
      effective_from: '2001-03-01',
      as_enacted: { statute, uri: original, collection: 'as_enacted' },
      translations: [
        {
          uri: '/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010',
          language: 'eng',
          last_amendment: '10/2024',
          translation_type: 'file',
          url: `${base}/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010/main.pdf`,
        },
      ],
      downloads: { akn: `${base}${latest}/main.akn`, pdf: `${base}${latest}/main.pdf` },
      chapters: [
        {
          number: '7',
          sections: [
            expect.objectContaining({
              address: { chapter: '7', section: '3a' },
              state: 'effective',
            }),
            expect.objectContaining({ path: 'chp_7__sec_4', state: 'unresolved' }),
            expect.objectContaining({ path: 'chp_7__sec_5', state: 'effective' }),
            expect.objectContaining({ path: 'chp_7__sec_6', state: 'unresolved' }),
            expect.objectContaining({ path: 'chp_7__sec_9', state: 'unresolved' }),
          ],
        },
        {
          number: '8',
          sections: [expect.objectContaining({ address: { chapter: '8', section: '3a' } })],
        },
      ],
    });
    const chapter = await runToolContract(filawGetStatute, {
      statute,
      version: '20240010',
      part: '7 luku',
    });
    expectTextParity(chapter);
    expect(chapter.structuredContent).toMatchObject({
      part: '7 luku',
      version: '20240010',
      expression_uri: latest,
      chapters: [
        expect.objectContaining({
          number: '7',
          sections: expect.arrayContaining([
            expect.objectContaining({ wording: expect.stringContaining('Tuleva kohta.') }),
          ]),
        }),
      ],
    });
    const blocks = await runToolContract(filawGetStatute, {
      statute,
      version: '20240010',
      part: 'entry_into_force',
    });
    expectTextParity(blocks);
    expect(blocks.structuredContent).toMatchObject({
      commencement: [
        {
          path: 'entryIntoForce_20240010',
          label: '20240010',
          effective_from: ['2026-01-01'],
          effective_to: [],
          markdown: expect.stringContaining('Aiempiin hakemuksiin sovelletaan aiempia säännöksiä.'),
        },
      ],
    });
    const enacted = await runToolContract(filawGetStatute, {
      statute,
      collection: 'as_enacted',
      part: '7',
    });
    expectTextParity(enacted);
    expect(enacted.structuredContent).toMatchObject({
      expression_uri: original,
      chapters: [
        expect.objectContaining({
          state: 'snapshot',
          sections: expect.arrayContaining([
            expect.objectContaining({ wording: expect.stringContaining('Aiempi kohta.') }),
          ]),
        }),
      ],
    });
  });

  it('keeps the AKN when the selected expression has no PDF', async () => {
    http.route({
      match: `${base}${previous}/main.pdf`,
      respond: new Response(null, { status: 404 }),
    });
    const run = await runToolContract(filawGetStatute, { statute, version: '20230001' });
    expectTextParity(run);
    expect(filawGetStatute.output.parse(run.structuredContent).downloads).toEqual({
      akn: `${base}${previous}/main.akn`,
    });
  });

  it.each([
    [200, 'text/html'],
    [403, 'application/xml'],
    [422, 'application/json'],
    [429, 'application/json'],
    [503, 'application/xml'],
  ] as const)(
    'preserves the statute when PDF verification returns %i %s',
    async (status, contentType) => {
      http.route({
        match: `${base}${previous}/main.pdf`,
        respond: new Response(null, { status, headers: { 'Content-Type': contentType } }),
      });
      const result = await runToolContract(filawGetStatute, { statute, version: '20230001' });
      expectTextParity(result);
      expect(result.structuredContent).toMatchObject({
        status: 'found',
        downloads: {
          akn: `${base}${previous}/main.akn`,
          pdf_notice: expect.stringContaining('could not be confirmed'),
        },
      });
      expect(filawGetStatute.output.parse(result.structuredContent).downloads?.pdf).toBeUndefined();
    },
  );

  it('omits outline evidence by default and indexes repeated commencement text in detailed reads', async () => {
    const input = { statute, version: '20240010' };
    const compact = await runToolContract(filawGetStatute, input);
    const detailed = await runToolContract(filawGetStatute, { ...input, include_evidence: true });
    const provisions = await runToolContract(filawGetProvision, {
      ...input,
      provisions: ['7:5', '7:9'],
    });
    for (const response of [compact, detailed, provisions]) expectTextParity(response);
    const rows = filawGetStatute.output.parse(compact.structuredContent).chapters?.[0]?.sections;
    expect(rows?.map((row) => row.path)).toContain('chp_7__sec_5');
    expect(rows?.every((row) => row.evidence === undefined)).toBe(true);
    expect(detailed.structuredContent).toMatchObject({
      commencement_blocks: { '20240010': expect.stringContaining('Tämä laki tulee voimaan') },
      chapters: expect.arrayContaining([
        expect.objectContaining({
          sections: expect.arrayContaining([
            expect.objectContaining({
              path: 'chp_7__sec_5',
              evidence: [expect.objectContaining({ commencement_label: '20240010' })],
            }),
          ]),
        }),
      ]),
    });
    expect(provisions.structuredContent).toMatchObject({
      commencement_blocks: { '20240010': expect.stringContaining('Aiempiin hakemuksiin') },
      provisions: ['7:5', '7:9'].map((requested) =>
        expect.objectContaining({
          requested,
          evidence: [expect.objectContaining({ commencement_label: '20240010' })],
        }),
      ),
    });
    expect(
      JSON.stringify(provisions.structuredContent).match(/Aiempiin hakemuksiin/g),
    ).toHaveLength(1);
  });

  it('returns recovery guidance for an unknown chapter', async () => {
    const run = await runToolContract(filawGetStatute, {
      statute,
      version: '20240010',
      part: '99 luku',
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      status: 'part_not_found',
      chapters: [],
      guidance: expect.stringContaining('Omit part'),
    });
  });

  it('sorts amendments before paginating and keeps legal dates distinct from served labels', async () => {
    const first = await runToolContract(filawListAmendments, { statute, limit: 2 });
    expectTextParity(first);
    expect(filawListAmendments.output.parse(first.structuredContent).first_served_version).toBe(
      '20230001',
    );
    expect(first.structuredContent).toMatchObject({
      asof: date,
      first_served_version: '20230001',
      total: 5,
      offset: 0,
      next_offset: 2,
      rows: [
        expect.objectContaining({
          act: '10/2024',
          status: 'adopted',
          served_version: '20240010',
          effective_from: ['2026-01-01'],
          preparatory_works: [expect.stringMatching(/HE 7\/2024.*TyVM 3\/2024.*EV 9\/2024/)],
        }),
        expect.objectContaining({ act: '3/2024', status: 'unknown', effective_from: [] }),
      ],
    });
    const second = await runToolContract(filawListAmendments, { statute, limit: 2, offset: 2 });
    expectTextParity(second);
    expect(second.structuredContent).toMatchObject({
      total: 5,
      offset: 2,
      next_offset: 4,
      rows: [
        expect.objectContaining({ act: '2/2024', status: 'expired', effective_to: ['2025-06-14'] }),
        expect.objectContaining({ act: '1/2024', status: 'in_force' }),
      ],
    });
    expect(
      filawListAmendments.output.parse(second.structuredContent).rows?.[0]?.served_version,
    ).toBeUndefined();
    const last = await runToolContract(filawListAmendments, { statute, limit: 2, offset: 4 });
    expectTextParity(last);
    expect(last.structuredContent).toMatchObject({
      total: 5,
      offset: 4,
      rows: [expect.objectContaining({ act: '1/2023', served_version: '20230001' })],
    });
    expect(filawListAmendments.output.parse(last.structuredContent).next_offset).toBeUndefined();
    expect(last.structuredContent).not.toHaveProperty('unscoped_rows');
    expect(filawListAmendments.output.parse(last.structuredContent).rows?.[0]).not.toHaveProperty(
      'change',
    );
  });

  it('applies inclusive date and status filters, reports limit clamp, and returns empty pages', async () => {
    const filters = {
      statute,
      status: 'expired' as const,
      effective_from: '2025-01-01',
      effective_to: '2025-01-01',
    };
    const filtered = await runToolContract(filawListAmendments, { ...filters, limit: 101 });
    expectTextParity(filtered);
    expect(filtered.structuredContent).toMatchObject({
      limit: 100,
      limit_clamp: 'The requested limit was reduced to 100.',
      total: 1,
      rows: [expect.objectContaining({ act: '2/2024' })],
    });
    const pastEnd = await runToolContract(filawListAmendments, { ...filters, offset: 2 });
    expectTextParity(pastEnd);
    expect(pastEnd.structuredContent).toMatchObject({ total: 1, offset: 2, rows: [] });
    const noMatch = await runToolContract(filawListAmendments, { ...filters, status: 'adopted' });
    expectTextParity(noMatch);
    expect(noMatch.structuredContent).toMatchObject({ total: 0, rows: [] });
  });

  it('defers excess provision addresses and rejects invalid request-level selections', async () => {
    const capped = await runToolContract(filawGetProvision, {
      statute,
      version: '20230001',
      provisions: [...Array.from({ length: 10 }, () => '7:3a'), 'invalid selector'],
    });
    expectTextParity(capped);
    expect(filawGetProvision.output.parse(capped.structuredContent).provisions).toHaveLength(10);
    expect(capped.structuredContent).toMatchObject({ deferred: ['invalid selector'] });
    const callsBeforeInvalid = http.calls.length;
    const empty = await runToolContract(filawGetProvision, { statute, provisions: [] });
    expect(empty.isError).toBe(true);
    expect(empty.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(JSON.stringify(empty.content)).toContain('provisions');
    for (const invalid of [
      await runToolContract(filawGetStatute, { statute, version: '20230001', asof: date }),
      await runToolContract(filawListAmendments, {
        statute,
        effective_from: date,
        effective_to: '2020-01-01',
      }),
    ]) {
      expect(invalid.isError).toBe(true);
      expect(invalid.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.ValidationError },
      });
      expect(JSON.stringify(invalid.content)).toMatch(
        /Use either asof or version|Set effective_from/,
      );
    }
    expect(http.calls).toHaveLength(callsBeforeInvalid);
  });
});

/**
 * Amending acts print only the changed parts of a section. The shapes follow 412/2026 (eIds on
 * every subsection with a known number) and 1408/2009 and 637/2021 (no eIds at all).
 */
describe('as-enacted subsection numbering', () => {
  const amendingWork = '/akn/fi/act/statute/2026/412';
  const olderWork = '/akn/fi/act/statute/2009/1408';
  const omission = '<hcontainer name="omission"/>';
  const headings = { fin: 'Otsikko', swe: 'Rubrik' } as const;
  let http: ReturnType<typeof stubFinlex>;

  afterEach(() => http.restore());

  function moment(text: string, path?: string) {
    return `<subsection${path ? ` eId="${path}"` : ''}><content><p>${text}</p></content></subsection>`;
  }

  function amendingAct(language: 'fin' | 'swe') {
    const chapter = (number: number, sections: string) =>
      `<chapter eId="chp_${number}"><num>${number} ${language === 'fin' ? 'luku' : 'kap.'}</num>${sections}</chapter>`;
    const section = (chapterNumber: number, number: string, parts: string) =>
      `<section eId="chp_${chapterNumber}__sec_${number.replace(' ', '')}"><num>${number} §</num><heading>${headings[language]}</heading>${parts}</section>`;
    const path = (chapterNumber: number, number: string, subsection: number) =>
      `chp_${chapterNumber}__sec_${number}__subsec_${subsection}`;
    return `<body><hcontainer name="statuteProvisionsWrapper">${[
      chapter(
        1,
        section(
          1,
          '3',
          moment('Whole first.', path(1, '3', 1)) + moment('Whole second.', path(1, '3', 2)),
        ) +
          section(
            1,
            '3 a',
            moment('Leading first.', path(1, '3a', 1)) + omission + moment('Later third.'),
          ),
      ),
      chapter(
        2,
        section(
          2,
          '4',
          `${omission}<subsection><intro><p>Intro.</p></intro>${omission}<paragraph><num>3)</num><content><p>Item three.</p></content></paragraph>${omission}</subsection>`,
        ) +
          section(
            2,
            '8',
            ['First', 'Second']
              .map(
                (text) =>
                  `${omission}<subsection><intro><p>${text} intro.</p></intro>${omission}<paragraph><num>3)</num><content><p>${text} item three.</p></content></paragraph></subsection>`,
              )
              .join(''),
          ),
      ),
      chapter(5, section(5, '7', omission + moment('Middle second.') + omission)),
      chapter(
        6,
        section(6, '1', omission + moment('Third.') + moment('Fourth.') + moment('Fifth.')) +
          section(6, '6', moment('Kept first.', path(6, '6', 1)) + omission),
      ),
      chapter(7, section(7, '13', omission + moment('Fourth of thirteen.'))),
    ].join('')}</hcontainer></body>`;
  }

  const olderAct = `<body><hcontainer name="statuteProvisionsWrapper">
    <section><num>58 §</num><heading>Otsikko</heading>${moment('First whole.')}${moment('Second whole.')}${moment('Third whole.')}</section>
    <section><num>45 §</num><heading>Otsikko</heading>${omission}<subsection><intro><p>Intro.</p></intro>${omission}<paragraph><num>2) </num><content><p>Item two.</p></content></paragraph>${omission}</subsection></section>
    <section><num>60 §</num><heading>Otsikko</heading>${omission}${moment('Later unnumbered.')}</section>
  </hcontainer></body>`;

  function stubEnacted(work: string, body: (language: 'fin' | 'swe') => string) {
    http = stubFinlex([
      ...(['fin', 'swe'] as const).map((language) => ({
        match: `${base}${work}/${language}@`,
        respond: new Response(expression(`${work}/${language}@`, body(language))),
      })),
      { match: /\/statute\/list\?/, respond: Response.json([]) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      { match: /\/main\.pdf$/, respond: new Response(null, { status: 404 }) },
    ]);
  }

  async function read(statute: string, provisions: string[], language: 'fin' | 'swe' = 'fin') {
    const run = await runToolContract(filawGetProvision, {
      statute,
      collection: 'as_enacted',
      language,
      provisions,
    });
    expectTextParity(run);
    return filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
  }

  it('keeps positional numbers in a section printed whole without eIds', async () => {
    stubEnacted(olderWork, () => olderAct);
    const [whole, second, missing] = await read('1408/2009', [
      '58 §',
      '58 § 2 mom.',
      '58 § 4 mom.',
    ]);
    expect(whole).toMatchObject({
      status: 'found',
      address: { section: '58' },
      markdown: '58 §\n\nOtsikko\n\n(1) First whole.\n\n(2) Second whole.\n\n(3) Third whole.',
      evidence: [expect.objectContaining({ path: 'body/hcontainer[1]/section[1]' })],
    });
    expect(second).toMatchObject({
      status: 'found',
      address: { section: '58', subsection: 2 },
      markdown: '(2) Second whole.',
      evidence: [expect.objectContaining({ path: 'body/hcontainer[1]/section[1]/subsection[2]' })],
    });
    expect(missing).toMatchObject({
      status: 'not_found',
      guidance: expect.stringContaining('filaw_get_statute'),
    });
  });

  it('emits document-unique ancestor-anchored evidence paths for eId-less elements in 412/2026 and 1408/2009', async () => {
    const distinctSiblingBody = (language: 'fin' | 'swe') =>
      amendingAct(language).replace(
        `<paragraph><num>3)</num><content><p>Second item three.</p></content></paragraph>`,
        `<paragraph><num>3)</num><content><p>Second item three.</p></content></paragraph><paragraph><num>4)</num><content><p>Second item four.</p></content></paragraph>`,
      );
    stubEnacted(amendingWork, distinctSiblingBody);
    const enacted412 = await read('412/2026', ['2:4', '2:4 3 kohta', '2:8 4 kohta']);
    expect(enacted412[0]).toMatchObject({
      status: 'found',
      evidence: [expect.objectContaining({ path: 'chp_2__sec_4' })],
    });
    expect(enacted412[1]).toMatchObject({
      status: 'found',
      evidence: [expect.objectContaining({ path: 'chp_2__sec_4/subsection[1]/paragraph[1]' })],
    });
    expect(enacted412[2]).toMatchObject({
      status: 'found',
      evidence: [expect.objectContaining({ path: 'chp_2__sec_8/subsection[2]/paragraph[2]' })],
    });
    http.restore();

    stubEnacted(olderWork, () => olderAct);
    const [item45] = await read('1408/2009', ['45 § 2 kohta']);
    expect(item45).toMatchObject({
      status: 'found',
      evidence: [
        expect.objectContaining({
          path: 'body/hcontainer[1]/section[2]/subsection[1]/paragraph[1]',
        }),
      ],
    });
    const stat = await runToolContract(filawGetStatute, {
      statute: '1408/2009',
      collection: 'as_enacted',
      include_evidence: true,
    });
    expectTextParity(stat);
    const parsed = filawGetStatute.output.parse(stat.structuredContent);
    expect(parsed.sections?.map(({ path, evidence }) => [path, evidence?.[0]?.path])).toEqual([
      [undefined, 'body/hcontainer[1]/section[1]'],
      [undefined, 'body/hcontainer[1]/section[2]'],
      [undefined, 'body/hcontainer[1]/section[3]'],
    ]);
  });

  it.each(['fin', 'swe'] as const)(
    'resolves subsections numbered by their eIds in %s',
    async (language) => {
      stubEnacted(amendingWork, amendingAct);
      const rows = await read(
        '412/2026',
        ['1:3', '1:3a 1 mom.', '6:6 1 mom.', '1:3 9 mom.'],
        language,
      );
      expect(rows).toMatchObject([
        {
          status: 'found',
          markdown: `3 §\n\n${headings[language]}\n\n(1) Whole first.\n\n(2) Whole second.`,
        },
        {
          status: 'found',
          address: { chapter: '1', section: '3a', subsection: 1 },
          markdown: '(1) Leading first.',
        },
        {
          status: 'found',
          address: { chapter: '6', section: '6', subsection: 1 },
          markdown: '(1) Kept first.',
        },
        { status: 'not_found', guidance: expect.stringContaining('filaw_get_statute') },
      ]);
    },
  );

  it.each(['fin', 'swe'] as const)(
    'labels no subsection after an omission and shows each omission in %s',
    async (language) => {
      stubEnacted(amendingWork, amendingAct);
      const heading = headings[language];
      const rows = await read('412/2026', ['1:3a', '2:4', '5:7', '6:1', '6:6', '7:13'], language);
      expect(rows.map(({ status, markdown }) => [status, markdown])).toEqual([
        ['found', `3 a §\n\n${heading}\n\n(1) Leading first.\n\n– – –\n\nLater third.`],
        ['found', `4 §\n\n${heading}\n\n– – –\n\nIntro.\n\n– – –\n\n3\\)\n\nItem three.\n\n– – –`],
        ['found', `7 §\n\n${heading}\n\n– – –\n\nMiddle second.\n\n– – –`],
        ['found', `1 §\n\n${heading}\n\n– – –\n\nThird.\n\nFourth.\n\nFifth.`],
        ['found', `6 §\n\n${heading}\n\n(1) Kept first.\n\n– – –`],
        ['found', `13 §\n\n${heading}\n\n– – –\n\nFourth of thirteen.`],
      ]);
    },
  );

  it.each([
    [
      'fin',
      ['6 luku 1 § 3 mom.', '2:4 3 kohta', '2:4 1 mom. 3 kohta', '2:4 5 kohta', '2:8 3 kohta'],
    ],
    [
      'swe',
      ['6 kap. 1 § 3 mom.', '2:4 3 punkt', '2:4 1 mom. 3 punkt', '2:4 5 punkt', '2:8 3 punkt'],
    ],
  ] as const)(
    'reports a subsection number the %s text does not establish as not found',
    async (language, [chapterForm, item, itemInSubsection, missingItem, repeatedItem]) => {
      stubEnacted(amendingWork, amendingAct);
      const unknown = [
        '6:1 1 mom.',
        chapterForm,
        '1:3a 2 mom.',
        '1:3a 3 mom.',
        '5:7 2 mom.',
        '6:6 2 mom.',
      ];
      const rows = await read(
        '412/2026',
        [...unknown, item, itemInSubsection, missingItem, repeatedItem],
        language,
      );
      const partial = {
        status: 'not_found',
        guidance:
          'This text prints only part of the section. Omitted parts show as – – –, and a subsection after an omission has no stated number. Request the section without a subsection or item to read every printed part.',
      };
      expect(rows.slice(0, unknown.length)).toEqual(
        unknown.map((requested) => ({ ...partial, requested })),
      );
      const [found, inSubsection, absent, repeated] = rows.slice(unknown.length);
      expect(found).toMatchObject({
        status: 'found',
        address: { chapter: '2', section: '4', item: 3 },
        markdown: '3\\)\n\nItem three.',
      });
      expect(found?.address).not.toHaveProperty('subsection');
      expect(inSubsection).toEqual({ ...partial, requested: itemInSubsection });
      expect(absent).toEqual({ ...partial, requested: missingItem });
      // The same item number in two unnumbered subsections leaves nothing to choose between.
      const itemAddress = { chapter: '2', section: '8', item: 3 };
      expect(repeated).toEqual({
        ...partial,
        status: 'ambiguous',
        requested: repeatedItem,
        candidates: [itemAddress, itemAddress],
      });
    },
  );

  it('applies the same rule to an older amending act without eIds', async () => {
    stubEnacted(olderWork, () => olderAct);
    const rows = await read('1408/2009', [
      '45 § 2 kohta',
      '45 § 1 mom. 2 kohta',
      '60 §',
      '60 § 1 mom.',
    ]);
    expect(rows[0]).toMatchObject({ status: 'found', address: { section: '45', item: 2 } });
    expect(rows[0]?.address).not.toHaveProperty('subsection');
    expect(rows.slice(1).map(({ status, markdown }) => [status, markdown])).toEqual([
      ['not_found', undefined],
      ['found', '60 §\n\nOtsikko\n\n– – –\n\nLater unnumbered.'],
      ['not_found', undefined],
    ]);
  });
});

describe('whole-act force and repeal metadata', () => {
  let http: ReturnType<typeof stubFinlex>;

  beforeAll(() => {
    vi.setSystemTime(new Date('2025-06-14T23:00:00Z'));
  });

  afterEach(() => http.restore());

  function actFixture(
    year: number,
    number: number,
    version: string,
    proprietary: string,
    language: 'fin' | 'swe' = 'fin',
  ) {
    const work = `/akn/fi/act/statute-consolidated/${year}/${number}`;
    const uri = `${work}/${language}@${version}`;
    const enactedUri = `/akn/fi/act/statute/${year}/${number}/${language}@`;
    const body = `<preface><p><docTitle>Vanha laki</docTitle></p></preface>
      <body><chapter eId="chp_1"><num>1 luku</num><heading>Yleiset säännökset</heading>
        <section eId="chp_1__sec_1"><num>1 §</num><content><p>Työsopimus on sopimus.</p></content></section>
      </chapter></body>`;
    const doc = (targetUri: string) =>
      new Response(
        expression(targetUri, body, {
          meta: `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">${proprietary}</proprietary>`,
        }),
      );
    const other = language === 'fin' ? 'swe' : 'fin';
    http = stubFinlex([
      { match: `${base}${work}/${language}@latest`, respond: () => doc(uri) },
      { match: base + uri, respond: () => doc(uri) },
      { match: base + enactedUri, respond: () => doc(enactedUri) },
      { match: new RegExp(`/${number}/${other}@`), respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + uri }]),
      },
      { match: /\/statute\/list\?/, respond: Response.json([{ akn_uri: base + enactedUri }]) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);
    return { statute: `${number}/${year}`, uri };
  }

  it('returns repealed with body evidence after a uniform repealedBy date and preserves prior and exact reads', async () => {
    const { statute: repealedStatute, uri } = actFixture(
      1970,
      320,
      '19991147',
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="1971-01-01"/></finlex:inForce>
       <finlex:repealedBy><finlex:statuteReference>
         <finlex:ref href="/akn/fi/act/statute-consolidated/2001/55">55/2001</finlex:ref>
         <finlex:inForce>
           <finlex:dateEntryIntoForce date="2001-06-01">1.6.2001</finlex:dateEntryIntoForce>
           <finlex:noteEditorial/>
         </finlex:inForce>
       </finlex:statuteReference></finlex:repealedBy>`,
    );

    const before = await runToolContract(filawGetProvision, {
      statute: repealedStatute,
      asof: '2001-05-31',
      provisions: ['1:1'],
    });
    expectTextParity(before);
    expect(before.structuredContent).toMatchObject({
      provisions: [
        { status: 'found', in_force_wording: expect.stringContaining('Työsopimus on sopimus.') },
      ],
    });

    for (const asof of ['2001-06-01', undefined]) {
      const after = await runToolContract(filawGetProvision, {
        statute: repealedStatute,
        asof,
        provisions: ['1:1'],
      });
      expectTextParity(after);
      const [row] = filawGetProvision.output.parse(after.structuredContent).provisions ?? [];
      expect(row).toMatchObject({
        status: 'repealed',
        snapshot_wording: expect.stringContaining('Työsopimus on sopimus.'),
        evidence: expect.arrayContaining([
          expect.objectContaining({
            path: 'body',
            expression_uri: uri,
            act: '55/2001',
            act_uri: '/akn/fi/act/statute/2001/55',
            effective_from: '2001-06-01',
          }),
        ]),
      });
      expect(row?.in_force_wording).toBeUndefined();
      expect(row?.markdown).toBeUndefined();
    }

    const exact = await runToolContract(filawGetProvision, {
      statute: repealedStatute,
      version: '19991147',
      provisions: ['1:1'],
    });
    expectTextParity(exact);
    expect(exact.structuredContent).toMatchObject({
      provisions: [
        { status: 'found', markdown: expect.stringContaining('Työsopimus on sopimus.') },
      ],
    });

    const enacted = await runToolContract(filawGetProvision, {
      statute: repealedStatute,
      collection: 'as_enacted',
      provisions: ['1:1'],
    });
    expectTextParity(enacted);
    expect(enacted.structuredContent).toMatchObject({
      provisions: [
        { status: 'found', markdown: expect.stringContaining('Työsopimus on sopimus.') },
      ],
    });

    const outline = await runToolContract(filawGetStatute, {
      statute: repealedStatute,
      asof: '2025-01-01',
      include_evidence: true,
    });
    expectTextParity(outline);
    expect(outline.structuredContent).toMatchObject({
      is_in_force: false,
      effective_from: '1971-01-01',
      effective_to: '2001-05-31',
      chapters: [
        {
          number: '1',
          sections: [
            expect.objectContaining({
              path: 'chp_1__sec_1',
              state: 'repealed',
              evidence: expect.arrayContaining([
                expect.objectContaining({
                  path: 'body',
                  act: '55/2001',
                  act_uri: '/akn/fi/act/statute/2001/55',
                  effective_from: '2001-06-01',
                }),
              ]),
            }),
          ],
        },
      ],
    });

    const chapterRead = await runToolContract(filawGetStatute, {
      statute: repealedStatute,
      asof: '2001-06-01',
      part: '1 luku',
    });
    expectTextParity(chapterRead);
    const parsedChapter = filawGetStatute.output.parse(chapterRead.structuredContent).chapters?.[0];
    expect(parsedChapter).toMatchObject({
      state: 'repealed',
      sections: [
        expect.objectContaining({
          path: 'chp_1__sec_1',
          state: 'repealed',
          evidence: expect.arrayContaining([
            expect.objectContaining({
              path: 'body',
              act: '55/2001',
              act_uri: '/akn/fi/act/statute/2001/55',
              effective_from: '2001-06-01',
            }),
          ]),
        }),
      ],
    });
    expect(parsedChapter?.wording).toBeUndefined();
    expect(parsedChapter?.sections?.[0]?.wording).toBeUndefined();
  });

  it('keeps direct dateInForceEnd expiry without repealedBy as absent and agreeing dateInForceEnd+repealedBy as repealed', async () => {
    const { statute: temporaryStatute } = actFixture(
      2010,
      1015,
      '20101015',
      `<finlex:isInForce value="false"/>
       <finlex:inForce>
         <finlex:dateEntryIntoForce date="2010-12-01"/>
         <finlex:dateInForceEnd date="2010-12-31"/>
       </finlex:inForce>`,
    );
    const duringTemp = await runToolContract(filawGetProvision, {
      statute: temporaryStatute,
      asof: '2010-12-31',
      provisions: ['1:1'],
    });
    const afterTemp = await runToolContract(filawGetProvision, {
      statute: temporaryStatute,
      asof: '2011-01-01',
      provisions: ['1:1'],
    });
    expectTextParity(duringTemp);
    expectTextParity(afterTemp);
    expect(duringTemp.structuredContent).toMatchObject({ provisions: [{ status: 'found' }] });
    expect(afterTemp.structuredContent).toMatchObject({ provisions: [{ status: 'not_found' }] });
    http.restore();

    const { statute: agreeingStatute } = actFixture(
      1995,
      106,
      '19950106',
      `<finlex:isInForce value="false"/>
       <finlex:inForce>
         <finlex:dateEntryIntoForce date="1995-02-01"/>
         <finlex:dateInForceEnd date="1997-02-14"/>
       </finlex:inForce>
       <finlex:repealedBy><finlex:statuteReference>
         <finlex:ref href="/akn/fi/act/statute-consolidated/1997/104">104/1997</finlex:ref>
         <finlex:inForce>
           <finlex:dateEntryIntoForce date="1997-02-15"/>
           <finlex:dateInForceEnd date="1998-12-31"/>
         </finlex:inForce>
       </finlex:statuteReference></finlex:repealedBy>`,
    );
    const onLastDay = await runToolContract(filawGetProvision, {
      statute: agreeingStatute,
      asof: '1997-02-14',
      provisions: ['1:1'],
    });
    const onRepealDay = await runToolContract(filawGetProvision, {
      statute: agreeingStatute,
      asof: '1997-02-15',
      provisions: ['1:1'],
    });
    expectTextParity(onLastDay);
    expectTextParity(onRepealDay);
    expect(onLastDay.structuredContent).toMatchObject({ provisions: [{ status: 'found' }] });
    const [repRow] = filawGetProvision.output.parse(onRepealDay.structuredContent).provisions ?? [];
    expect(repRow).toMatchObject({
      status: 'repealed',
      evidence: expect.arrayContaining([
        expect.objectContaining({
          path: 'body',
          act: '104/1997',
          act_uri: '/akn/fi/act/statute/1997/104',
          effective_from: '1997-02-15',
        }),
      ]),
    });
    expect(repRow?.in_force_wording).toBeUndefined();
    expect(repRow?.markdown).toBeUndefined();
  });

  it.each([
    [
      'conflicting dateInForceEnd and repealedBy',
      1020,
      `<finlex:isInForce value="false"/>
       <finlex:inForce>
         <finlex:dateEntryIntoForce date="2010-01-01"/>
         <finlex:dateInForceEnd date="2012-01-01"/>
       </finlex:inForce>
       <finlex:repealedBy><finlex:statuteReference>
         <finlex:ref href="/akn/fi/act/statute-consolidated/2013/10">10/2013</finlex:ref>
         <finlex:inForce><finlex:dateEntryIntoForce date="2013-01-01"/></finlex:inForce>
       </finlex:statuteReference></finlex:repealedBy>`,
      'conflicting_effect',
    ],
    [
      'non-empty noteEditorial inside repealedBy',
      1021,
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="2010-01-01"/></finlex:inForce>
       <finlex:repealedBy><finlex:statuteReference>
         <finlex:ref href="/akn/fi/act/statute-consolidated/2013/10">10/2013</finlex:ref>
         <finlex:inForce>
           <finlex:dateEntryIntoForce date="2013-01-01"/>
           <finlex:noteEditorial>osittain voimassa 2014 asti</finlex:noteEditorial>
         </finlex:inForce>
       </finlex:statuteReference></finlex:repealedBy>`,
      'staggered_or_conditional_commencement',
    ],
    [
      'multiple repealedBy refs with differing dates',
      1022,
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="2010-01-01"/></finlex:inForce>
       <finlex:repealedBy>
         <finlex:statuteReference>
           <finlex:ref href="/akn/fi/act/statute-consolidated/2013/10">10/2013</finlex:ref>
           <finlex:inForce><finlex:dateEntryIntoForce date="2013-01-01"/></finlex:inForce>
         </finlex:statuteReference>
         <finlex:statuteReference>
           <finlex:ref href="/akn/fi/act/statute-consolidated/2014/20">20/2014</finlex:ref>
           <finlex:inForce><finlex:dateEntryIntoForce date="2014-01-01"/></finlex:inForce>
         </finlex:statuteReference>
       </finlex:repealedBy>`,
      'staggered_or_conditional_commencement',
    ],
    [
      'repealedBy missing dateEntryIntoForce',
      1023,
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="2010-01-01"/></finlex:inForce>
       <finlex:repealedBy><finlex:statuteReference>
         <finlex:ref href="/akn/fi/act/statute-consolidated/2013/10">10/2013</finlex:ref>
       </finlex:statuteReference></finlex:repealedBy>`,
      'missing_commencement',
    ],
    [
      'isInForce false without effective_to or repealedBy',
      1024,
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="2010-12-01"/></finlex:inForce>
       <finlex:noteEditorial>kumoutunut, ks. L 955/2020</finlex:noteEditorial>`,
      'missing_commencement',
    ],
    [
      'malformed dateInForceEnd',
      1025,
      `<finlex:isInForce value="false"/>
       <finlex:inForce>
         <finlex:dateEntryIntoForce date="2010-01-01"/>
         <finlex:dateInForceEnd date="0000-00-00"/>
       </finlex:inForce>`,
      'missing_commencement',
    ],
  ] as const)(
    'returns unresolved (%s) when act-level end timing is uncertain or missing',
    async (_, number, proprietary, reason) => {
      const { statute: uncertainStatute } = actFixture(2010, number, `2010${number}`, proprietary);
      const run = await runToolContract(filawGetProvision, {
        statute: uncertainStatute,
        asof: '2025-01-01',
        provisions: ['1:1'],
      });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        provisions: [
          {
            status: 'unresolved',
            unresolved: [{ path: 'chp_1__sec_1', reason }],
          },
        ],
      });
      const outline = await runToolContract(filawGetStatute, {
        statute: uncertainStatute,
        asof: '2025-01-01',
      });
      expectTextParity(outline);
      const parsed = filawGetStatute.output.parse(outline.structuredContent);
      expect(parsed.effective_to).toBeUndefined();
      expect(parsed.chapters?.[0]?.sections?.[0]?.state).toBe('unresolved');
    },
  );

  it('keeps a future-starting act with isInForce false effective on and after its start date', async () => {
    const { statute: futureStatute } = actFixture(
      2026,
      1030,
      '20261030',
      `<finlex:isInForce value="false"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="2030-01-01"/></finlex:inForce>`,
    );
    const before = await runToolContract(filawGetProvision, {
      statute: futureStatute,
      asof: '2029-12-31',
      provisions: ['1:1'],
    });
    const after = await runToolContract(filawGetProvision, {
      statute: futureStatute,
      asof: '2030-06-01',
      provisions: ['1:1'],
    });
    expectTextParity(before);
    expectTextParity(after);
    expect(before.structuredContent).toMatchObject({ provisions: [{ status: 'not_found' }] });
    expect(after.structuredContent).toMatchObject({ provisions: [{ status: 'found' }] });
  });

  it('validates sourceDate in statuteBasics and omits invalid dateEntryIntoForce', async () => {
    const { statute: badStartStatute } = actFixture(
      2010,
      1031,
      '20101031',
      `<finlex:isInForce value="true"/>
       <finlex:inForce><finlex:dateEntryIntoForce date="0000-00-00"/></finlex:inForce>`,
    );
    const stat = await runToolContract(filawGetStatute, {
      statute: badStartStatute,
      version: '20101031',
    });
    expectTextParity(stat);
    expect(filawGetStatute.output.parse(stat.structuredContent).effective_from).toBeUndefined();
  });
});

describe('translation dateTranslated (#53)', () => {
  let http: ReturnType<typeof stubFinlex>;

  afterEach(() => http.restore());

  function translationXml(
    uri: string,
    {
      dateIssued,
      dateConsolidated,
      dateTranslated,
      dateProduced,
    }: {
      dateIssued?: string;
      dateConsolidated?: string;
      dateTranslated?: string;
      dateProduced?: string;
    },
  ) {
    const work = uri.slice(0, uri.lastIndexOf('/'));
    const lang = /\/([a-z]{3})@/.exec(uri)?.[1] ?? 'eng';
    return `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <act name="main">
        <meta>
          <identification source="#finlex">
            <FRBRWork>
              <FRBRuri value="${work}"/>
              ${dateIssued ? `<FRBRdate date="${dateIssued}" name="dateIssued"/>` : ''}
            </FRBRWork>
            <FRBRExpression>
              <FRBRuri value="${uri}"/>
              ${dateConsolidated ? `<FRBRdate date="${dateConsolidated}" name="dateConsolidated"/>` : ''}
              ${dateTranslated ? `<FRBRdate date="${dateTranslated}" name="dateTranslated"/>` : ''}
              <FRBRlanguage language="${lang}"/>
            </FRBRExpression>
            <FRBRManifestation>
              <FRBRuri value="${uri}.akn"/>
              ${dateProduced ? `<FRBRdate date="${dateProduced}" name="dateProduced"/>` : ''}
              <FRBRformat value="pdf"/>
            </FRBRManifestation>
          </identification>
        </meta>
        <body><componentRef showAs="main.pdf" src="main.pdf"/></body>
      </act>
    </akomaNtoso>`;
  }

  it('reads FRBRExpression FRBRdate[@name="dateTranslated"] without substituting other FRBR dates', async () => {
    const statuteWork = '/akn/fi/act/statute-consolidated/2001/550';
    const finUri = `${statuteWork}/fin@20251390`;
    const enactedUri = '/akn/fi/act/statute/2001/550/fin@';
    const transRoot = '/akn/fi/act/statute-foreign-language-translation/2001/550';
    const engUri = `${transRoot}/eng@20180597`;
    const deuUri = `${transRoot}/deu@`;
    const rusUri = `${transRoot}/rus@20111112`;

    const body = `<preface><p><docTitle>Työsopimuslaki</docTitle></p></preface>
      <body><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>`;

    http = stubFinlex([
      {
        match: `${base}${statuteWork}/fin@latest`,
        respond: new Response(expression(finUri, body)),
      },
      { match: base + finUri, respond: new Response(expression(finUri, body)) },
      { match: base + enactedUri, respond: new Response(expression(enactedUri, body)) },
      { match: /\/550\/swe@/, respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + finUri }]),
      },
      {
        match: /\/statute-foreign-language-translation\/list\?/,
        respond: Response.json([
          { akn_uri: base + engUri },
          { akn_uri: base + deuUri },
          { akn_uri: base + rusUri },
        ]),
      },
      {
        match: base + engUri,
        respond: new Response(
          translationXml(engUri, {
            dateIssued: '2001-01-26',
            dateConsolidated: '2025-06-27',
            dateTranslated: '2025-09-29',
            dateProduced: '2025-10-06',
          }),
        ),
      },
      {
        match: base + deuUri,
        respond: new Response(
          translationXml(deuUri, {
            dateIssued: '1919-07-17',
            dateConsolidated: '1998-06-26',
            dateProduced: '2025-10-23',
          }),
        ),
      },
      {
        match: base + rusUri,
        respond: new Response(
          translationXml(rusUri, {
            dateIssued: '1999-06-11',
            dateConsolidated: '2018-10-05',
            dateTranslated: '0000-00-00',
            dateProduced: '2025-08-28',
          }),
        ),
      },
    ]);

    const run = await runToolContract(filawGetStatute, {
      statute: '550/2001',
      version: '20251390',
      part: '7 luku',
    });
    expectTextParity(run);
    const parsed = filawGetStatute.output.parse(run.structuredContent);
    expect(parsed.translations).toEqual([
      {
        uri: engUri,
        language: 'eng',
        translated: '2025-09-29',
        last_amendment: '597/2018',
        url: `${base}${engUri}/main.pdf`,
      },
      {
        uri: deuUri,
        language: 'deu',
        url: `${base}${deuUri}/main.pdf`,
      },
      {
        uri: rusUri,
        language: 'rus',
        last_amendment: '1112/2011',
        url: `${base}${rusUri}/main.pdf`,
      },
    ]);
    expect(parsed.translations?.[1]).not.toHaveProperty('translated');
    expect(parsed.translations?.[2]).not.toHaveProperty('translated');
    const translationRequests = http.calls.filter(({ request }) =>
      request.url.includes('statute-foreign-language-translation'),
    );
    expect(translationRequests).toHaveLength(4);
  });
});

describe('as-enacted enacting_clause and affectedDocument links (#55)', () => {
  let http: ReturnType<typeof stubFinlex>;

  afterEach(() => http?.restore());

  it('renders affectedDocument as a link in markdown() and plain text when compareWording is true', () => {
    const uri = '/akn/fi/act/statute/2025/1390/fin@';
    const [doc] = parseDocuments(
      expression(
        uri,
        `<preamble><formula name="enactingClause">
          <blockContainer><block name="repeals"><i>kumotaan</i> työsopimuslain (<affectedDocument href="/akn/fi/act/statute/2001/55">55/2001</affectedDocument>) 7 luvun 1 §, sekä <affectedDocument href="javascript:alert(1)">unsafe</affectedDocument> ja <affectedDocument>bare</affectedDocument>.</block></blockContainer>
        </formula></preamble><body><section><num>1 §</num><content><p>Teksti.</p></content></section></body>`,
      ),
    );
    const formula = first(doc, 'formula');
    expect(markdown(formula, uri)).toBe(
      '*kumotaan* työsopimuslain ([55/2001](<https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute/2001/55>)) 7 luvun 1 §, sekä unsafe ja bare.',
    );
    expect(markdown(formula, uri, true)).toBe(
      '*kumotaan* työsopimuslain (55/2001) 7 luvun 1 §, sekä unsafe ja bare.',
    );
  });

  it('includes enacting_clause on as-enacted outlines (fin and swe), joins multiple clauses, and omits on other reads', async () => {
    const fin1390 = '/akn/fi/act/statute/2025/1390/fin@';
    const swe1390 = '/akn/fi/act/statute/2025/1390/swe@';
    const fin896 = '/akn/fi/act/statute/2024/896/fin@';
    const fin1 = '/akn/fi/act/statute/2024/1/fin@';
    const finMulti = '/akn/fi/act/statute/2024/897/fin@';
    const finEmptyClause = '/akn/fi/act/statute/2024/898/fin@';
    const consWork = '/akn/fi/act/statute-consolidated/2001/551';
    const consUri = `${consWork}/fin@20251390`;

    const doc1390Fin = expression(
      fin1390,
      `<preface><p><docTitle>Laki työsopimuslain 7 luvun muuttamisesta</docTitle></p></preface>
      <preamble><formula name="enactingClause">
        <p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer><block name="repeals"><i>kumotaan</i> työsopimuslain (<affectedDocument href="/akn/fi/act/statute/2001/55">55/2001</affectedDocument>) 7 luvun 1 §,</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 7 luvun 2 § sekä 3 §:n 1 momentti, sekä</block></blockContainer>
        <blockContainer><block name="insertions"><i>lisätään</i> 7 lukuun uusi 2 a § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_2"><num>2 §</num><content><p>Teksti.</p></content></section></chapter></hcontainer>
        <hcontainer eId="entryIntoForce" name="entryIntoForce"><content><p>Tämä laki tulee voimaan 1.1.2026.</p></content></hcontainer>
      </body>`,
    );
    const doc1390Swe = expression(
      swe1390,
      `<preface><p><docTitle>Lag om ändring av 7 kap. i arbetsavtalslagen</docTitle></p></preface>
      <preamble><formula name="enactingClause">
        <p>I enlighet med riksdagens beslut</p>
        <blockContainer><block name="repeals"><i>upphävs</i> i arbetsavtalslagen (<affectedDocument href="/akn/fi/act/statute/2001/55">55/2001</affectedDocument>) 7 kap. 1 §,</block></blockContainer>
        <blockContainer><block name="substitutions"><i>ändras</i> 7 kap. 2 § och 3 § 1 mom., samt</block></blockContainer>
        <blockContainer><block name="insertions"><i>fogas</i> till 7 kap. en ny 2 a § som följer:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter eId="chp_7"><num>7 kap.</num><section eId="chp_7__sec_2"><num>2 §</num><content><p>Text.</p></content></section></chapter></hcontainer></body>`,
    );
    const doc896 = expression(
      fin896,
      `<preface><p><docTitle>Laki ilmastolain muuttamisesta</docTitle></p></preface>
      <preamble><formula name="enactingClause">
        <p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer><block name="repeals"><i>kumotaan</i> ilmastolain (<affectedDocument href="/akn/fi/act/statute/2022/423">423/2022</affectedDocument>) 14 a § ja 21 b §:n 5 momentti, sekä</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 §:n 1 momentti seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><section><num>3 §</num><content><p>Soveltamisala.</p></content></section></hcontainer></body>`,
    );
    const doc1 = expression(
      fin1,
      `<preface><p><docTitle>Suomen Pankin ilmoitus</docTitle></p></preface>
      <body><hcontainer name="statuteTextWrapper"><content><p>Ilmoitus.</p></content></hcontainer></body>`,
    );
    const docMulti = expression(
      finMulti,
      `<preface><p><docTitle>Monilauseinen laki</docTitle></p></preface>
      <preamble>
        <formula name="enactingClause"><p>Ensimmäinen johtolause.</p></formula>
        <formula name="enactingClause"/>
        <formula name="enactingClause"><p>Toinen johtolause.</p></formula>
      </preamble>
      <body><section><num>1 §</num><content><p>Teksti.</p></content></section></body>`,
    );
    const docEmptyClause = expression(
      finEmptyClause,
      `<preface><p><docTitle>Tyhjä johtolause</docTitle></p></preface>
      <preamble><formula name="enactingClause"><p>   </p></formula></preamble>
      <body><section><num>1 §</num><content><p>Teksti.</p></content></section></body>`,
    );
    const docConsolidated = expression(
      consUri,
      `<preface><p><docTitle>Työsopimuslaki</docTitle></p></preface>
      <preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti säädetään:</p></formula></preamble>
      <body><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>`,
    );

    http = stubFinlex([
      { match: base + fin1390, respond: new Response(doc1390Fin) },
      { match: base + swe1390, respond: new Response(doc1390Swe) },
      { match: base + fin896, respond: new Response(doc896) },
      { match: base + fin1, respond: new Response(doc1) },
      { match: base + finMulti, respond: new Response(docMulti) },
      { match: base + finEmptyClause, respond: new Response(docEmptyClause) },
      { match: `${base}${consWork}/fin@latest`, respond: new Response(docConsolidated) },
      { match: base + consUri, respond: new Response(docConsolidated) },
      {
        match: `${base}/akn/fi/act/statute/2001/551/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      { match: /\/swe@/, respond: new Response(null, { status: 404 }) },
      { match: /\/statute\/list\?/, respond: Response.json([]) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + consUri }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    const outlineFin = await runToolContract(filawGetStatute, {
      statute: '1390/2025',
      collection: 'as_enacted',
    });
    expectTextParity(outlineFin);
    expect(filawGetStatute.output.parse(outlineFin.structuredContent).enacting_clause).toBe(
      [
        'Eduskunnan päätöksen mukaisesti',
        '*kumotaan* työsopimuslain ([55/2001](<https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute/2001/55>)) 7 luvun 1 §,',
        '*muutetaan* 7 luvun 2 § sekä 3 §:n 1 momentti, sekä',
        '*lisätään* 7 lukuun uusi 2 a § seuraavasti:',
      ].join('\n\n'),
    );

    const outlineSwe = await runToolContract(filawGetStatute, {
      statute: '1390/2025',
      collection: 'as_enacted',
      language: 'swe',
    });
    expectTextParity(outlineSwe);
    expect(filawGetStatute.output.parse(outlineSwe.structuredContent).enacting_clause).toBe(
      [
        'I enlighet med riksdagens beslut',
        '*upphävs* i arbetsavtalslagen ([55/2001](<https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute/2001/55>)) 7 kap. 1 §,',
        '*ändras* 7 kap. 2 § och 3 § 1 mom., samt',
        '*fogas* till 7 kap. en ny 2 a § som följer:',
      ].join('\n\n'),
    );

    const outline896 = await runToolContract(filawGetStatute, {
      statute: '896/2024',
      collection: 'as_enacted',
    });
    expectTextParity(outline896);
    expect(filawGetStatute.output.parse(outline896.structuredContent).enacting_clause).toContain(
      '([423/2022](<https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute/2022/423>)) 14 a § ja 21 b §:n 5 momentti',
    );

    const outlineMulti = await runToolContract(filawGetStatute, {
      statute: '897/2024',
      collection: 'as_enacted',
    });
    expectTextParity(outlineMulti);
    expect(filawGetStatute.output.parse(outlineMulti.structuredContent).enacting_clause).toBe(
      'Ensimmäinen johtolause.\n\nToinen johtolause.',
    );

    for (const input of [
      { statute: '1/2024', collection: 'as_enacted' as const },
      { statute: '898/2024', collection: 'as_enacted' as const },
      { statute: '1390/2025', collection: 'as_enacted' as const, part: '7 luku' },
      { statute: '1390/2025', collection: 'as_enacted' as const, part: 'entry_into_force' },
      { statute: '551/2001', version: '20251390' },
    ]) {
      const run = await runToolContract(filawGetStatute, input);
      expectTextParity(run);
      expect(run.structuredContent).not.toHaveProperty('enacting_clause');
    }
  });
});

describe('commencement_labels selection (#56)', () => {
  let http: ReturnType<typeof stubFinlex>;

  afterEach(() => http.restore());

  function stubCommencementFixture() {
    const statuteWork = '/akn/fi/act/statute-consolidated/2001/552';
    const finUri = `${statuteWork}/fin@20251390`;
    const sweUri = `${statuteWork}/swe@20251390`;
    const enactedUri = '/akn/fi/act/statute/2001/552/fin@';

    const doc = (uri: string, language: 'fin' | 'swe') =>
      expression(
        uri,
        `<preface><p><docTitle>${language === 'fin' ? 'Työsopimuslaki' : 'Arbetsavtalslag'}</docTitle></p></preface>
        <body>
          <chapter eId="chp_7"><num>7 ${language === 'fin' ? 'luku' : 'kap.'}</num>
            <section eId="chp_7__sec_1"><num>1 §</num><content><p>Teksti.</p></content></section>
          </chapter>
          <chapter eId="chp_14" xmlns:finlex="http://data.finlex.fi/schema/finlex" finlex:entryIntoForce="true"><num>14 ${language === 'fin' ? 'luku' : 'kap.'}</num>
            <content><p>${language === 'fin' ? 'Tämä laki tulee voimaan 1 päivänä kesäkuuta 2001.' : 'Denna lag träder i kraft den 1 juni 2001.'}</p></content>
          </chapter>
          <hcontainer name="amendmentEntryIntoForceAndApplianceProvisions">
            <hcontainer name="entryIntoForce" eId="entryIntoForce_20220032"><heading>32/2022</heading>
              <content><p>${language === 'fin' ? 'Vuoden 2022 siirtymäsäännös.' : 'Övergångsbestämmelse 2022.'}</p></content>
            </hcontainer>
            <hcontainer name="entryIntoForce" eId="entryIntoForce_20240248"><heading>248/2024</heading>
              <content><p>${language === 'fin' ? 'Vuoden 2024 siirtymäsäännös.' : 'Övergångsbestämmelse 2024.'}</p></content>
            </hcontainer>
            <hcontainer name="entryIntoForce" eId="entryIntoForce_20251390"><heading>1390/2025</heading>
              <content><p>${language === 'fin' ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2026.' : 'Denna lag träder i kraft den 1 januari 2026.'}</p></content>
            </hcontainer>
          </hcontainer>
        </body>`,
        {
          meta: `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <finlex:isInForce value="true"/>
            <finlex:inForce><finlex:dateEntryIntoForce date="2001-06-01"/></finlex:inForce>
            <finlex:amendedBy>
              <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2022/32">32/2022</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2022-08-01"/></finlex:inForce></finlex:statuteReference>
              <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/248">248/2024</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2024-05-18"/></finlex:inForce></finlex:statuteReference>
              <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1390">1390/2025</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
            </finlex:amendedBy>
          </proprietary>`,
        },
      );

    const enactedDoc = expression(
      enactedUri,
      `<preface><p><docTitle>Alkuperäinen</docTitle></p></preface>
      <body>
        <section><num>1 §</num><content><p>Teksti.</p></content></section>
        <hcontainer eId="entryIntoForce" name="entryIntoForce"><content><p>Tämä laki tulee voimaan 1.6.2001.</p></content></hcontainer>
      </body>`,
    );

    http = stubFinlex([
      { match: `${base}${statuteWork}/fin@latest`, respond: new Response(doc(finUri, 'fin')) },
      { match: base + finUri, respond: new Response(doc(finUri, 'fin')) },
      { match: `${base}${statuteWork}/swe@latest`, respond: new Response(doc(sweUri, 'swe')) },
      { match: base + sweUri, respond: new Response(doc(sweUri, 'swe')) },
      { match: base + enactedUri, respond: new Response(enactedDoc) },
      {
        match: base + enactedUri.replace('/fin@', '/swe@'),
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + finUri }, { akn_uri: base + sweUri }]),
      },
      { match: /\/statute\/list\?/, respond: Response.json([{ akn_uri: base + enactedUri }]) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);
    return { statute: '552/2001', finUri, sweUri, enactedUri };
  }

  it('filters commencement blocks by label in source order across languages and reports missing labels', async () => {
    const { statute: target, finUri, sweUri, enactedUri } = stubCommencementFixture();

    for (const [language, expectedText] of [
      ['fin', '1 päivänä tammikuuta 2026'],
      ['swe', '1 januari 2026'],
    ] as const) {
      const single = await runToolContract(filawGetStatute, {
        statute: target,
        version: '20251390',
        language,
        part: 'entry_into_force',
        commencement_labels: ['20251390'],
      });
      expectTextParity(single);
      const parsed = filawGetStatute.output.parse(single.structuredContent);
      expect(parsed.commencement).toEqual([
        {
          path: 'entryIntoForce_20251390',
          label: '20251390',
          effective_from: ['2026-01-01'],
          effective_to: [],
          markdown: expect.stringContaining(expectedText),
        },
      ]);
      expect(single.structuredContent).not.toHaveProperty('missing_commencement_labels');
      expect(parsed.notices).toBeUndefined();
    }

    const dedupSourceOrder = await runToolContract(filawGetStatute, {
      statute: target,
      version: '20251390',
      part: 'entry_into_force',
      commencement_labels: [' 20251390 ', '', '  ', '20220032', '20251390'],
    });
    expectTextParity(dedupSourceOrder);
    expect(
      filawGetStatute.output
        .parse(dedupSourceOrder.structuredContent)
        .commencement?.map((row) => row.label),
    ).toEqual(['20220032', '20251390']);
    expect(dedupSourceOrder.structuredContent).not.toHaveProperty('missing_commencement_labels');

    const partialMissing = await runToolContract(filawGetStatute, {
      statute: target,
      version: '20251390',
      part: 'entry_into_force',
      commencement_labels: ['20251390', ' 99999999 ', '99999999', '11111111'],
    });
    expectTextParity(partialMissing);
    const partialData = filawGetStatute.output.parse(partialMissing.structuredContent);
    expect(partialData.commencement?.map((row) => row.label)).toEqual(['20251390']);
    expect(partialData.missing_commencement_labels).toEqual(['99999999', '11111111']);
    expect(partialData.notices?.join(' ')).toContain(finUri);
    expect(partialData.notices?.join(' ')).toContain('99999999');
    expect(partialData.notices?.join(' ')).toContain('11111111');

    const allMissing = await runToolContract(filawGetStatute, {
      statute: target,
      language: 'swe',
      asof: '2026-02-01',
      part: 'entry_into_force',
      commencement_labels: ['88888888'],
    });
    expectTextParity(allMissing);
    expect(allMissing.structuredContent).toMatchObject({
      status: 'found',
      commencement: [],
      missing_commencement_labels: ['88888888'],
      notices: [expect.stringContaining(sweUri)],
    });

    // Unlabeled original block on as_enacted does not match any requested label.
    const enactedFiltered = await runToolContract(filawGetStatute, {
      statute: target,
      collection: 'as_enacted',
      part: 'entry_into_force',
      commencement_labels: ['20251390'],
    });
    expectTextParity(enactedFiltered);
    expect(enactedFiltered.structuredContent).toMatchObject({
      status: 'found',
      commencement: [],
      missing_commencement_labels: ['20251390'],
      notices: [expect.stringContaining(enactedUri)],
    });
  });

  it('treats empty or all-blank commencement_labels as omitted and rejects non-blank labels outside entry_into_force before I/O', async () => {
    const { statute: target } = stubCommencementFixture();

    for (const blank of [[], [''], ['  ', '']] as const) {
      const eif = await runToolContract(filawGetStatute, {
        statute: target,
        version: '20251390',
        part: 'entry_into_force',
        commencement_labels: [...blank],
      });
      expectTextParity(eif);
      expect(
        filawGetStatute.output.parse(eif.structuredContent).commencement?.map((row) => row.label),
      ).toEqual([undefined, '20220032', '20240248', '20251390']);
      expect(eif.structuredContent).not.toHaveProperty('missing_commencement_labels');

      const outline = await runToolContract(filawGetStatute, {
        statute: target,
        version: '20251390',
        commencement_labels: [...blank],
      });
      expectTextParity(outline);
      expect(outline.structuredContent).toMatchObject({ status: 'found' });

      const chapter = await runToolContract(filawGetStatute, {
        statute: target,
        version: '20251390',
        part: '7 luku',
        commencement_labels: [...blank],
      });
      expectTextParity(chapter);
      expect(chapter.structuredContent).toMatchObject({ status: 'found', part: '7 luku' });
    }

    const callsBeforeInvalid = http.calls.length;
    for (const invalid of [
      { statute: target, version: '20251390', commencement_labels: ['20251390'] },
      { statute: target, version: '20251390', part: '7 luku', commencement_labels: [' 20251390 '] },
    ]) {
      const run = await runToolContract(filawGetStatute, invalid);
      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'commencement_labels_without_entry_into_force',
            recovery: { hint: expect.stringContaining('entry_into_force') },
          },
        },
      });
      expect(JSON.stringify(run.content)).toContain('commencement_labels_without_entry_into_force');
    }
    expect(http.calls).toHaveLength(callsBeforeInvalid);
  });
});

describe('translation availability and translation_type (#57)', () => {
  let http: ReturnType<typeof stubFinlex>;

  afterEach(() => http?.restore());

  const titleOnly1919Deu = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <act name="main">
        <meta>
            <identification source="#organization_fi.finlex">
                <FRBRWork>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001"/>
                    <FRBRdate date="1919-07-17" name="dateIssued"/>
                    <FRBRcountry value="fi"/>
                    <FRBRsubtype value="statute-foreign-language-translation"/>
                    <FRBRnumber value="94-001"/>
                    <FRBRprescriptive value="false"/>
                    <FRBRauthoritative value="false"/>
                </FRBRWork>
                <FRBRExpression>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/deu@/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/deu@"/>
                    <FRBRdate date="1998-06-26" name="dateConsolidated"/>
                    <FRBRversionNumber value="191994-001"/>
                    <FRBRlanguage language="deu"/>
                </FRBRExpression>
                <FRBRManifestation>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/deu@/!main.xml"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/deu@.akn"/>
                    <FRBRdate date="2025-10-23" name="dateProduced"/>
                    <FRBRformat value="xml"/>
                </FRBRManifestation>
            </identification>
            <proprietary source="#organization_fi.finlex">
                <finlex:isRepealed value="false"/>
                <finlex:title language="fin">Suomen hallitusmuoto</finlex:title>
                <finlex:title language="swe">Regeringsform för Finland</finlex:title>
                <finlex:title language="deu">Finnische Regierungsform</finlex:title>
                <finlex:translationType value="titleOnly"/>
            </proprietary>
        </meta>
        <body>
            <hcontainer name="none"/>
        </body>
    </act>
</akomaNtoso>`;

  const titleOnly1919Eng = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <act name="main">
        <meta>
            <identification source="#organization_fi.finlex">
                <FRBRWork>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001"/>
                    <FRBRdate date="1919-07-17" name="dateIssued"/>
                    <FRBRcountry value="fi"/>
                    <FRBRsubtype value="statute-foreign-language-translation"/>
                    <FRBRnumber value="94-001"/>
                    <FRBRprescriptive value="false"/>
                    <FRBRauthoritative value="false"/>
                </FRBRWork>
                <FRBRExpression>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/eng@/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/eng@"/>
                    <FRBRdate date="1998-06-26" name="dateConsolidated"/>
                    <FRBRversionNumber value="191994-001"/>
                    <FRBRlanguage language="eng"/>
                </FRBRExpression>
                <FRBRManifestation>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/eng@/!main.xml"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1919/94-001/eng@.akn"/>
                    <FRBRdate date="2025-10-23" name="dateProduced"/>
                    <FRBRformat value="xml"/>
                </FRBRManifestation>
            </identification>
            <proprietary source="#organization_fi.finlex">
                <finlex:isRepealed value="false"/>
                <finlex:title language="fin">Suomen Hallitusmuoto</finlex:title>
                <finlex:title language="swe">Finlands grundlag</finlex:title>
                <finlex:title language="eng">Constitution Act of Finland</finlex:title>
                <finlex:translationType value="titleOnly"/>
            </proprietary>
        </meta>
        <body>
            <hcontainer name="none"/>
        </body>
    </act>
</akomaNtoso>`;

  const titleOnly1922Eng = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <act name="main">
        <meta>
            <identification source="#organization_fi.finlex">
                <FRBRWork>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1922/311/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1922/311"/>
                    <FRBRdate date="1922-12-29" name="dateIssued"/>
                    <FRBRcountry value="fi"/>
                    <FRBRsubtype value="statute-foreign-language-translation"/>
                    <FRBRnumber value="311"/>
                    <FRBRprescriptive value="false"/>
                    <FRBRauthoritative value="false"/>
                </FRBRWork>
                <FRBRExpression>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1922/311/eng@19960386/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1922/311/eng@19960386"/>
                    <FRBRdate date="1996-06-07" name="dateConsolidated"/>
                    <FRBRdate date="1998-02-09" name="dateTranslated"/>
                    <FRBRversionNumber value="1922311"/>
                    <FRBRlanguage language="eng"/>
                </FRBRExpression>
                <FRBRManifestation>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1922/311/eng@19960386/!main.xml"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1922/311/eng@19960386.akn"/>
                    <FRBRdate date="2026-07-10" name="dateProduced"/>
                    <FRBRformat value="xml"/>
                </FRBRManifestation>
            </identification>
            <proprietary source="#organization_fi.finlex">
                <finlex:isRepealed value="true"/>
                <finlex:title language="fin">Asetus kielilain täytäntöönpanosta</finlex:title>
                <finlex:title language="swe">Förordning angående verkställighet av språklagen</finlex:title>
                <finlex:title language="eng">Decree on the Implementation of the Language Act</finlex:title>
                <finlex:translationType value="titleOnly"/>
            </proprietary>
        </meta>
        <body>
            <hcontainer name="none"/>
        </body>
    </act>
</akomaNtoso>`;

  const file2001Eng = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <act name="main">
        <meta>
            <identification source="#organization_fi.finlex">
                <FRBRWork>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/2001/55/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/2001/55"/>
                    <FRBRdate date="2001-01-26" name="dateIssued"/>
                    <FRBRcountry value="fi"/>
                    <FRBRsubtype value="statute-foreign-language-translation"/>
                    <FRBRnumber value="55"/>
                    <FRBRprescriptive value="false"/>
                    <FRBRauthoritative value="false"/>
                </FRBRWork>
                <FRBRExpression>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/2001/55/eng@20180597/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/2001/55/eng@20180597"/>
                    <FRBRdate date="2025-06-27" name="dateConsolidated"/>
                    <FRBRdate date="2025-09-29" name="dateTranslated"/>
                    <FRBRversionNumber value="200155"/>
                    <FRBRlanguage language="eng"/>
                </FRBRExpression>
                <FRBRManifestation>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/2001/55/eng@20180597/!main.xml"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/2001/55/eng@20180597.akn"/>
                    <FRBRdate date="2025-10-06" name="dateProduced"/>
                    <FRBRformat value="pdf"/>
                </FRBRManifestation>
            </identification>
            <proprietary source="#organization_fi.finlex">
                <finlex:isRepealed value="false"/>
                <finlex:title language="fin">Työsopimuslaki</finlex:title>
                <finlex:title language="swe">Arbetsavtalslag</finlex:title>
                <finlex:title language="eng">Employment Contracts Act</finlex:title>
                <finlex:translationType value="file"/>
            </proprietary>
        </meta>
        <body>
            <componentRef showAs="main.pdf" src="main.pdf"/>
        </body>
    </act>
</akomaNtoso>`;

  const file1999Deu = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <act name="main">
        <meta>
            <identification source="#organization_fi.finlex">
                <FRBRWork>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1999/731/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1999/731"/>
                    <FRBRdate date="1999-06-11" name="dateIssued"/>
                    <FRBRcountry value="fi"/>
                    <FRBRsubtype value="statute-foreign-language-translation"/>
                    <FRBRnumber value="731"/>
                    <FRBRprescriptive value="false"/>
                    <FRBRauthoritative value="false"/>
                </FRBRWork>
                <FRBRExpression>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1999/731/deu@/!main"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1999/731/deu@"/>
                    <FRBRdate date="2018-10-05" name="dateConsolidated"/>
                    <FRBRdate date="1999-12-31" name="dateTranslated"/>
                    <FRBRversionNumber value="1999731"/>
                    <FRBRlanguage language="deu"/>
                </FRBRExpression>
                <FRBRManifestation>
                    <FRBRthis value="/akn/fi/act/statute-foreign-language-translation/1999/731/deu@/!main.xml"/>
                    <FRBRuri value="/akn/fi/act/statute-foreign-language-translation/1999/731/deu@.akn"/>
                    <FRBRdate date="2025-08-28" name="dateProduced"/>
                    <FRBRformat value="pdf"/>
                </FRBRManifestation>
            </identification>
            <proprietary source="#organization_fi.finlex">
                <finlex:isRepealed value="false"/>
                <finlex:title language="fin">Suomen perustuslaki</finlex:title>
                <finlex:title language="swe">Finlands grundlag</finlex:title>
                <finlex:title language="deu">Grundgesetz Finnlands</finlex:title>
                <finlex:translationType value="file"/>
            </proprietary>
        </meta>
        <body>
            <componentRef showAs="main.pdf" src="main.pdf"/>
        </body>
    </act>
</akomaNtoso>`;

  function buildTranslationXml(
    uri: string,
    {
      translationType,
      body = '<body><hcontainer name="none"/></body>',
    }: { translationType?: string | undefined; body?: string },
  ) {
    const transWork = uri.slice(0, uri.lastIndexOf('/'));
    const lang = /\/([a-z]{3})@/.exec(uri)?.[1] ?? 'eng';
    const proprietary =
      translationType !== undefined
        ? `<proprietary source="#finlex"><finlex:translationType value="${translationType}"/></proprietary>`
        : '';
    return `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <act name="main">
        <meta>
          <identification source="#finlex">
            <FRBRWork><FRBRuri value="${transWork}"/></FRBRWork>
            <FRBRExpression>
              <FRBRuri value="${uri}"/>
              <FRBRlanguage language="${lang}"/>
            </FRBRExpression>
            <FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation>
          </identification>
          ${proprietary}
        </meta>
        ${body}
      </act>
    </akomaNtoso>`;
  }

  function stubStatuteWithTranslations(
    year: number,
    num: string,
    label: string,
    entries: { uri: string; response: Response }[],
    titleOnlyStatute = false,
  ) {
    const sw = `/akn/fi/act/statute-consolidated/${year}/${num}`;
    const finUri = `${sw}/fin@${label}`;
    const enactedUri = `/akn/fi/act/statute/${year}/${num}/fin@`;
    const body = titleOnlyStatute
      ? '<preface><p><docTitle>Suomen hallitusmuoto</docTitle></p></preface><body finlex:contentAbsent="true"/>'
      : '<preface><p><docTitle>Testilaki</docTitle></p></preface><body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>';
    const docXml = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <act name="main">
        <meta>
          <identification source="#finlex">
            <FRBRWork><FRBRuri value="${sw}"/></FRBRWork>
            <FRBRExpression><FRBRuri value="${finUri}"/></FRBRExpression>
            <FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation>
          </identification>
        </meta>
        ${body}
      </act>
    </akomaNtoso>`;
    return stubFinlex([
      { match: `${base}${sw}/fin@latest`, respond: new Response(docXml) },
      { match: base + finUri, respond: new Response(docXml) },
      { match: base + enactedUri, respond: new Response(null, { status: 404 }) },
      { match: new RegExp(`/${num}/swe@`), respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + finUri }]),
      },
      {
        match: /\/statute-foreign-language-translation\/list\?/,
        respond: Response.json(entries.map(({ uri }) => ({ akn_uri: base + uri }))),
      },
      ...entries.map(({ uri, response }) => ({
        match: base + uri,
        respond: response,
      })),
    ]);
  }

  it('omits url and reports translation_type="titleOnly" for unversioned 94-001/1919 fixtures without extra requests', async () => {
    const deuUri = '/akn/fi/act/statute-foreign-language-translation/1919/94-001/deu@';
    const engUri = '/akn/fi/act/statute-foreign-language-translation/1919/94-001/eng@';
    http = stubStatuteWithTranslations(
      1919,
      '94-001',
      '19980480',
      [
        { uri: deuUri, response: new Response(titleOnly1919Deu) },
        { uri: engUri, response: new Response(titleOnly1919Eng) },
      ],
      true,
    );

    const run = await runToolContract(filawGetStatute, {
      statute: '94-001/1919',
      version: '19980480',
    });
    expectTextParity(run);
    const parsed = filawGetStatute.output.parse(run.structuredContent);
    expect(parsed.status).toBe('title_only');
    expect(parsed.translations).toEqual([
      { uri: deuUri, language: 'deu', translation_type: 'titleOnly' },
      { uri: engUri, language: 'eng', translation_type: 'titleOnly' },
    ]);
    for (const row of parsed.translations ?? []) {
      expect(row).not.toHaveProperty('url');
    }
    const translationRequests = http.calls.filter(({ request }) =>
      request.url.includes('statute-foreign-language-translation'),
    );
    expect(translationRequests).toHaveLength(3);
  });

  it('omits url for versioned titleOnly (311/1922/eng@19960386) while preserving translated date and last_amendment', async () => {
    const engUri = '/akn/fi/act/statute-foreign-language-translation/1922/311/eng@19960386';
    http = stubStatuteWithTranslations(1922, '311', '19960386', [
      { uri: engUri, response: new Response(titleOnly1922Eng) },
    ]);

    const run = await runToolContract(filawGetStatute, {
      statute: '311/1922',
      version: '19960386',
      part: '1 luku',
    });
    expectTextParity(run);
    const parsed = filawGetStatute.output.parse(run.structuredContent);
    expect(parsed.translations).toEqual([
      {
        uri: engUri,
        language: 'eng',
        translated: '1998-02-09',
        last_amendment: '386/1996',
        translation_type: 'titleOnly',
      },
    ]);
    expect(parsed.translations?.[0]).not.toHaveProperty('url');
    const translationRequests = http.calls.filter(({ request }) =>
      request.url.includes('statute-foreign-language-translation'),
    );
    expect(translationRequests).toHaveLength(2);
  });

  it('emits url from componentRef and translation_type="file" for versioned 55/2001 and unversioned 731/1999 fixtures', async () => {
    const eng55Uri = '/akn/fi/act/statute-foreign-language-translation/2001/55/eng@20180597';
    http = stubStatuteWithTranslations(2001, '55', '20251390', [
      { uri: eng55Uri, response: new Response(file2001Eng) },
    ]);

    const run55 = await runToolContract(filawGetStatute, {
      statute: '55/2001',
      version: '20251390',
      part: '1 luku',
    });
    expectTextParity(run55);
    const parsed55 = filawGetStatute.output.parse(run55.structuredContent);
    expect(parsed55.translations).toEqual([
      {
        uri: eng55Uri,
        language: 'eng',
        translated: '2025-09-29',
        last_amendment: '597/2018',
        translation_type: 'file',
        url: `${base}${eng55Uri}/main.pdf`,
      },
    ]);
    expect(
      http.calls.filter(({ request }) =>
        request.url.includes('statute-foreign-language-translation'),
      ),
    ).toHaveLength(2);
    http.restore();

    const deu731Uri = '/akn/fi/act/statute-foreign-language-translation/1999/731/deu@';
    http = stubStatuteWithTranslations(1999, '731', '20180817', [
      { uri: deu731Uri, response: new Response(file1999Deu) },
    ]);

    const run731 = await runToolContract(filawGetStatute, {
      statute: '731/1999',
      version: '20180817',
      part: '1 luku',
    });
    expectTextParity(run731);
    const parsed731 = filawGetStatute.output.parse(run731.structuredContent);
    expect(parsed731.translations).toEqual([
      {
        uri: deu731Uri,
        language: 'deu',
        translated: '1999-12-31',
        translation_type: 'file',
        url: `${base}${deu731Uri}/main.pdf`,
      },
    ]);
    expect(
      http.calls.filter(({ request }) =>
        request.url.includes('statute-foreign-language-translation'),
      ),
    ).toHaveLength(2);
  });

  it('handles custom safe src, missing componentRef, unsafe src, titleOnly with componentRef, absent translationType, and 404 expression', async () => {
    const root = '/akn/fi/act/statute-foreign-language-translation/2004/570';
    const customUri = `${root}/eng@20240001`;
    const missingRefUri = `${root}/fra@20240002`;
    const traversalUri = `${root}/deu@20240003`;
    const absoluteUrlUri = `${root}/spa@20240004`;
    const leadingSlashUri = `${root}/ita@20240005`;
    const titleOnlyWithRefUri = `${root}/nld@20240006`;
    const noTypeWithRefUri = `${root}/pol@20240007`;
    const emptyTypeNoRefUri = `${root}/por@20240008`;
    const missingDocUri = `${root}/rus@20240009`;

    http = stubStatuteWithTranslations(2004, '570', '20240010', [
      {
        uri: customUri,
        response: new Response(
          buildTranslationXml(customUri, {
            translationType: 'file',
            body: '<body><componentRef showAs="en.pdf" src="files/en-2024.pdf"/></body>',
          }),
        ),
      },
      {
        uri: missingRefUri,
        response: new Response(
          buildTranslationXml(missingRefUri, {
            translationType: 'file',
            body: '<body><hcontainer name="none"/></body>',
          }),
        ),
      },
      {
        uri: traversalUri,
        response: new Response(
          buildTranslationXml(traversalUri, {
            translationType: 'file',
            body: '<body><componentRef src="../secret.pdf"/></body>',
          }),
        ),
      },
      {
        uri: absoluteUrlUri,
        response: new Response(
          buildTranslationXml(absoluteUrlUri, {
            translationType: 'file',
            body: '<body><componentRef src="https://evil.example/a.pdf"/></body>',
          }),
        ),
      },
      {
        uri: leadingSlashUri,
        response: new Response(
          buildTranslationXml(leadingSlashUri, {
            translationType: 'file',
            body: '<body><componentRef src="/etc/passwd"/></body>',
          }),
        ),
      },
      {
        uri: titleOnlyWithRefUri,
        response: new Response(
          buildTranslationXml(titleOnlyWithRefUri, {
            translationType: 'titleOnly',
            body: '<body><componentRef showAs="main.pdf" src="main.pdf"/></body>',
          }),
        ),
      },
      {
        uri: noTypeWithRefUri,
        response: new Response(
          buildTranslationXml(noTypeWithRefUri, {
            body: '<body><componentRef showAs="main.pdf" src="main.pdf"/></body>',
          }),
        ),
      },
      {
        uri: emptyTypeNoRefUri,
        response: new Response(
          buildTranslationXml(emptyTypeNoRefUri, {
            translationType: '',
            body: '<body><hcontainer name="none"/></body>',
          }),
        ),
      },
      {
        uri: missingDocUri,
        response: new Response(null, { status: 404 }),
      },
    ]);

    const run = await runToolContract(filawGetStatute, {
      statute: '570/2004',
      version: '20240010',
      part: '1 luku',
    });
    expectTextParity(run);
    const parsed = filawGetStatute.output.parse(run.structuredContent);
    expect(parsed.translations).toEqual([
      {
        uri: customUri,
        language: 'eng',
        last_amendment: '1/2024',
        translation_type: 'file',
        url: `${base}${customUri}/files/en-2024.pdf`,
      },
      {
        uri: missingRefUri,
        language: 'fra',
        last_amendment: '2/2024',
        translation_type: 'file',
      },
      {
        uri: traversalUri,
        language: 'deu',
        last_amendment: '3/2024',
        translation_type: 'file',
      },
      {
        uri: absoluteUrlUri,
        language: 'spa',
        last_amendment: '4/2024',
        translation_type: 'file',
      },
      {
        uri: leadingSlashUri,
        language: 'ita',
        last_amendment: '5/2024',
        translation_type: 'file',
      },
      {
        uri: titleOnlyWithRefUri,
        language: 'nld',
        last_amendment: '6/2024',
        translation_type: 'titleOnly',
      },
      {
        uri: noTypeWithRefUri,
        language: 'pol',
        last_amendment: '7/2024',
        url: `${base}${noTypeWithRefUri}/main.pdf`,
      },
      {
        uri: emptyTypeNoRefUri,
        language: 'por',
        last_amendment: '8/2024',
      },
      {
        uri: missingDocUri,
        language: 'rus',
        last_amendment: '9/2024',
      },
    ]);
    for (const index of [1, 2, 3, 4, 5, 7, 8]) {
      expect(parsed.translations?.[index]).not.toHaveProperty('url');
    }
    for (const index of [6, 7, 8]) {
      expect(parsed.translations?.[index]).not.toHaveProperty('translation_type');
    }
    const translationRequests = http.calls.filter(({ request }) =>
      request.url.includes('statute-foreign-language-translation'),
    );
    expect(translationRequests).toHaveLength(10);
  });

  it('documents title-only translation records in filaw_list_reference coverage', async () => {
    const run = await runToolContract(listReferenceTool, {});
    expectTextParity(run);
    const data = listReferenceTool.output.parse(run.structuredContent);
    expect(data.coverage).toContainEqual(expect.stringMatching(/title-only.*without a PDF/i));
  });
});

describe('section editorial_notes and chapterWording coordination (#80)', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeAll(() => vi.setSystemTime(new Date('2026-12-25T10:00:00Z')));
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http?.restore());

  function stubSingleStatute(
    year: number,
    num: string,
    label: string,
    body: string,
    meta: string,
    lang: 'fin' | 'swe' = 'fin',
  ) {
    const sw = `/akn/fi/act/statute-consolidated/${year}/${num}`;
    const uri = `${sw}/${lang}@${label}`;
    const otherLang = lang === 'fin' ? 'swe' : 'fin';
    const xml = expression(uri, body, { meta });
    return stubFinlex([
      { match: `${base}${sw}/${lang}@latest`, respond: new Response(xml) },
      { match: base + uri, respond: new Response(xml) },
      { match: new RegExp(`/${num}/${otherLang}@`), respond: new Response(null, { status: 404 }) },
      {
        match: new RegExp(`/statute/${year}/${num}/`),
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: base + uri }]),
      },
      {
        match: /\/statute-foreign-language-translation\/list\?/,
        respond: Response.json([]),
      },
    ]);
  }

  it('returns sibling note_1 on 1290/2002 1:5 (unresolved) and 1:5 1 mom. 14 kohta, attaches it on chapter read, and omits on outline and misses', async () => {
    const body = `<preface><p><docTitle>Työttömyysturvalaki</docTitle></p></preface>
      <body><part eId="part_1"><chapter eId="part_1__chp_1"><num>1 luku</num><heading>Yleiset säännökset</heading>
        <section eId="part_1__chp_1__sec_5"><num>5 §</num><heading>Määritelmät</heading>
          <subsection eId="part_1__chp_1__sec_5__subsec_1">
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_1v20260049"><num>1)</num><content><p>1 kohta on kumottu.</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_14"><num>14)</num><content><p>virkasuhteella kirkkolain (1054/1993) mukaista virkasuhdetta.</p></content></paragraph>
          </subsection>
        </section>
        <hcontainer eId="note_1" name="noteAuthorial"><content><p>KirkkoL <ref href="/akn/fi/act/statute-consolidated/1993/1054">1054/1993</ref> on kumottu L:lla <ref href="/akn/fi/act/statute-consolidated/2023/652">652/2023</ref>. Ks. KirkkoL <ref href="/akn/fi/act/statute-consolidated/2023/652#chp_7__sec_4">652/2023 7 luku 4 §</ref>.</p></content></hcontainer>
        <section eId="part_1__chp_1__sec_6"><num>6 §</num><heading>Yrittäjä</heading><content><p>Yrittäjäteksti.</p></content></section>
      </chapter></part></body>`;
    const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2003-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2026/709">709/2026</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2026-09-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    http = stubSingleStatute(2002, '1290', '20260709', body, meta);

    const expectedNote = `KirkkoL [1054/1993](<${base}/akn/fi/act/statute-consolidated/1993/1054>) on kumottu L:lla [652/2023](<${base}/akn/fi/act/statute-consolidated/2023/652>). Ks. KirkkoL [652/2023 7 luku 4 §](<${base}/akn/fi/act/statute-consolidated/2023/652#chp_7__sec_4>).`;

    for (const selector of [{ asof: '2026-12-25' }, { version: '20260709' }]) {
      const prov = await runToolContract(filawGetProvision, {
        statute: '1290/2002',
        ...selector,
        provisions: ['1:5', '1:5 1 mom. 14 kohta', '1:99', 'not a valid address'],
      });
      expectTextParity(prov);
      const parsed = filawGetProvision.output.parse(prov.structuredContent);
      expect(parsed.provisions?.[0]?.status).toBe('asof' in selector ? 'unresolved' : 'found');
      expect(parsed.provisions?.[0]?.editorial_notes).toEqual([expectedNote]);
      expect(parsed.provisions?.[1]?.editorial_notes).toEqual([expectedNote]);
      expect(parsed.provisions?.[2]).toMatchObject({ status: 'not_found' });
      expect(parsed.provisions?.[2]?.editorial_notes).toBeUndefined();
      expect(parsed.provisions?.[3]).toMatchObject({
        status: 'not_found',
        reason: 'invalid_provision_address',
      });
      expect(parsed.provisions?.[3]?.editorial_notes).toBeUndefined();

      const chapter = await runToolContract(filawGetStatute, {
        statute: '1290/2002',
        ...selector,
        part: '1 luku',
      });
      expectTextParity(chapter);
      const chData = filawGetStatute.output.parse(chapter.structuredContent);
      expect(chData.chapters?.[0]?.wording).toBeUndefined();
      const sec5 = chData.chapters?.[0]?.sections?.find((s) => s.address?.section === '5');
      const sec6 = chData.chapters?.[0]?.sections?.find((s) => s.address?.section === '6');
      expect(sec5?.editorial_notes).toEqual([expectedNote]);
      expect(sec6?.editorial_notes).toBeUndefined();
    }

    const outline = await runToolContract(filawGetStatute, {
      statute: '1290/2002',
      version: '20260709',
    });
    expectTextParity(outline);
    const outData = filawGetStatute.output.parse(outline.structuredContent);
    expect(outData.chapters?.[0]?.sections?.every((s) => s.editorial_notes === undefined)).toBe(
      true,
    );
  });

  it.each(['fin', 'swe'] as const)(
    'returns note_1 (internal) and note_2 (between 26 § variants) in %s while preserving 24 § snapshot_wording and omitting note_2 from 4 luku wording',
    async (lang) => {
      const note1Text =
        lang === 'fin'
          ? 'L:lla <ref href="/akn/fi/act/statute/2026/1219">1219/2026</ref> muutettu 5 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:'
          : '5 mom. har ändrats genom L <ref href="/akn/fi/act/statute/2026/1219">1219/2026</ref>, som träder i kraft 1.1.2027. Den tidigare formen lyder:';
      const note2Text =
        lang === 'fin'
          ? 'L:lla <ref href="/akn/fi/act/statute/2026/1219">1219/2026</ref> muutettu 26 § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:'
          : '26 § har ändrats genom L <ref href="/akn/fi/act/statute/2026/1219">1219/2026</ref>, som träder i kraft 1.1.2027. Den tidigare formen lyder:';
      const body = `<preface><p><docTitle>${lang === 'fin' ? 'Tietosuojalaki' : 'Dataskyddslag'}</docTitle></p></preface>
        <body><chapter eId="chp_4"><num>${lang === 'fin' ? '4 luku' : '4 kap.'}</num><heading>Oikeusturva</heading>
          <section eId="chp_4__sec_24"><num>24 §</num><heading>Seuraamusmaksu</heading>
            <subsection eId="chp_4__sec_24__subsec_5v20261219"><content><p>Uusi 5 mom.</p></content></subsection>
            <hcontainer eId="note_1" name="noteAuthorial"><content><p>${note1Text}</p></content></hcontainer>
            <subsection eId="chp_4__sec_24__subsec_5"><content><p>Vanha 5 mom.</p></content></subsection>
          </section>
          <section eId="chp_4__sec_26v20261219"><num>26 §</num><heading>Rangaistussäännökset</heading><content><p>Uusi 26 §.</p></content></section>
          <hcontainer eId="note_2" name="noteAuthorial"><content><p>${note2Text}</p></content></hcontainer>
          <section eId="chp_4__sec_26"><num>26 §</num><heading>Rangaistussäännökset</heading><content><p>Vanha 26 §.</p></content></section>
        </chapter></body>`;
      const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <finlex:isInForce value="true"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="2019-01-01"/></finlex:inForce>
        <finlex:amendedBy>
          <finlex:statuteReference>
            <finlex:ref href="/akn/fi/act/statute/2026/1219">1219/2026</finlex:ref>
            <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
          </finlex:statuteReference>
        </finlex:amendedBy>
      </proprietary>`;
      http = stubSingleStatute(2018, '1050', '20261219', body, meta, lang);

      for (const selector of [{ asof: '2026-12-25' }, { version: '20261219' }]) {
        const prov = await runToolContract(filawGetProvision, {
          statute: '1050/2018',
          language: lang,
          ...selector,
          provisions: ['24 §', '26 §'],
        });
        expectTextParity(prov);
        const data = filawGetProvision.output.parse(prov.structuredContent);
        const sec24 = data.provisions?.[0];
        const sec26 = data.provisions?.[1];
        expect(sec24?.editorial_notes).toHaveLength(1);
        expect(sec24?.editorial_notes?.[0]).toContain(
          `[1219/2026](<${base}/akn/fi/act/statute/2026/1219>)`,
        );
        expect(sec24?.snapshot_wording).toContain('1219/2026');
        expect(sec26?.editorial_notes).toHaveLength(1);
        expect(sec26?.editorial_notes?.[0]).toContain(
          `[1219/2026](<${base}/akn/fi/act/statute/2026/1219>)`,
        );

        const ch = await runToolContract(filawGetStatute, {
          statute: '1050/2018',
          language: lang,
          ...selector,
          part: lang === 'fin' ? '4 luku' : '4 kap.',
        });
        expectTextParity(ch);
        const chData = filawGetStatute.output.parse(ch.structuredContent);
        expect(chData.chapters?.[0]?.wording).toBeUndefined();
        expect(chData.chapters?.[0]?.sections?.[0]?.editorial_notes).toEqual(
          sec24?.editorial_notes,
        );
        expect(chData.chapters?.[0]?.sections?.[1]?.editorial_notes).toEqual(
          sec26?.editorial_notes,
        );
      }
    },
  );

  it('collects multi-variant between+after notes, nested subsection notes, part- and body-parented sibling notes, and repealed/future section notes', async () => {
    const body = `<preface><p><docTitle>Moninote-laki</docTitle></p></preface>
      <body>
        <part eId="part_2"><chapter eId="part_2__chp_1"><num>1 luku</num><heading>Verovelvollisuus</heading>
          <section eId="part_2__chp_1__sec_9av20260547"><num>9 a §</num><content><p>Versio 2026.</p></content></section>
          <hcontainer eId="note_3" name="noteAuthorial"><content><p>Note 3 between 2026 and 2025.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_9av20250390"><num>9 a §</num><content><p>Versio 2025.</p></content></section>
          <hcontainer eId="note_4" name="noteAuthorial"><content><p>Note 4 between 2025 and 2023.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_9av20231194"><num>9 a §</num><content><p>Versio 2023.</p></content></section>
          <hcontainer eId="note_5" name="noteAuthorial"><content><p>Note 5 after 2023.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_9bv20260323"><num>9 b §</num><content><p>Uusi 9 b §.</p></content></section>
          <hcontainer eId="note_6" name="noteAuthorial"><content><p>Note 6 belongs only to 9 b §.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_64av20240702"><num>64 a §</num><content><p>Voimassa 2026–2029.</p></content></section>
          <hcontainer eId="note_38" name="noteAuthorial"><content><p>Note 38 between 64a variants.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_64av20201205"><num>64 a §</num>
            <subsection eId="part_2__chp_1__sec_64av20201205__subsec_1"><content><p>Vanha 64a.</p></content></subsection>
            <hcontainer eId="note_39" name="noteAuthorial"><content><p>Note 39 inside expired 64a variant.</p></content></hcontainer>
          </section>
          <hcontainer eId="note_40" name="noteAuthorial"><content><p>Note 40 after 64a family.</p></content></hcontainer>
          <section eId="part_2__chp_1__sec_225"><num>225 §</num>
            <subsection eId="part_2__chp_1__sec_225__subsec_1">
              <paragraph eId="part_2__chp_1__sec_225__subsec_1__para_7v20260178"><num>7)</num><content><p>Uusi 7 kohta.</p></content></paragraph>
              <hcontainer eId="note_10" name="noteAuthorial"><content><p>7 kohtaa sovelletaan 1.1.2028 alkaen.</p></content></hcontainer>
              <hcontainer eId="note_11" name="noteAuthorial"><content><p>7 kohta on muutettu L:lla 178/2026.</p></content></hcontainer>
              <paragraph eId="part_2__chp_1__sec_225__subsec_1__para_7"><num>7)</num><content><p>Vanha 7 kohta.</p></content></paragraph>
            </subsection>
          </section>
          <section eId="part_2__chp_1__sec_10v20260323"><num>10 §</num><content><p>10 § on kumottu.</p></content></section>
          <hcontainer eId="note_rep" name="noteAuthorial"><content><p>Kumottu L:lla 323/2026.</p></content></hcontainer>
        </chapter></part>
        <part eId="part_4">
          <section eId="part_4__sec_110av20251141"><num>110 a §</num><content><p>Osan alainen pykälä.</p></content></section>
          <hcontainer eId="note_68" name="noteAuthorial"><content><p>L:lla <ref href="/akn/fi/act/statute/2025/1141">1141/2025</ref> lisätty 110 a § tuli voimaan 1.1.2026.</p></content></hcontainer>
          <section eId="part_4__sec_111"><num>111 §</num><content><p>Seuraava pykälä.</p></content></section>
        </part>
        <section eId="sec_200"><num>200 §</num><content><p>Body-parented section.</p></content></section>
        <hcontainer eId="note_body" name="noteAuthorial"><content><p>Body-parented sibling note.</p></content></hcontainer>
      </body>`;
    const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="1993-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/547">547/2026</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/390">390/2025</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/><finlex:dateInForceEnd date="2026-12-31"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2023/1194">1194/2023</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2024-01-01"/><finlex:dateInForceEnd date="2025-12-31"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/323">323/2026</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/702">702/2024</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/><finlex:dateInForceEnd date="2029-12-31"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2020/1205">1205/2020</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2021-01-01"/><finlex:dateInForceEnd date="2025-12-31"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/178">178/2026</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-04-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1141">1141/2025</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    http = stubSingleStatute(1992, '1535', '20260547', body, meta);

    const exact = await runToolContract(filawGetProvision, {
      statute: '1535/1992',
      version: '20260547',
      provisions: ['1:9a', '1:9b', '1:64a', '1:225', '1:225 1 mom.', '1:10', '110 a §', '200 §'],
    });
    expectTextParity(exact);
    const exactRows = filawGetProvision.output.parse(exact.structuredContent).provisions ?? [];
    expect(exactRows[0]?.editorial_notes).toEqual([
      'Note 3 between 2026 and 2025.',
      'Note 4 between 2025 and 2023.',
      'Note 5 after 2023.',
    ]);
    expect(exactRows[1]?.editorial_notes).toEqual(['Note 6 belongs only to 9 b §.']);
    expect(exactRows[2]?.editorial_notes).toEqual([
      'Note 38 between 64a variants.',
      'Note 39 inside expired 64a variant.',
      'Note 40 after 64a family.',
    ]);
    expect(exactRows[3]?.editorial_notes).toEqual([
      '7 kohtaa sovelletaan 1.1.2028 alkaen.',
      '7 kohta on muutettu L:lla 178/2026.',
    ]);
    expect(exactRows[4]?.editorial_notes).toEqual(exactRows[3]?.editorial_notes);
    expect(exactRows[5]?.status).toBe('repealed');
    expect(exactRows[5]?.editorial_notes).toEqual(['Kumottu L:lla 323/2026.']);
    expect(exactRows[6]?.editorial_notes).toEqual([
      `L:lla [1141/2025](<${base}/akn/fi/act/statute/2025/1141>) lisätty 110 a § tuli voimaan 1.1.2026.`,
    ]);
    expect(exactRows[7]?.editorial_notes).toEqual(['Body-parented sibling note.']);

    const dated = await runToolContract(filawGetProvision, {
      statute: '1535/1992',
      asof: '2026-12-25',
      provisions: ['1:64a', '1:9b'],
    });
    expectTextParity(dated);
    const datedRows = filawGetProvision.output.parse(dated.structuredContent).provisions ?? [];
    // Dated read selecting the 2026–2029 variant omits internal note_39 from the unselected expired variant,
    // while keeping family sibling notes note_38 and note_40.
    expect(datedRows[0]?.editorial_notes).toEqual([
      'Note 38 between 64a variants.',
      'Note 40 after 64a family.',
    ]);
    expect(datedRows[1]?.status).toBe('not_yet_in_force');
    expect(datedRows[1]?.editorial_notes).toEqual(['Note 6 belongs only to 9 b §.']);

    // Before the original act commenced, absent sections map to not_found and omit editorial_notes.
    const beforeAct = await runToolContract(filawGetProvision, {
      statute: '1535/1992',
      asof: '1990-01-01',
      provisions: ['200 §'],
    });
    expectTextParity(beforeAct);
    const beforeRows = filawGetProvision.output.parse(beforeAct.structuredContent).provisions ?? [];
    expect(beforeRows[0]?.status).toBe('not_found');
    expect(beforeRows[0]?.editorial_notes).toBeUndefined();
  });

  it('omits editorial_notes on ambiguous provision rows and excludes part-level chapter-sibling notes', async () => {
    const body = `<preface><p><docTitle>Sairausvakuutuslaki</docTitle></p></preface>
      <body>
        <part eId="part_2">
          <chapter eId="part_2__chp_3av20250528"><num>3 a luku</num><heading>Väliaikainen</heading>
            <section eId="part_2__chp_3av20250528__sec_7a"><num>7 a §</num><content><p>Luku 3a.</p></content></section>
          </chapter>
          <hcontainer eId="note_8" name="noteAuthorial"><content><p>L:lla 528/2025 lisätty 3 a luku on väliaikaisesti voimassa.</p></content></hcontainer>
          <chapter eId="part_2__chp_4"><num>4 luku</num><heading>Matkakustannukset</heading>
            <section eId="part_2__chp_4__sec_7av20251053"><num>7 a §</num><content><p>Uusi 7 a §.</p></content></section>
            <hcontainer eId="note_11" name="noteAuthorial"><content><p>Note 11 between 4:7a variants.</p></content></hcontainer>
            <section eId="part_2__chp_4__sec_7av20171144"><num>7 a §</num><content><p>Vanha 7 a §.</p></content></section>
            <hcontainer eId="note_12" name="noteAuthorial"><content><p>Note 12 after 4:7a variants.</p></content></hcontainer>
          </chapter>
        </part>
      </body>`;
    const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2005-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1053">1053/2025</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2017/1144">1144/2017</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2018-01-01"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    http = stubSingleStatute(2004, '1224', '20251053', body, meta);

    const run = await runToolContract(filawGetProvision, {
      statute: '1224/2004',
      version: '20251053',
      provisions: ['7 a §', '3a:7a', '4:7a'],
    });
    expectTextParity(run);
    const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(rows[0]?.status).toBe('ambiguous');
    expect(rows[0]?.editorial_notes).toBeUndefined();
    // Part-level note_8 after <chapter eId="part_2__chp_3a"> must not bleed into 3a:7a.
    expect(rows[1]?.status).toBe('found');
    expect(rows[1]?.editorial_notes).toBeUndefined();
    // Multi-variant 4:7a collects note_11 (between) and note_12 (after) in order.
    expect(rows[2]?.editorial_notes).toEqual([
      'Note 11 between 4:7a variants.',
      'Note 12 after 4:7a variants.',
    ]);
  });

  it('retains unassigned chapter-level noteAuthorial before the first section and after crossHeading in both chapterWording branches', async () => {
    const body = `<preface><p><docTitle>Lukuhuomautuslaki</docTitle></p></preface>
      <body><chapter eId="chp_1"><num>1 luku</num><heading>Yleistä</heading>
        <hcontainer eId="note_head" name="noteAuthorial"><content><p>Chapter-level note before first section.</p></content></hcontainer>
        <section eId="chp_1__sec_1"><num>1 §</num><content><p>Pykälä 1.</p></content></section>
        <hcontainer eId="note_sec1" name="noteAuthorial"><content><p>Section 1 assigned note.</p></content></hcontainer>
        <crossHeading eId="chp_1__crossHeading_1">Väliotsikko</crossHeading>
        <hcontainer eId="note_cross" name="noteAuthorial"><content><p>Note right after crossHeading.</p></content></hcontainer>
        <section eId="chp_1__sec_2"><num>2 §</num><content><p>Pykälä 2.</p></content></section>
        <hcontainer eId="note_sec2" name="noteAuthorial"><content><p>Section 2 assigned note.</p></content></hcontainer>
      </chapter></body>`;
    const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2020-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2025/100">100/2025</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    http = stubSingleStatute(2020, '50', '20250100', body, meta);

    // Dated read exercises chapter.composedParts branch; exact read exercises unaltered markdown() branch.
    for (const selector of [{ asof: '2026-12-25' }, { version: '20250100' }]) {
      const ch = await runToolContract(filawGetStatute, {
        statute: '50/2020',
        ...selector,
        part: '1 luku',
      });
      expectTextParity(ch);
      const parsed = filawGetStatute.output.parse(ch.structuredContent);
      const wording = parsed.chapters?.[0]?.wording ?? '';
      expect(wording).toBe(
        'Chapter-level note before first section.\n\nVäliotsikko\n\nNote right after crossHeading.',
      );
      expect(parsed.chapters?.[0]?.sections?.[0]?.editorial_notes).toEqual([
        'Section 1 assigned note.',
      ]);
      expect(parsed.chapters?.[0]?.sections?.[1]?.editorial_notes).toEqual([
        'Section 2 assigned note.',
      ]);
    }
  });
});

describe('cross-collection miss guidance (#76)', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http?.restore());

  it('guides filaw_get_statute, filaw_get_provision, and filaw_list_amendments to as_enacted without leaking internal fields', async () => {
    http = stubFinlex([
      {
        match: `${base}/akn/fi/act/statute-consolidated/2026/412/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/akn\/fi\/act\/statute\/list\?/,
        respond: (request) => {
          const url = new URL(request.url);
          if (
            url.searchParams.get('documentNumber') === '412' &&
            url.searchParams.get('startYear') === '2026' &&
            url.searchParams.get('langAndVersion') === 'fin@'
          ) {
            return Response.json([{ akn_uri: `${base}/akn/fi/act/statute/2026/412/fin@` }]);
          }
          return Response.json([]);
        },
      },
    ]);

    const stat = await runToolContract(filawGetStatute, { statute: '412/2026' });
    expectTextParity(stat);
    expect(http.calls).toHaveLength(2);
    expect(stat.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      collection: 'consolidated',
      guidance: expect.stringContaining('collection: "as_enacted"'),
    });
    expect(stat.structuredContent).not.toHaveProperty('available_in');
    expect(stat.structuredContent).not.toHaveProperty('number');

    const statWithAsof = await runToolContract(filawGetStatute, {
      statute: '412/2026',
      asof: '2025-06-15',
    });
    expectTextParity(statWithAsof);
    expect(statWithAsof.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      collection: 'consolidated',
      guidance:
        'Finlex has 412/2026 in the Statute Book (as_enacted), not in consolidated acts. Retry with collection: "as_enacted" and omit asof and version.',
    });

    const prov = await runToolContract(filawGetProvision, {
      statute: '412/2026',
      provisions: ['1 §'],
    });
    expectTextParity(prov);
    expect(prov.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      collection: 'consolidated',
      guidance: expect.stringContaining('collection: "as_enacted"'),
    });
    expect(prov.structuredContent).not.toHaveProperty('available_in');
    expect(prov.structuredContent).not.toHaveProperty('number');

    const amends = await runToolContract(filawListAmendments, { statute: '412/2026' });
    expectTextParity(amends);
    const amendsParsed = filawListAmendments.output.parse(amends.structuredContent);
    expect(amendsParsed.status).toBe('not_found');
    expect(amendsParsed.guidance).toContain('412/2026');
    expect(amendsParsed.guidance).toMatch(/no consolidated text/i);
    expect(amendsParsed.guidance).toContain('filaw_get_statute');
    expect(amendsParsed.guidance).toContain('as_enacted');
    expect(amendsParsed.guidance).not.toMatch(/amending act/i);
    expect(amends.structuredContent).not.toHaveProperty('available_in');
    expect(amends.structuredContent).not.toHaveProperty('number');
  });

  it('guides as_enacted misses for consolidated-only acts to collection: "consolidated"', async () => {
    http = stubFinlex([
      {
        match: `${base}/akn/fi/act/statute/1920/1/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/akn\/fi\/act\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}/akn/fi/act/statute-consolidated/1920/1/fin@20200001` },
        ]),
      },
    ]);

    const stat = await runToolContract(filawGetStatute, {
      statute: '1/1920',
      collection: 'as_enacted',
    });
    expectTextParity(stat);
    expect(stat.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      collection: 'as_enacted',
      guidance: expect.stringContaining('collection: "consolidated"'),
    });
    expect(stat.structuredContent).not.toHaveProperty('available_in');
    expect(stat.structuredContent).not.toHaveProperty('number');

    const prov = await runToolContract(filawGetProvision, {
      statute: '1/1920',
      collection: 'as_enacted',
      provisions: ['1 §'],
    });
    expectTextParity(prov);
    expect(prov.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      guidance: expect.stringContaining('collection: "consolidated"'),
    });
  });

  it('keeps default guidance for dual-collection misses and wrong-language-only matches, and handles suffixed numbers', async () => {
    http = stubFinlex([
      {
        match: `${base}/akn/fi/act/statute-consolidated/2026/999/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/1889/39-001/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/akn\/fi\/act\/statute\/list\?/,
        // Only swe@ exists in the other collection; fin request must not misdirect.
        respond: Response.json([{ akn_uri: `${base}/akn/fi/act/statute/2026/999/swe@` }]),
      },
      {
        match: /\/akn\/fi\/act\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}/akn/fi/act/statute-consolidated/1889/39-001/fin@20250001` },
        ]),
      },
    ]);

    const stat = await runToolContract(filawGetStatute, { statute: '999/2026', language: 'fin' });
    expectTextParity(stat);
    expect(stat.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      guidance: 'Use filaw_search_statutes with title words or try language swe.',
    });
    expect(stat.structuredContent).not.toHaveProperty('available_in');

    const suffixedMiss = await runToolContract(filawGetStatute, {
      statute: '39-001/1889',
      collection: 'as_enacted',
      language: 'fin',
    });
    expectTextParity(suffixedMiss);
    expect(suffixedMiss.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      guidance: expect.stringContaining('collection: "consolidated"'),
    });
    expect(suffixedMiss.structuredContent).not.toHaveProperty('available_in');
    expect(suffixedMiss.structuredContent).not.toHaveProperty('number');
  });

  it('degrades cleanly to plain not_found in one attempt when secondary probe fails with 503', async () => {
    http = stubFinlex([
      {
        match: `${base}/akn/fi/act/statute-consolidated/2026/9988/fin@latest`,
        respond: () => new Response(null, { status: 404 }),
      },
      {
        match: /\/akn\/fi\/act\/statute\/list\?/,
        respond: () => new Response('Unavailable', { status: 503 }),
      },
    ]);

    const stat = await runToolContract(filawGetStatute, { statute: '9988/2026' });
    expectTextParity(stat);
    expect(stat.structuredContent).toMatchObject({
      status: 'not_found',
      found: false,
      guidance: 'Use filaw_search_statutes with title words or try language swe.',
    });
    expect(http.calls).toHaveLength(2);
  });
});

describe('Finlex page_url on statute reads and amendments (#78)', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http?.restore());

  it('emits page_url on filaw_get_statute, filaw_get_provision, and filaw_list_amendments (statute + rows) in fin and swe with zero extra requests', async () => {
    const body = `<preface><p><docTitle>Testilaki</docTitle></p></preface>
      <body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>`;
    const meta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2001-06-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2026/412">412/2026</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2026-07-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const finCons = '/akn/fi/act/statute-consolidated/2001/55/fin@20260412';
    const sweCons = '/akn/fi/act/statute-consolidated/2001/55/swe@20260412';
    const finEnacted = '/akn/fi/act/statute/2026/412/fin@';
    const sweEnacted = '/akn/fi/act/statute/2026/412/swe@';
    const suffixed = '/akn/fi/act/statute-consolidated/1889/39-001/fin@20250001';
    http = stubFinlex([
      {
        match: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        respond: new Response(expression(finCons, body, { meta })),
      },
      { match: base + finCons, respond: new Response(expression(finCons, body, { meta })) },
      {
        match: `${base}/akn/fi/act/statute-consolidated/2001/55/swe@latest`,
        respond: new Response(expression(sweCons, body, { meta })),
      },
      { match: base + sweCons, respond: new Response(expression(sweCons, body, { meta })) },
      { match: base + finEnacted, respond: new Response(expression(finEnacted, body, { meta })) },
      { match: base + sweEnacted, respond: new Response(expression(sweEnacted, body, { meta })) },
      {
        match: `${base}/akn/fi/act/statute-consolidated/1889/39-001/fin@latest`,
        respond: new Response(expression(suffixed, body, { meta })),
      },
      { match: base + suffixed, respond: new Response(expression(suffixed, body, { meta })) },
      { match: /\/1889\/39-001\/swe@/, respond: new Response(null, { status: 404 }) },
      {
        match: /\/akn\/fi\/act\/statute\/(?:2001\/55|1889\/39-001)\//,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: (req) => {
          const url = new URL(req.url);
          if (url.searchParams.get('startYear') === '1889') {
            return Response.json([{ akn_uri: base + suffixed }]);
          }
          return Response.json([{ akn_uri: base + finCons }, { akn_uri: base + sweCons }]);
        },
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    const statFin = await runToolContract(filawGetStatute, {
      statute: '55/2001',
      version: '20260412',
    });
    expectTextParity(statFin);
    expect(filawGetStatute.output.parse(statFin.structuredContent).page_url).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/2001/55',
    );

    const provSwe = await runToolContract(filawGetProvision, {
      statute: '55/2001',
      language: 'swe',
      version: '20260412',
      provisions: ['1:1'],
    });
    expectTextParity(provSwe);
    expect(filawGetProvision.output.parse(provSwe.structuredContent).page_url).toBe(
      'https://www.finlex.fi/sv/lagstiftning/2001/55',
    );

    const enactedFin = await runToolContract(filawGetStatute, {
      statute: '412/2026',
      collection: 'as_enacted',
    });
    expectTextParity(enactedFin);
    expect(filawGetStatute.output.parse(enactedFin.structuredContent).page_url).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/saadoskokoelma/2026/412',
    );

    const enactedSwe = await runToolContract(filawGetProvision, {
      statute: '412/2026',
      collection: 'as_enacted',
      language: 'swe',
      provisions: ['1:1'],
    });
    expectTextParity(enactedSwe);
    expect(filawGetProvision.output.parse(enactedSwe.structuredContent).page_url).toBe(
      'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2026/412',
    );

    const suffixedRun = await runToolContract(filawGetStatute, {
      statute: '39-001/1889',
      version: '20250001',
    });
    expectTextParity(suffixedRun);
    expect(filawGetStatute.output.parse(suffixedRun.structuredContent).page_url).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/1889/39-001',
    );

    const amendsFin = await runToolContract(filawListAmendments, {
      statute: '55/2001',
      language: 'fin',
    });
    expectTextParity(amendsFin);
    const parsedFin = filawListAmendments.output.parse(amendsFin.structuredContent);
    expect(parsedFin.page_url).toBe('https://www.finlex.fi/fi/lainsaadanto/2001/55');
    expect(parsedFin.rows?.[0]?.page_url).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/saadoskokoelma/2026/412',
    );

    const amendsSwe = await runToolContract(filawListAmendments, {
      statute: '55/2001',
      language: 'swe',
    });
    expectTextParity(amendsSwe);
    const parsedSwe = filawListAmendments.output.parse(amendsSwe.structuredContent);
    expect(parsedSwe.page_url).toBe('https://www.finlex.fi/sv/lagstiftning/2001/55');
    expect(parsedSwe.rows?.[0]?.page_url).toBe(
      'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2026/412',
    );

    // Description on filaw_get_statute and filaw_get_provision explains latest consolidation vs asof/version.
    expect(filawGetStatute.output.shape.page_url.description).toMatch(/latest consolidation/i);
    expect(filawGetProvision.output.shape.page_url.description).toMatch(/latest consolidation/i);
  });
});

describe('chapters-only outline and structural part selectors (#79)', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http?.restore());

  const multipartWork = '/akn/fi/act/statute-consolidated/1992/1535';
  const multipartLatest = `${multipartWork}/fin@20261422`;
  const multipartOlder = `${multipartWork}/fin@20250001`;
  const multipartBody = `<preface><p><docTitle>Tuloverolaki</docTitle></p></preface>
    <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <hcontainer name="statuteProvisionsWrapper">
        <part eId="part_1"><num>I OSA</num><heading eId="part_1__heading">YLEISET SÄÄNNÖKSET</heading>
          <chapter eId="part_1__chp_1"><num>1 luku</num><heading>Lain soveltamisala</heading>
            <section eId="part_1__chp_1__sec_1"><num>1 §</num><content><p>Soveltamisala.</p></content></section>
            <section eId="part_1__chp_1__sec_2"><num>2 §</num><content><p>Määritelmät.</p></content></section>
          </chapter>
          <chapter eId="part_1__chp_2"><num>2 luku</num><heading>Verovelvolliset</heading>
            <section eId="part_1__chp_2__sec_3"><num>3 §</num><content><p>Yhteisö.</p></content></section>
          </chapter>
        </part>
        <part eId="part_2"><num>II OSA</num><heading eId="part_2__heading">VEROVELVOLLISUUS</heading>
          <chapter eId="part_2__chp_1"><num>1 luku</num><heading>Verovelvollisuuden laajuus</heading>
            <section eId="part_2__chp_1__sec_9v20261422" finlex:originalVersion="@20261422"><num>9 §</num><content><p>Yleinen ja rajoitettu verovelvollisuus.</p></content></section>
            <hcontainer eId="note_9" name="noteAuthorial"><content><p>L:lla 1422/2026 muutettu 9 § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
            <section eId="part_2__chp_1__sec_9"><num>9 §</num><content><p>Aiempi 9 §.</p></content></section>
          </chapter>
          <chapter eId="part_2__chp_2v20200001" finlex:originalVersion="@20200001"><num>2 luku</num>
            <content><p>2 luku on kumottu.</p></content>
          </chapter>
        </part>
        <part eId="part_4"><num>IV OSA</num><heading eId="part_4__heading">TULON JA MENON JAKSOTTAMINEN</heading>
          <section eId="part_4__sec_110"><num>110 §</num><heading>Yleissäännös</heading><content><p>Tulon jaksottaminen.</p></content></section>
          <hcontainer eId="note_68" name="noteAuthorial"><content><p>Toimituksellinen huomautus osassa IV.</p></content></hcontainer>
          <section eId="part_4__sec_116c"><num>116 c §</num><content><p>Erityissäännös.</p></content></section>
        </part>
        <part eId="part_6"><num>VI OSA</num><heading eId="part_6__heading">VERO</heading>
          <chapter eId="part_6__chp_1"><num>1 luku</num><heading>Veron määrä</heading>
            <section eId="part_6__chp_1__sec_124"><num>124 §</num><content><p>Veron määrääminen.</p></content></section>
          </chapter>
        </part>
        <part eId="part_7"><num>VII OSA</num><heading eId="part_7__heading">VOIMAANTULO- JA SIIRTYMÄSÄÄNNÖKSET</heading>
          <section eId="part_7__sec_138"><num>138 §</num><content><p>Voimaantulo.</p></content></section>
          <section eId="part_7__sec_155"><num>155 §</num><content><p>Siirtymäsäännös.</p></content></section>
        </part>
      </hcontainer>
      <hcontainer name="attachments">
        <hcontainer eId="attachment_1" name="attachment"><heading>Liite 1</heading><content><p>Liitteen teksti.</p></content></hcontainer>
      </hcontainer>
    </body>`;
  const multipartMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:isInForce value="true"/>
    <finlex:inForce><finlex:dateEntryIntoForce date="1993-01-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2026/1422">1422/2026</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2020/1">1/2020</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2020-02-01"/></finlex:inForce>
      </finlex:statuteReference>
    </finlex:amendedBy>
    ${decreeReferences(5)}
  </proprietary>`;

  it('rejects outline: "chapters" pre-I/O when combined with part, include_evidence: true, or explicit asof', async () => {
    http = stubFinlex([]);
    for (const args of [
      { statute: '1535/1992', outline: 'chapters' as const, part: '1 luku' },
      { statute: '1535/1992', outline: 'chapters' as const, part: 'part_4' },
      { statute: '1535/1992', outline: 'chapters' as const, include_evidence: true },
      { statute: '1535/1992', outline: 'chapters' as const, asof: '2025-06-15' },
    ]) {
      const res = await runToolContract(filawGetStatute, args);
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'chapters_outline_incompatible' },
        },
      });
    }
    expect(http.calls).toHaveLength(0);
  });

  it('returns chapter and chapterless-part summaries in document order with logicalSiblings counts, zero predecessor fetches, and no decree title lookups', async () => {
    http = stubFinlex([
      {
        match: `${base}${multipartWork}/fin@latest`,
        respond: new Response(expression(multipartLatest, multipartBody, { meta: multipartMeta })),
      },
      {
        match: `${base}${multipartLatest}`,
        respond: new Response(expression(multipartLatest, multipartBody, { meta: multipartMeta })),
      },
      {
        match: `${base}${multipartWork}/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${multipartWork}/swe@20261422`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${multipartOlder}`,
        respond: () => {
          throw new Error('outline: "chapters" must not fetch predecessor versions');
        },
      },
      {
        match: new RegExp(`${decreeWork}/\\d+/fin@latest`),
        respond: () => {
          throw new Error('outline: "chapters" must not fetch decree titles');
        },
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}${multipartOlder}` },
          { akn_uri: `${base}${multipartLatest}` },
        ]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    const run = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      outline: 'chapters',
    });
    expectTextParity(run);
    const out = filawGetStatute.output.parse(run.structuredContent);
    expect(out.status).toBe('found');
    expect(out.asof).toBeUndefined();
    expect(out.first_served_version).toBeUndefined();
    expect(out.sections).toBeUndefined();
    expect(out.issued_under_this_act).toHaveLength(5);
    expect(out.issued_under_this_act?.every((d) => d.title === undefined)).toBe(true);
    expect(out.chapters).toEqual([
      {
        path: 'part_1__chp_1',
        number: '1',
        heading: 'Lain soveltamisala',
        section_count: 2,
        first_section: '1',
        last_section: '2',
      },
      {
        path: 'part_1__chp_2',
        number: '2',
        heading: 'Verovelvolliset',
        section_count: 1,
        first_section: '3',
        last_section: '3',
      },
      {
        path: 'part_2__chp_1',
        number: '1',
        heading: 'Verovelvollisuuden laajuus',
        section_count: 1,
        first_section: '9',
        last_section: '9',
      },
      {
        path: 'part_2__chp_2',
        number: '2',
        section_count: 0,
      },
      {
        path: 'part_4',
        heading: 'TULON JA MENON JAKSOTTAMINEN',
        section_count: 2,
        first_section: '110',
        last_section: '116c',
      },
      {
        path: 'part_6__chp_1',
        number: '1',
        heading: 'Veron määrä',
        section_count: 1,
        first_section: '124',
        last_section: '124',
      },
      {
        path: 'part_7',
        heading: 'VOIMAANTULO- JA SIIRTYMÄSÄÄNNÖKSET',
        section_count: 2,
        first_section: '138',
        last_section: '155',
      },
    ]);
    // Undated annex summary without state
    expect(out.annexes).toEqual([
      { selector: 'attachment_1', path: 'attachment_1', heading: 'Liite 1' },
    ]);
    expect(http.calls.some(({ request }) => request.url.includes('20250001'))).toBe(false);
    expect(http.calls.some(({ request }) => request.url.includes('/2024/'))).toBe(false);
    expect(
      http.calls.some(({ request }) => request.url.includes('/statute-consolidated/list')),
    ).toBe(false);

    // Works with explicit version and include_evidence: false too
    const versionRun = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      version: '20261422',
      outline: 'chapters',
      include_evidence: false,
    });
    expectTextParity(versionRun);
    expect(filawGetStatute.output.parse(versionRun.structuredContent).chapters).toHaveLength(7);
    expect(
      http.calls.some(({ request }) => request.url.includes('/statute-consolidated/list')),
    ).toBe(false);

    // Structural path part selectors disambiguate restarting chapter numbers and read chapterless parts
    const part2Chp1 = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      version: '20261422',
      part: 'part_2__chp_1',
    });
    expectTextParity(part2Chp1);
    const parsedChp = filawGetStatute.output.parse(part2Chp1.structuredContent);
    expect(parsedChp.status).toBe('found');
    expect(parsedChp.chapters).toHaveLength(1);
    expect(parsedChp.chapters?.[0]?.path).toBe('part_2__chp_1');
    expect(parsedChp.chapters?.[0]?.sections?.map((s) => s.address?.section)).toEqual(['9']);

    const part4Read = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      version: '20261422',
      part: 'part_4',
    });
    expectTextParity(part4Read);
    const parsedPart4 = filawGetStatute.output.parse(part4Read.structuredContent);
    expect(parsedPart4.status).toBe('found');
    expect(parsedPart4.chapters).toHaveLength(1);
    expect(parsedPart4.chapters?.[0]?.path).toBe('part_4');
    expect(parsedPart4.chapters?.[0]?.heading).toBe('TULON JA MENON JAKSOTTAMINEN');
    expect(parsedPart4.chapters?.[0]?.sections?.map((s) => s.address?.section)).toEqual([
      '110',
      '116c',
    ]);
    expect(parsedPart4.chapters?.[0]?.sections?.[0]?.editorial_notes).toEqual([
      'Toimituksellinen huomautus osassa IV.',
    ]);
    expect(parsedPart4.chapters?.[0]?.wording).toBeUndefined();

    const missingPath = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      version: '20261422',
      part: 'part_99',
    });
    expectTextParity(missingPath);
    expect(filawGetStatute.output.parse(missingPath.structuredContent).status).toBe(
      'part_not_found',
    );

    const badSectionPath = await runToolContract(filawGetStatute, {
      statute: '1535/1992',
      part: 'part_1__chp_1__sec_1',
    });
    expect(badSectionPath.isError).toBe(true);
    expect(badSectionPath.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_statute_part' },
      },
    });
  });

  it('handles unchaptered acts in outline: "chapters" (consolidated and as_enacted with enacting_clause) and part: "body" / "chp_7"', async () => {
    const enactedUri = '/akn/fi/act/statute/2006/1022/fin@';
    const enactedBody = `<preface><p><docTitle>Asetus vesiympäristölle vaarallisista aineista</docTitle></p></preface>
      <preamble><formula name="enactingClause"><p>Valtioneuvoston päätöksen mukaisesti säädetään:</p></formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><heading>Tarkoitus</heading><content><p>Ensimmäinen.</p></content></section>
          <section eId="sec_13"><num>13 §</num><heading>Voimaantulo</heading><content><p>Kolmastoista.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p>Liite 1 sisältö.</p></content></hcontainer>
          <hcontainer name="attachment"><content><p>Liite 2 sisältö.</p></content></hcontainer>
        </hcontainer>
      </body>`;
    http = stubFinlex([
      { match: `${base}${enactedUri}`, respond: new Response(expression(enactedUri, enactedBody)) },
      {
        match: `${base}/akn/fi/act/statute/2006/1022/swe@`,
        respond: new Response(null, { status: 404 }),
      },
      { match: `${base}${work}/fin@latest`, respond: snapshot(latest, true) },
      { match: `${base}${latest}`, respond: snapshot(latest, true) },
      { match: `${base}${work}/swe@latest`, respond: new Response(null, { status: 404 }) },
      { match: `${base}${work}/swe@20240010`, respond: new Response(null, { status: 404 }) },
      { match: `${base}${original}`, respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: `${base}${latest}` }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    const chaptersRun = await runToolContract(filawGetStatute, {
      statute: '1022/2006',
      collection: 'as_enacted',
      outline: 'chapters',
    });
    expectTextParity(chaptersRun);
    const parsed = filawGetStatute.output.parse(chaptersRun.structuredContent);
    expect(parsed.status).toBe('found');
    expect(parsed.enacting_clause).toBe('Valtioneuvoston päätöksen mukaisesti säädetään:');
    expect(parsed.chapters).toEqual([
      { path: 'body', section_count: 2, first_section: '1', last_section: '13' },
    ]);
    expect(parsed.sections).toBeUndefined();
    expect(parsed.annexes).toEqual([
      { selector: 'attachment_1', heading: 'Liite 1' },
      { selector: 'attachment_2', heading: 'Liite 2' },
    ]);

    const bodyRead = await runToolContract(filawGetStatute, {
      statute: '1022/2006',
      collection: 'as_enacted',
      part: 'body',
    });
    expectTextParity(bodyRead);
    const parsedBody = filawGetStatute.output.parse(bodyRead.structuredContent);
    expect(parsedBody.chapters?.[0]?.path).toBe('body');
    expect(parsedBody.chapters?.[0]?.sections?.map((s) => s.address?.section)).toEqual(['1', '13']);

    // chp_7 path selector on chaptered act
    const chp7 = await runToolContract(filawGetStatute, {
      statute,
      version: '20240010',
      part: 'chp_7',
    });
    expectTextParity(chp7);
    expect(filawGetStatute.output.parse(chp7.structuredContent).chapters?.[0]?.path).toBe('chp_7');

    // Tool description directs callers to outline: "chapters"
    expect(filawGetStatute.description).toMatch(/outline.*chapters|chapters.*outline/i);
    // Output part description reflects chapters, structural paths, annexes, and entry_into_force
    expect(filawGetStatute.output.shape.part.description).toBe(
      'Requested chapter, structural path, annex, or entry_into_force, when supplied.',
    );
  });

  it('preserves document order and avoids duplicating child chapters on mixed <part>, and retains part-level chapter-sibling noteAuthorial (#79x#80x#69)', async () => {
    const mixedWork = '/akn/fi/act/statute-consolidated/2004/1224';
    const mixedLatest = `${mixedWork}/fin@20250528`;
    const mixedMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2005-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2025/528">528/2025</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2025-09-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const mixedBody = `<preface><p><docTitle>Sairausvakuutuslaki</docTitle></p></preface>
      <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <hcontainer name="statuteProvisionsWrapper">
          <part eId="part_1"><num>I OSA</num><heading eId="part_1__heading">Sekalainen osa</heading>
            <section eId="part_1__sec_1"><num>1 §</num><content><p>Suora pykälä.</p></content></section>
            <chapter eId="part_1__chp_1"><num>1 luku</num><heading>Luku</heading>
              <section eId="part_1__chp_1__sec_2"><num>2 §</num><content><p>Luvun pykälä.</p></content></section>
            </chapter>
          </part>
          <part eId="part_2"><num>II OSA</num><heading eId="part_2__heading">SAIRAANHOITOKORVAUKSET</heading>
            <chapter eId="part_2__chp_3a" finlex:originalVersion="@20250528"><num>3 a luku</num><heading>Väliaikainen luku</heading>
              <section eId="part_2__chp_3a__sec_1" finlex:originalVersion="@20250528"><num>1 §</num><content><p>Korvaus.</p></content></section>
            </chapter>
            <hcontainer eId="note_8" name="noteAuthorial"><content><p>L:lla <ref href="/akn/fi/act/statute/2025/528">528/2025</ref> lisätty 3 a luku on väliaikaisesti voimassa 1.9.2025–31.12.2027.</p></content></hcontainer>
            <chapter eId="part_2__chp_4"><num>4 luku</num><heading>Matkakustannukset</heading>
              <section eId="part_2__chp_4__sec_1"><num>1 §</num><content><p>Matkakorvaus.</p></content></section>
            </chapter>
          </part>
        </hcontainer>
      </body>`;

    http = stubFinlex([
      {
        match: `${base}${mixedWork}/fin@latest`,
        respond: () => new Response(expression(mixedLatest, mixedBody, { meta: mixedMeta })),
      },
      {
        match: `${base}${mixedLatest}`,
        respond: () => new Response(expression(mixedLatest, mixedBody, { meta: mixedMeta })),
      },
      {
        match: `${base}${mixedWork}/swe@latest`,
        respond: () => new Response(null, { status: 404 }),
      },
      {
        match: `${base}${mixedWork}/swe@20250528`,
        respond: () => new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: () => Response.json([{ akn_uri: `${base}${mixedLatest}` }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: () => Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/2004\/1224\//,
        respond: () => new Response(null, { status: 404 }),
      },
    ]);

    // Mixed <part>: direct section precedes child chapter -> document order preserved, no duplicated chapter wording.
    for (const selector of [{ version: '20250528' }, { asof: '2025-10-01' }]) {
      const mixedRun = await runToolContract(filawGetStatute, {
        statute: '1224/2004',
        part: 'part_1',
        ...selector,
      });
      expectTextParity(mixedRun);
      const parsedMixed = filawGetStatute.output.parse(mixedRun.structuredContent);
      expect(parsedMixed.chapters?.map((c) => c.path)).toEqual(['part_1', 'part_1__chp_1']);
      expect(parsedMixed.chapters?.[0]?.sections?.map((s) => s.address?.section)).toEqual(['1']);
      expect(parsedMixed.chapters?.[0]?.wording).toBeUndefined();
      expect(parsedMixed.chapters?.[1]?.sections?.map((s) => s.address?.section)).toEqual(['2']);
      expect(parsedMixed.chapters?.[1]?.wording).toBeUndefined();

      // Part-level chapter-sibling noteAuthorial (1224/2004 part_2 note_8) preserved in document order.
      const part2Run = await runToolContract(filawGetStatute, {
        statute: '1224/2004',
        part: 'part_2',
        ...selector,
      });
      expectTextParity(part2Run);
      const parsedPart2 = filawGetStatute.output.parse(part2Run.structuredContent);
      expect(parsedPart2.chapters?.map((c) => c.path)).toEqual([
        'part_2__chp_3a',
        'part_2',
        'part_2__chp_4',
      ]);
      const part2Row = parsedPart2.chapters?.[1];
      expect(part2Row?.wording).toContain('lisätty 3 a luku on väliaikaisesti voimassa');
      expect(part2Row?.wording).not.toContain('Väliaikainen luku');
      expect(part2Row?.wording).not.toContain('Matkakustannukset');
      expect(part2Row?.sections).toEqual([]);
    }
  });
});

describe('annexes in filaw_get_statute and filaw_get_provision guidance (#65)', () => {
  let http: ReturnType<typeof stubFinlex>;
  beforeEach(() => vi.setSystemTime(Date.now() + 600_001));
  afterEach(() => http?.restore());

  it('lists annexes in outlines, separates correction notes from prior-wording siblings, resolves single-label/mixed/inline-prior/PDF annexes, and guides filaw_get_provision', async () => {
    const envWork = '/akn/fi/act/statute-consolidated/2014/527';
    const envLatest = `${envWork}/fin@20260617`;
    const envPrev = `${envWork}/fin@20250144`;
    const envMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2014-09-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2020/905">905/2020</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2021-01-01"/></finlex:inForce>
        </finlex:statuteReference>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2017/437">437/2017</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2017-09-01"/></finlex:inForce>
        </finlex:statuteReference>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2017/1064">1064/2017</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2018-01-01"/></finlex:inForce>
        </finlex:statuteReference>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2025/144">144/2025</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2025-05-01"/><finlex:noteEditorial/></finlex:inForce>
        </finlex:statuteReference>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2026/617">617/2026</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2026-07-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const envBodyLatest = `<preface><p><docTitle>Ympäristönsuojelulaki</docTitle></p></preface>
      <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Tarkoitus.</p></content></section></chapter>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <heading finlex:originalVersion="@20200905">Liite 1 <ref href="#entryIntoForce_20200905">(27.11.2020/905)</ref></heading>
            <content><p>Taulukko 1 <ref href="#entryIntoForce_20250144">(4.4.2025/144)</ref> ja <ref href="#entryIntoForce_20260617">(26.6.2026/617)</ref>.</p></content>
          </hcontainer>
          <hcontainer eId="note_12" name="noteAuthorial">
            <content><p>Taulukkoon 1 on lisätty kohta 3 oikaisuna.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_2" name="attachment">
            <heading finlex:originalVersion="@20170437">Liite 2 <ref href="#entryIntoForce_20170437">(28.6.2017/437)</ref></heading>
            <content><p>Ilmoituksenvarainen toiminta <ref href="#entryIntoForce_20171064">(28.12.2017/1064)</ref>.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_3" name="attachment">
            <heading finlex:originalVersion="@20260617">Liite 3 <ref href="#entryIntoForce_20260617">(26.6.2026/617)</ref></heading>
            <content><p>Uusi liite 3 teksti.</p></content>
          </hcontainer>
        </hcontainer>
      </body>`;
    const envBodyPrev = `<preface><p><docTitle>Ympäristönsuojelulaki</docTitle></p></preface>
      <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Tarkoitus.</p></content></section></chapter>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_3" name="attachment">
            <heading finlex:originalVersion="@20200905">Liite 3 <ref href="#entryIntoForce_20200905">(27.11.2020/905)</ref></heading>
            <content><p>Aiempi liite 3 teksti.</p></content>
          </hcontainer>
        </hcontainer>
      </body>`;

    http = stubFinlex([
      {
        match: `${base}${envWork}/fin@latest`,
        respond: new Response(expression(envLatest, envBodyLatest, { meta: envMeta })),
      },
      {
        match: `${base}${envLatest}`,
        respond: new Response(expression(envLatest, envBodyLatest, { meta: envMeta })),
      },
      {
        match: `${base}${envPrev}`,
        respond: new Response(expression(envPrev, envBodyPrev, { meta: envMeta })),
      },
      { match: `${base}${envWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
      {
        match: /\/akn\/fi\/act\/statute\/2014\/527\//,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}${envPrev}` },
          { akn_uri: `${base}${envLatest}` },
        ]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    // 1. Default outline lists all 3 annexes (correction note_12 does NOT merge attachment_2)
    const outlineRun = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-08-01',
    });
    expectTextParity(outlineRun);
    const outlineOut = filawGetStatute.output.parse(outlineRun.structuredContent);
    expect(outlineOut.annexes?.map((a) => ({ selector: a.selector, state: a.state }))).toEqual([
      { selector: 'attachment_1', state: 'unresolved' },
      { selector: 'attachment_2', state: 'unresolved' },
      { selector: 'attachment_3', state: 'effective' },
    ]);

    // 2. Mixed-date annex fails closed as unresolved with snapshot_wording ONLY, plus correction editorial_notes
    const liite1 = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-08-01',
      part: 'liite 1',
    });
    expectTextParity(liite1);
    const l1 = filawGetStatute.output.parse(liite1.structuredContent).annexes?.[0];
    expect(l1?.state).toBe('unresolved');
    expect(l1?.in_force_wording).toBeUndefined();
    expect(l1?.wording).toBeUndefined();
    expect(l1?.snapshot_wording).toContain('Taulukko 1');
    expect(l1?.editorial_notes).toEqual(['Taulukkoon 1 on lisätty kohta 3 oikaisuna.']);
    expect(l1?.unresolved?.length).toBeGreaterThan(0);

    // 3. Single-label annex effective after commencement, future + predecessor established before commencement
    const liite3Eff = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-08-01',
      part: 'attachment_3',
    });
    expectTextParity(liite3Eff);
    const l3Eff = filawGetStatute.output.parse(liite3Eff.structuredContent).annexes?.[0];
    expect(l3Eff?.state).toBe('effective');
    expect(l3Eff?.in_force_wording).toContain('Uusi liite 3 teksti.');

    const liite3Future = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-06-01',
      part: 'bilaga 3',
    });
    expectTextParity(liite3Future);
    const l3Fut = filawGetStatute.output.parse(liite3Future.structuredContent).annexes?.[0];
    expect(l3Fut?.state).toBe('future');
    expect(l3Fut?.in_force_wording).toContain('Aiempi liite 3 teksti.');
    expect(l3Fut?.snapshot_wording).toContain('Uusi liite 3 teksti.');

    // 4. Bare "liite" on multi-annex statute returns part_not_found with disambiguation guidance; out-of-range returns part_not_found
    const bareMulti = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-08-01',
      part: 'liite',
    });
    expectTextParity(bareMulti);
    expect(filawGetStatute.output.parse(bareMulti.structuredContent)).toMatchObject({
      status: 'part_not_found',
      guidance: expect.stringMatching(/attachment_1|liite 1/i),
    });

    const outOfRange = await runToolContract(filawGetStatute, {
      statute: '527/2014',
      asof: '2026-08-01',
      part: 'liite 9',
    });
    expectTextParity(outOfRange);
    expect(filawGetStatute.output.parse(outOfRange.structuredContent).status).toBe(
      'part_not_found',
    );

    // 5. filaw_get_provision rejects annex selectors with invalid_provision_address + filaw_get_statute part guidance
    const provRun = await runToolContract(filawGetProvision, {
      statute: '527/2014',
      asof: '2026-08-01',
      provisions: ['liite 1', 'bilaga 1', 'liite', 'bilaga', 'attachment_1'],
    });
    expectTextParity(provRun);
    const provOut = filawGetProvision.output.parse(provRun.structuredContent);
    for (const row of provOut.provisions ?? []) {
      expect(row.status).toBe('not_found');
      expect(row.reason).toBe('invalid_provision_address');
      expect(row.guidance).toMatch(/filaw_get_statute/i);
      expect(row.guidance).toMatch(/part/i);
    }
  });

  it('handles sole bare liite/bilaga, inline prior wording (fin & swe), prior-wording noteAuthorial sibling, repeal placeholders, and PDF-only annexes', async () => {
    const taxWork = '/akn/fi/act/statute-consolidated/2003/1281';
    const taxFin = `${taxWork}/fin@20261082`;
    const taxSwe = `${taxWork}/swe@20261082`;
    const taxMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2004-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2024/814">814/2024</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const taxFinBody = `<preface><p><docTitle>Ajoneuvoverolaki</docTitle></p></preface>
      <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <section eId="sec_1"><num>1 §</num><content><p>Vero.</p></content></section>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <heading finlex:originalVersion="@20240814">Liite <ref href="#entryIntoForce_20240814">(19.12.2024/814)</ref></heading>
            <content>
              <p>Verotaulukko 1 uusi.</p>
              <p>L:lla 814/2024 muutettu verotaulukko 1 tuli voimaan 1.1.2025. Aiempi sanamuoto kuuluu:</p>
              <p>Verotaulukko 1 vanha.</p>
            </content>
          </hcontainer>
        </hcontainer>
      </body>`;
    const taxSweBody = `<preface><p><docTitle>Fordonsskattelag</docTitle></p></preface>
      <body>
        <section eId="sec_1"><num>1 §</num><content><p>Skatt.</p></content></section>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <heading>Bilaga</heading>
            <content>
              <p>Skattetabell 1 ny <ref href="#entryIntoForce_20240814">(19.12.2024/814)</ref>.</p>
              <p>Skattetabell 1 har ändrats genom L 814/2024, som trädde i kraft 1.1.2025. Den tidigare formen lyder:</p>
              <p>Skattetabell 1 gammal.</p>
            </content>
          </hcontainer>
        </hcontainer>
      </body>`;

    const wasteWork = '/akn/fi/act/statute-consolidated/2012/179';
    const wasteFin = `${wasteWork}/fin@20191096`;
    const wasteSwe = `${wasteWork}/swe@20191096`;
    const wasteMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2012-05-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2015/86">86/2015</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2015-06-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const wasteFinBody = `<preface><p><docTitle>Jäteasetus</docTitle></p></preface>
      <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <section eId="sec_1"><num>1 §</num><content><p>Soveltamisala.</p></content></section>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment"><heading>Liite 1</heading><content><p>R 1.</p></content></hcontainer>
          <hcontainer eId="attachment_2" name="attachment"><heading>Liite 2</heading><content><p>D 1.</p></content></hcontainer>
          <hcontainer eId="attachment_3" name="attachment">
            <content><p>Liite 3 on kumottu A:lla. <ref href="#entryIntoForce_20150086">(5.2.2015/86)</ref></p></content>
          </hcontainer>
          <hcontainer eId="attachment_4" name="attachment">
            <heading finlex:originalVersion="@20150086">Liite 4 <ref href="#entryIntoForce_20150086">(5.2.2015/86)</ref></heading>
            <content><p>Uusi jäteluettelo.</p></content>
          </hcontainer>
          <hcontainer eId="note_2" name="noteAuthorial">
            <content><p>A:lla 86/2015 muutettu liite 4 tuli voimaan 1.6.2015. Aiempi sanamuoto kuuluu:</p></content>
          </hcontainer>
          <hcontainer eId="attachment_5" name="attachment">
            <content><p><a href="media/6094.pdf">Liitteet 4 ja 5: Valtioneuvoston asetus jätteistä</a></p></content>
          </hcontainer>
        </hcontainer>
      </body>`;
    const wasteSweBody = `<preface><p><docTitle>Avfallsförordning</docTitle></p></preface>
      <body>
        <section eId="sec_1"><num>1 §</num><content><p>Tillämpning.</p></content></section>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment"><heading>Bilaga 1</heading><content><p>R 1.</p></content></hcontainer>
          <hcontainer eId="attachment_2" name="attachment"><heading>Bilaga 2</heading><content><p>D 1.</p></content></hcontainer>
          <hcontainer eId="attachment_3" name="attachment">
            <content><p>Bilaga 3 har upphävts genom F. <ref href="#entryIntoForce_20150086">(5.2.2015/86)</ref></p></content>
          </hcontainer>
        </hcontainer>
      </body>`;

    const pdfWork = '/akn/fi/act/statute-consolidated/2018/1044';
    const pdfCons = `${pdfWork}/fin@20230614`;
    const pdfMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2018-12-15"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2023/614">614/2023</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2023-04-03"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const pdfBody = `<preface><p><docTitle>STM:n asetus ionisoivasta säteilystä</docTitle></p></preface>
      <body>
        <section eId="sec_1"><num>1 §</num><content><p>Säteily.</p></content></section>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <content><p><a href="media/8068.pdf">Liitteet 1-5: STMa ionisoivasta säteilystä</a><ref href="#entryIntoForce_20230614">(15.3.2023/614)</ref></p></content>
          </hcontainer>
        </hcontainer>
      </body>`;

    http = stubFinlex([
      {
        match: `${base}${taxWork}/fin@latest`,
        respond: new Response(expression(taxFin, taxFinBody, { meta: taxMeta })),
      },
      {
        match: `${base}${taxWork}/swe@latest`,
        respond: new Response(expression(taxSwe, taxSweBody, { meta: taxMeta })),
      },
      {
        match: `${base}${wasteWork}/fin@latest`,
        respond: new Response(expression(wasteFin, wasteFinBody, { meta: wasteMeta })),
      },
      {
        match: `${base}${wasteFin}`,
        respond: new Response(expression(wasteFin, wasteFinBody, { meta: wasteMeta })),
      },
      {
        match: `${base}${wasteWork}/swe@latest`,
        respond: new Response(expression(wasteSwe, wasteSweBody, { meta: wasteMeta })),
      },
      {
        match: `${base}${wasteSwe}`,
        respond: new Response(expression(wasteSwe, wasteSweBody, { meta: wasteMeta })),
      },
      {
        match: `${base}${pdfWork}/fin@latest`,
        respond: new Response(expression(pdfCons, pdfBody, { meta: pdfMeta })),
      },
      { match: `${base}${pdfWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
      {
        match: /\/akn\/fi\/act\/statute\/(?:2003\/1281|2012\/179|2018\/1044)\//,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: (req) => {
          const url = new URL(req.url);
          const y = url.searchParams.get('startYear');
          if (y === '2003')
            return Response.json([
              { akn_uri: `${base}${taxFin}` },
              { akn_uri: `${base}${taxSwe}` },
            ]);
          if (y === '2012')
            return Response.json([
              { akn_uri: `${base}${wasteFin}` },
              { akn_uri: `${base}${wasteSwe}` },
            ]);
          return Response.json([{ akn_uri: `${base}${pdfCons}` }]);
        },
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/1992\/1535\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    // Bare "liite" / "bilaga" on sole annex with inline prior wording fails closed as unresolved (snapshot_wording only)
    for (const [language, part] of [
      ['fin', 'liite'],
      ['swe', 'bilaga'],
    ] as const) {
      const run = await runToolContract(filawGetStatute, {
        statute: '1281/2003',
        language,
        asof: '2026-06-15',
        part,
      });
      expectTextParity(run);
      const item = filawGetStatute.output.parse(run.structuredContent).annexes?.[0];
      expect(item?.selector).toBe('attachment_1');
      expect(item?.state).toBe('unresolved');
      expect(item?.in_force_wording).toBeUndefined();
      expect(item?.wording).toBeUndefined();
      expect(item?.snapshot_wording).toBeTruthy();
      expect(item?.unresolved?.[0]?.reason).toBe('ambiguous_element_identity');
    }

    // Prior-wording noteAuthorial attaches attachment_5 to attachment_4 instead of listing a 5th annex
    const wasteOutline = await runToolContract(filawGetStatute, {
      statute: '179/2012',
      version: '20191096',
    });
    expectTextParity(wasteOutline);
    const wasteOut = filawGetStatute.output.parse(wasteOutline.structuredContent);
    expect(wasteOut.annexes?.map((a) => ({ selector: a.selector, state: a.state }))).toEqual([
      { selector: 'attachment_1', state: 'snapshot' },
      { selector: 'attachment_2', state: 'snapshot' },
      { selector: 'attachment_3', state: 'repealed' },
      { selector: 'attachment_4', state: 'snapshot' },
    ]);

    const wasteAnnex4 = await runToolContract(filawGetStatute, {
      statute: '179/2012',
      version: '20191096',
      part: 'liite 4',
    });
    expectTextParity(wasteAnnex4);
    const a4 = filawGetStatute.output.parse(wasteAnnex4.structuredContent).annexes?.[0];
    expect(a4?.wording).toContain('Uusi jäteluettelo.');
    expect(a4?.wording).not.toContain('media/6094.pdf');
    expect(a4?.prior_wording).toHaveLength(1);
    expect(a4?.prior_wording?.[0]?.path).toBe('attachment_5');
    expect(a4?.prior_wording?.[0]?.wording).toContain(`${base}${wasteFin}/media/6094.pdf`);

    // Repeal placeholder on exact snapshot AND established dated read (fin & swe)
    for (const [language, part, extra] of [
      ['fin', 'liite 3', { version: '20191096' }],
      ['swe', 'bilaga 3', { version: '20191096' }],
      ['fin', 'liite 3', { asof: '2018-01-01' }],
      ['swe', 'bilaga 3', { asof: '2018-01-01' }],
    ] as const) {
      const run = await runToolContract(filawGetStatute, {
        statute: '179/2012',
        language,
        part,
        ...extra,
      });
      expectTextParity(run);
      const a3 = filawGetStatute.output.parse(run.structuredContent).annexes?.[0];
      expect(a3?.state).toBe('repealed');
      expect(a3?.evidence?.[0]?.label).toBe('20150086');
    }

    // PDF-only annex dated via inline #entryIntoForce_20230614 resolves Finlex PDF URL cleanly
    const pdfRun = await runToolContract(filawGetStatute, {
      statute: '1044/2018',
      asof: '2026-06-15',
      part: 'liite',
    });
    expectTextParity(pdfRun);
    const pdfAnnex = filawGetStatute.output.parse(pdfRun.structuredContent).annexes?.[0];
    expect(pdfAnnex?.state).toBe('effective');
    expect(pdfAnnex?.in_force_wording).toContain(`${base}${pdfCons}/media/8068.pdf`);
    expect(pdfAnnex?.media_links).toEqual([
      {
        label: 'Liitteet 1-5: STMa ionisoivasta säteilystä',
        url: `${base}${pdfCons}/media/8068.pdf`,
      },
    ]);
  });

  it('keeps repealNoticeTarget linear on annex-shaped inputs', { timeout: 0 }, () => {
    expectLinearScan((n) => `Liite ${' '.repeat(n)}x`, repealNoticeTarget);
    expectLinearScan((n) => `${' '.repeat(n)}Bilaga 3 x`, repealNoticeTarget);
    expectLinearScan((n) => `Liite ${'1'.repeat(n)} x`, repealNoticeTarget);
  });

  it('matches liite N / bilaga N by printed annex number, extracts headings when <heading> is omitted, and handles misses and duplicates (#84)', async () => {
    const act905FinUri = '/akn/fi/act/statute/2020/905/fin@';
    const act905SweUri = '/akn/fi/act/statute/2020/905/swe@';
    const act617FinUri = '/akn/fi/act/statute/2026/617/fin@';
    const dupFinUri = '/akn/fi/act/statute/2025/9091/fin@';
    const unnumberedFinUri = '/akn/fi/act/statute/2025/9092/fin@';

    const act905FinBody = `<preface><p><docTitle>Laki ympäristönsuojelulain muuttamisesta</docTitle></p></preface>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><content><p>Muutos.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p><i>Liite 1</i></p><p><b>LUVANVARAISET TOIMINNAT</b></p></content></hcontainer>
          <hcontainer name="attachment"><content><p/><p><i>Liite 4</i></p><p><b>ILMOITUKSENVARAISET TOIMINNAT</b></p></content></hcontainer>
        </hcontainer>
      </body>`;
    const act905SweBody = `<preface><p><docTitle>Lag om ändring av miljöskyddslagen</docTitle></p></preface>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><content><p>Ändring.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p><i>Bilaga 1</i></p><p><b>TILLSTÅNDSPLIKTIGA VERKSAMHETER</b></p></content></hcontainer>
          <hcontainer name="attachment"><content><p><i>Bilaga 4</i></p><p><b>ANMÄLNINGSPLIKTIGA VERKSAMHETER</b></p></content></hcontainer>
        </hcontainer>
      </body>`;
    const act617FinBody = `<preface><p><docTitle>Laki ympäristönsuojelulain muuttamisesta</docTitle></p></preface>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><content><p>Muutos.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p><i>Liite 1</i></p><p>LUVANVARAISET TOIMINNAT</p></content></hcontainer>
          <hcontainer name="attachment"><content><p><i>Liite 3</i></p><p>ELÄINSUOJAN LUPARAJA</p></content></hcontainer>
          <hcontainer name="attachment"><content><p><i>Liite 4</i></p><p>ILMOITUKSENVARAISET TOIMINNAT</p></content></hcontainer>
        </hcontainer>
      </body>`;
    const dupFinBody = `<preface><p><docTitle>Kaksoisliitelaki</docTitle></p></preface>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><content><p>Sisältö.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p>Liite 1 — Ensimmäinen</p></content></hcontainer>
          <hcontainer name="attachment"><content><p>LIITE 1. Toinen</p></content></hcontainer>
        </hcontainer>
      </body>`;
    const unnumberedFinBody = `<preface><p><docTitle>Numeroimaton liitelaki</docTitle></p></preface>
      <body>
        <hcontainer name="statuteProvisionsWrapper">
          <section eId="sec_1"><num>1 §</num><content><p>Sisältö.</p></content></section>
        </hcontainer>
        <hcontainer name="attachments">
          <hcontainer name="attachment"><content><p>Liite 1-5: Taulukot</p></content></hcontainer>
          <hcontainer name="attachment"><content><p>Liite 1a: Lisätaulukko</p></content></hcontainer>
        </hcontainer>
      </body>`;

    http = stubFinlex([
      {
        match: `${base}${act905FinUri}`,
        respond: new Response(expression(act905FinUri, act905FinBody)),
      },
      {
        match: `${base}${act905SweUri}`,
        respond: new Response(expression(act905SweUri, act905SweBody)),
      },
      {
        match: `${base}${act617FinUri}`,
        respond: new Response(expression(act617FinUri, act617FinBody)),
      },
      {
        match: `${base}/akn/fi/act/statute/2026/617/swe@`,
        respond: new Response(null, { status: 404 }),
      },
      { match: `${base}${dupFinUri}`, respond: new Response(expression(dupFinUri, dupFinBody)) },
      {
        match: `${base}/akn/fi/act/statute/2025/9091/swe@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${unnumberedFinUri}`,
        respond: new Response(expression(unnumberedFinUri, unnumberedFinBody)),
      },
      {
        match: `${base}/akn/fi/act/statute/2025/9092/swe@`,
        respond: new Response(null, { status: 404 }),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    ]);

    // 1. 905/2020 fin: sections and chapters outlines carry printed headings
    for (const outlineMode of ['sections', 'chapters'] as const) {
      const run = await runToolContract(filawGetStatute, {
        statute: '905/2020',
        collection: 'as_enacted',
        outline: outlineMode,
      });
      expectTextParity(run);
      const out = filawGetStatute.output.parse(run.structuredContent);
      expect(out.annexes?.map(({ selector, heading }) => ({ selector, heading }))).toEqual([
        { selector: 'attachment_1', heading: 'Liite 1' },
        { selector: 'attachment_2', heading: 'Liite 4' },
      ]);
    }

    // 2. 905/2020 fin & swe: liite 4 / bilaga 4 -> attachment_2; liite 2 / bilaga 2 -> part_not_found with labels; attachment_2 stays positional
    for (const [language, word] of [
      ['fin', 'Liite'],
      ['swe', 'Bilaga'],
    ] as const) {
      const hit4 = await runToolContract(filawGetStatute, {
        statute: '905/2020',
        collection: 'as_enacted',
        language,
        part: `${word.toLowerCase()} 4`,
      });
      expectTextParity(hit4);
      const hit4Out = filawGetStatute.output.parse(hit4.structuredContent);
      expect(hit4Out.status).toBe('found');
      expect(hit4Out.annexes?.[0]).toMatchObject({
        selector: 'attachment_2',
        heading: `${word} 4`,
      });

      const miss2 = await runToolContract(filawGetStatute, {
        statute: '905/2020',
        collection: 'as_enacted',
        language,
        part: `${word.toLowerCase()} 2`,
      });
      expectTextParity(miss2);
      const miss2Out = filawGetStatute.output.parse(miss2.structuredContent);
      expect(miss2Out.status).toBe('part_not_found');
      expect(miss2Out.guidance).toContain(`attachment_1 (${word} 1), attachment_2 (${word} 4)`);

      const pos2 = await runToolContract(filawGetStatute, {
        statute: '905/2020',
        collection: 'as_enacted',
        language,
        part: 'attachment_2',
      });
      expectTextParity(pos2);
      expect(filawGetStatute.output.parse(pos2.structuredContent).annexes?.[0]).toMatchObject({
        selector: 'attachment_2',
        heading: `${word} 4`,
      });
    }

    // 3. 617/2026 fin: liite 1 -> attachment_1, liite 3 -> attachment_2, liite 4 -> attachment_3, liite 2 -> part_not_found
    for (const [num, expectedSelector] of [
      [1, 'attachment_1'],
      [3, 'attachment_2'],
      [4, 'attachment_3'],
    ] as const) {
      const run = await runToolContract(filawGetStatute, {
        statute: '617/2026',
        collection: 'as_enacted',
        part: `liite ${num}`,
      });
      expectTextParity(run);
      expect(filawGetStatute.output.parse(run.structuredContent).annexes?.[0]).toMatchObject({
        selector: expectedSelector,
        heading: `Liite ${num}`,
      });
    }
    const miss617 = await runToolContract(filawGetStatute, {
      statute: '617/2026',
      collection: 'as_enacted',
      part: 'liite 2',
    });
    expectTextParity(miss617);
    expect(filawGetStatute.output.parse(miss617.structuredContent)).toMatchObject({
      status: 'part_not_found',
      guidance: expect.stringContaining(
        'attachment_1 (Liite 1), attachment_2 (Liite 3), attachment_3 (Liite 4)',
      ),
    });

    // 4. Duplicate printed number returns part_not_found with labels; positional attachment_2 still succeeds
    const dupMiss = await runToolContract(filawGetStatute, {
      statute: '9091/2025',
      collection: 'as_enacted',
      part: 'liite 1',
    });
    expectTextParity(dupMiss);
    expect(filawGetStatute.output.parse(dupMiss.structuredContent)).toMatchObject({
      status: 'part_not_found',
      guidance: expect.stringContaining('attachment_1 (Liite 1), attachment_2 (Liite 1)'),
    });
    const dupPos = await runToolContract(filawGetStatute, {
      statute: '9091/2025',
      collection: 'as_enacted',
      part: 'attachment_2',
    });
    expectTextParity(dupPos);
    expect(filawGetStatute.output.parse(dupPos.structuredContent).annexes?.[0]?.selector).toBe(
      'attachment_2',
    );

    // 5. Range/alphanumeric labels ("Liite 1-5", "Liite 1a") do not extract integer headings; fallback positional liite 2 works when none are numbered
    const unnumOutline = await runToolContract(filawGetStatute, {
      statute: '9092/2025',
      collection: 'as_enacted',
      outline: 'chapters',
    });
    expectTextParity(unnumOutline);
    expect(filawGetStatute.output.parse(unnumOutline.structuredContent).annexes).toEqual([
      { selector: 'attachment_1' },
      { selector: 'attachment_2' },
    ]);
    const unnumPos = await runToolContract(filawGetStatute, {
      statute: '9092/2025',
      collection: 'as_enacted',
      part: 'liite 2',
    });
    expectTextParity(unnumPos);
    expect(filawGetStatute.output.parse(unnumPos.structuredContent).annexes?.[0]?.selector).toBe(
      'attachment_2',
    );
  });

  it('discovers printed Liite/Bilaga labels in the first <p> when <heading> is a generic wrapper like Säädösliite/Författningsbilaga (#84, V1-F1)', async () => {
    const roadWork = '/akn/fi/act/statute-consolidated/2018/729';
    const roadFin = `${roadWork}/fin@20260281`;
    const roadSwe = `${roadWork}/swe@20260281`;
    const roadMeta = `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2020-06-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2020/360">360/2020</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2020-06-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const roadFinBody = `<preface><p><docTitle>Tieliikennelaki</docTitle></p></preface>
      <body>
        <chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Soveltamisala.</p></content></section></chapter>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <heading>Säädösliite</heading>
            <content><p>Liite 1</p><p>Liikenteenohjauslaitteet.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_2" name="attachment">
            <heading>Liite 2</heading>
            <content><p>Liikennevalo-opastimet.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_3" name="attachment">
            <heading>Liite 3.1</heading>
            <content><p>Liite 1 ei korvaa tätä merkkiryhmää.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_4" name="attachment">
            <heading>Liite 9 (8.5.2020/360)</heading>
            <content><p>Kääntyminen.</p></content>
          </hcontainer>
        </hcontainer>
      </body>`;
    const roadSweBody = `<preface><p><docTitle>Vägtrafiklag</docTitle></p></preface>
      <body>
        <chapter eId="chp_1"><num>1 kap.</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Tillämpningsområde.</p></content></section></chapter>
        <hcontainer name="attachments">
          <hcontainer eId="attachment_1" name="attachment">
            <heading>Författningsbilaga</heading>
            <content><p>Bilaga 1</p><p>Trafikanordningar.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_2" name="attachment">
            <heading>Bilaga 2</heading>
            <content><p>Trafikljussignaler.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_3" name="attachment">
            <heading>Bilaga 3.1</heading>
            <content><p>Bilaga 1 ersätter inte denna grupp.</p></content>
          </hcontainer>
          <hcontainer eId="attachment_4" name="attachment">
            <heading>Bilaga 9 (8.5.2020/360)</heading>
            <content><p>Vändningsförmåga.</p></content>
          </hcontainer>
        </hcontainer>
      </body>`;

    http = stubFinlex([
      {
        match: `${base}${roadWork}/fin@latest`,
        respond: new Response(expression(roadFin, roadFinBody, { meta: roadMeta })),
      },
      {
        match: `${base}${roadFin}`,
        respond: new Response(expression(roadFin, roadFinBody, { meta: roadMeta })),
      },
      {
        match: `${base}${roadWork}/swe@latest`,
        respond: new Response(expression(roadSwe, roadSweBody, { meta: roadMeta })),
      },
      {
        match: `${base}${roadSwe}`,
        respond: new Response(expression(roadSwe, roadSweBody, { meta: roadMeta })),
      },
      {
        match: /\/akn\/fi\/act\/statute\/2018\/729\//,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}${roadFin}` },
          { akn_uri: `${base}${roadSwe}` },
        ]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    ]);

    for (const [language, word, wrapperHeading] of [
      ['fin', 'Liite', 'Säädösliite'],
      ['swe', 'Bilaga', 'Författningsbilaga'],
    ] as const) {
      const hit1 = await runToolContract(filawGetStatute, {
        statute: '729/2018',
        language,
        version: '20260281',
        part: `${word.toLowerCase()} 1`,
      });
      expectTextParity(hit1);
      const hit1Out = filawGetStatute.output.parse(hit1.structuredContent);
      expect(hit1Out.status).toBe('found');
      expect(hit1Out.annexes?.[0]).toMatchObject({
        selector: 'attachment_1',
        heading: wrapperHeading,
        wording: expect.stringContaining(`${word} 1`),
      });

      const hit9 = await runToolContract(filawGetStatute, {
        statute: '729/2018',
        language,
        version: '20260281',
        part: `${word.toLowerCase()} 9`,
      });
      expectTextParity(hit9);
      expect(filawGetStatute.output.parse(hit9.structuredContent).annexes?.[0]?.selector).toBe(
        'attachment_4',
      );

      // Miss lists attachment_1 with its printed label (Liite 1 / Bilaga 1) and does NOT mislabel attachment_3 (Liite 3.1) as Liite 1.
      const miss5 = await runToolContract(filawGetStatute, {
        statute: '729/2018',
        language,
        version: '20260281',
        part: `${word.toLowerCase()} 5`,
      });
      expectTextParity(miss5);
      const miss5Out = filawGetStatute.output.parse(miss5.structuredContent);
      expect(miss5Out.status).toBe('part_not_found');
      expect(miss5Out.guidance).toContain(
        `attachment_1 (${word} 1), attachment_2 (${word} 2), attachment_3 (${word} 3.1), attachment_4 (${word} 9)`,
      );
    }
  });

  it('forwards #96 renamed-act identity notice through filaw_get_statute and filaw_get_provision', async () => {
    const renamedWork = '/akn/fi/act/statute-consolidated/2014/917';
    const oldUri = `${renamedWork}/fin@20171115`;
    const latestUri = `${renamedWork}/fin@20260527`;
    const oldXml = expression(
      oldUri,
      `<preface><p><docTitle>Tietoyhteiskuntakaari</docTitle></p></preface>
       <body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Vanha teksti.</p></content></section></chapter></body>`,
      {
        meta: `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <finlex:isInForce value="true"/>
          <finlex:inForce><finlex:dateEntryIntoForce date="2015-01-01"/></finlex:inForce>
          <finlex:noteEditorial>Nimike muutettu L:lla 1003/2018.</finlex:noteEditorial>
        </proprietary>`,
      },
    );
    const latestXml = expression(
      latestUri,
      `<preface><p><docTitle>Laki sähköisen viestinnän palveluista</docTitle></p></preface>
       <body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1"><num>1 §</num><content><p>Nykyinen teksti.</p></content></section></chapter></body>`,
      {
        meta: `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <finlex:isInForce value="true"/>
          <finlex:inForce><finlex:dateEntryIntoForce date="2015-01-01"/></finlex:inForce>
          <finlex:noteEditorial>Nimike muutettu L:lla 1003/2018.</finlex:noteEditorial>
        </proprietary>`,
      },
    );

    http = stubFinlex([
      {
        match: (req) =>
          req.url.includes('/statute-consolidated/list?') &&
          req.url.includes('titleContains=Tietoyhteiskuntakaari'),
        respond: Response.json([{ akn_uri: `${base}${oldUri}` }]),
      },
      {
        match: (req) =>
          req.url.includes('/statute-consolidated?') &&
          req.url.includes('titleContains=Tietoyhteiskuntakaari'),
        respond: new Response(`<AknXmlList><Results>${oldXml}</Results></AknXmlList>`),
      },
      {
        match: `${base}${renamedWork}/fin@latest`,
        respond: new Response(latestXml),
      },
      {
        match: `${base}${renamedWork}/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/akn\/fi\/act\/statute\/2014\/917\//,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: `${base}${latestUri}` }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    ]);

    const expectedNotice =
      'Matched former title "Tietoyhteiskuntakaari". Current title of 917/2014 is "Laki sähköisen viestinnän palveluista".';

    const statuteRun = await runToolContract(filawGetStatute, {
      statute: 'Tietoyhteiskuntakaari',
      asof: '2026-06-15',
    });
    expectTextParity(statuteRun);
    expect(filawGetStatute.output.parse(statuteRun.structuredContent)).toMatchObject({
      status: 'found',
      statute: '917/2014',
      title_fin: 'Laki sähköisen viestinnän palveluista',
      notices: [expectedNotice],
    });

    const provRun = await runToolContract(filawGetProvision, {
      statute: 'Tietoyhteiskuntakaari',
      asof: '2026-06-15',
      provisions: ['1 §'],
    });
    expectTextParity(provRun);
    expect(filawGetProvision.output.parse(provRun.structuredContent)).toMatchObject({
      status: 'found',
      statute: '917/2014',
      title_fin: 'Laki sähköisen viestinnän palveluista',
      notices: [expectedNotice],
    });

    // Negative control: lookup by canonical statute number carries no former-title notice.
    const byNumber = await runToolContract(filawGetProvision, {
      statute: '917/2014',
      asof: '2026-06-15',
      provisions: ['1 §'],
    });
    expectTextParity(byNumber);
    expect(filawGetProvision.output.parse(byNumber.structuredContent).notices).toBeUndefined();
  });

  it('keeps parsePrintedAnnexLabel accurate and linear across worst-case inputs (#84)', {
    timeout: 0,
  }, () => {
    expect(parsePrintedAnnexLabel('Liite 1')).toEqual({ number: 1, label: 'Liite 1' });
    expect(parsePrintedAnnexLabel('  Bilaga   4  ')).toEqual({ number: 4, label: 'Bilaga 4' });
    expect(parsePrintedAnnexLabel('LIITE 2. Luettelo')).toEqual({ number: 2, label: 'Liite 2' });
    expect(parsePrintedAnnexLabel('Liite 3 on kumottu A:lla. (5.2.2015/86)')).toEqual({
      number: 3,
      label: 'Liite 3',
    });
    expect(parsePrintedAnnexLabel('Liite 1 – Kuvaus')).toEqual({ number: 1, label: 'Liite 1' });
    expect(parsePrintedAnnexLabel('Liite (11.12.2015/1482)')).toBeUndefined();
    expect(parsePrintedAnnexLabel('Liitteet 1-5: STMa')).toBeUndefined();
    expect(parsePrintedAnnexLabel('Liite 1-5: STMa')).toBeUndefined();
    expect(parsePrintedAnnexLabel('Liite 1.2')).toBeUndefined();
    expect(parsePrintedAnnexLabel('Liite 1a')).toBeUndefined();
    expect(parsePrintedAnnexLabel('Liite 0')).toBeUndefined();

    expectLinearScan((n) => `${' '.repeat(n)}Liite 4`, parsePrintedAnnexLabel);
    expectLinearScan((n) => `Liite ${' '.repeat(n)}4`, parsePrintedAnnexLabel);
    expectLinearScan((n) => `Bilaga ${'1'.repeat(n)} x`, parsePrintedAnnexLabel);
    expectLinearScan((n) => `${'Liite '.repeat(n)}\ny`, parsePrintedAnnexLabel);
    expectLinearScan((n) => `${'  \r\n'.repeat(n)}Liite 1`, parsePrintedAnnexLabel);
  });

  it('auto-switches consolidated chaptered statutes over 300 logical sections to outline: "chapters" when selectors are omitted (#103)', async () => {
    // Verify JSON schema omits default on outline so omitted/blank is distinct from explicit "sections"
    const inputSchema = z.toJSONSchema(filawGetStatute.input, {
      io: 'input',
      target: 'draft-2020-12',
    }) as { properties?: Record<string, Record<string, unknown>> };
    expect(inputSchema.properties?.outline?.default).toBeUndefined();

    const makeChapteredBody = (
      title: string,
      sectionCount: number,
      { addVersionDuplicate = false } = {},
    ) => {
      const sections: string[] = [];
      for (let i = 1; i <= sectionCount; i++) {
        if (addVersionDuplicate && i === 1) {
          sections.push(
            `<section eId="chp_1__sec_1v20260001" finlex:originalVersion="@20260001"><num>1 §</num><content><p>Uusi 1 §.</p></content></section>`,
            `<hcontainer name="noteAuthorial"><content><p>L:lla 1/2026 muutettu 1 § tuli voimaan 1.2.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>`,
            `<section eId="chp_1__sec_1"><num>1 §</num><content><p>Vanha 1 §.</p></content></section>`,
          );
        } else {
          sections.push(
            `<section eId="chp_1__sec_${i}"><num>${i} §</num><content><p>Pykälä ${i}.</p></content></section>`,
          );
        }
      }
      return `<preface><p><docTitle>${title}</docTitle></p></preface>
        <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <chapter eId="chp_1"><num>1 luku</num><heading>Yleiset säännökset</heading>${sections.join('')}</chapter>
        </body>`;
    };
    const makeUnchapteredBody = (title: string, sectionCount: number) => {
      const sections = Array.from(
        { length: sectionCount },
        (_, idx) =>
          `<section eId="sec_${idx + 1}"><num>${idx + 1} §</num><content><p>Pykälä ${idx + 1}.</p></content></section>`,
      ).join('');
      return `<preface><p><docTitle>${title}</docTitle></p></preface><body>${sections}</body>`;
    };

    const metaFor = (
      extraDecree = false,
    ) => `<proprietary source="#finlex" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2020-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2026/1">1/2026</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2026-02-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
      ${
        extraDecree
          ? `<finlex:statuteReferences><finlex:statuteReference name="issuedUnderThisAct"><finlex:ref href="/akn/fi/act/statute-consolidated/2024/7777">7777/2024</finlex:ref></finlex:statuteReference></finlex:statuteReferences>`
          : ''
      }
    </proprietary>`;

    const bigWork = '/akn/fi/act/statute-consolidated/2025/9101';
    const bigLatest = `${bigWork}/fin@20260001`;
    const boundaryWork = '/akn/fi/act/statute-consolidated/2025/9102';
    const boundaryLatest = `${boundaryWork}/fin@20260001`;
    const unchpWork = '/akn/fi/act/statute-consolidated/2025/9103';
    const unchpLatest = `${unchpWork}/fin@20260001`;
    const enactedBigUri = '/akn/fi/act/statute/2025/9104/fin@';

    http = stubFinlex([
      {
        match: `${base}${bigWork}/fin@latest`,
        respond: new Response(
          expression(
            bigLatest,
            makeChapteredBody('Suuri laki', 301, { addVersionDuplicate: true }),
            {
              meta: metaFor(true),
            },
          ),
        ),
      },
      {
        match: `${base}${bigLatest}`,
        respond: new Response(
          expression(
            bigLatest,
            makeChapteredBody('Suuri laki', 301, { addVersionDuplicate: true }),
            {
              meta: metaFor(true),
            },
          ),
        ),
      },
      {
        match: `${base}${bigWork}/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${bigWork}/swe@20260001`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${boundaryWork}/fin@latest`,
        respond: new Response(
          expression(
            boundaryLatest,
            makeChapteredBody('Rajalaki', 300, { addVersionDuplicate: true }),
            { meta: metaFor() },
          ),
        ),
      },
      {
        match: `${base}${boundaryWork}/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${unchpWork}/fin@latest`,
        respond: new Response(
          expression(unchpLatest, makeUnchapteredBody('Luvuton laki', 301), { meta: metaFor() }),
        ),
      },
      {
        match: `${base}${unchpWork}/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${enactedBigUri}`,
        respond: new Response(
          expression(enactedBigUri, makeChapteredBody('Alkuperäinen suuri laki', 301)),
        ),
      },
      {
        match: `${base}/akn/fi/act/statute/2025/9104/swe@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute-consolidated/2024/7777/fin@latest`,
        respond: new Response(
          expression(
            '/akn/fi/act/statute-consolidated/2024/7777/fin@20240001',
            '<preface><p><docTitle>Asetus 7777</docTitle></p></preface><body><section eId="sec_1"><num>1 §</num><content><p>A.</p></content></section></body>',
          ),
        ),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([
          { akn_uri: `${base}${bigLatest}` },
          { akn_uri: `${base}${boundaryLatest}` },
          { akn_uri: `${base}${unchpLatest}` },
        ]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: /\/akn\/fi\/act\/statute\/2025\/(?:9101|9102|9103)\//,
        respond: new Response(null, { status: 404 }),
      },
    ]);

    // 1. Omitted and blank outline on 301 logical sections auto-switch to chapters with zero list/decree calls
    for (const extra of [{}, { outline: '   ' as 'sections' }, { include_evidence: false }]) {
      const beforeCalls = http.calls.length;
      const run = await runToolContract(filawGetStatute, {
        statute: '9101/2025',
        ...extra,
      });
      expectTextParity(run);
      const out = filawGetStatute.output.parse(run.structuredContent);
      expect(out.status).toBe('found');
      expect(out.asof).toBeUndefined();
      expect(out.first_served_version).toBeUndefined();
      expect(out.sections).toBeUndefined();
      expect(out.chapters).toEqual([
        {
          path: 'chp_1',
          number: '1',
          heading: 'Yleiset säännökset',
          section_count: 301,
          first_section: '1',
          last_section: '301',
        },
      ]);
      expect(out.notices?.some((n) => n.includes('301') && n.includes('outline: "sections"'))).toBe(
        true,
      );
      const addedCalls = http.calls.slice(beforeCalls).map(({ request }) => request.url);
      expect(addedCalls.some((url) => url.includes('/statute-consolidated/list'))).toBe(false);
      expect(addedCalls.some((url) => url.includes('/2024/7777/'))).toBe(false);
    }

    // 2. Exact 300 logical sections (301 raw <section> elements due to version group) stays in sections mode
    const boundaryRun = await runToolContract(filawGetStatute, { statute: '9102/2025' });
    expectTextParity(boundaryRun);
    const boundaryOut = filawGetStatute.output.parse(boundaryRun.structuredContent);
    expect(boundaryOut.asof).toBeDefined();
    expect(boundaryOut.chapters?.[0]?.sections).toHaveLength(300);
    expect(boundaryOut.notices).toBeUndefined();

    // 3. Unchaptered 301-section act stays in sections mode
    const unchpRun = await runToolContract(filawGetStatute, { statute: '9103/2025' });
    expectTextParity(unchpRun);
    const unchpOut = filawGetStatute.output.parse(unchpRun.structuredContent);
    expect(unchpOut.asof).toBeDefined();
    expect(unchpOut.sections).toHaveLength(301);

    // 4. as_enacted chaptered 301-section act stays in sections mode
    const enactedRun = await runToolContract(filawGetStatute, {
      statute: '9104/2025',
      collection: 'as_enacted',
    });
    expectTextParity(enactedRun);
    expect(
      filawGetStatute.output.parse(enactedRun.structuredContent).chapters?.[0]?.sections,
    ).toHaveLength(301);

    // 5. Explicit outline: "sections", asof, version, include_evidence: true, and part all stay in sections/part mode
    for (const override of [
      { outline: 'sections' as const },
      { asof: '2026-06-15' },
      { version: '20260001' },
      { include_evidence: true },
      { part: '1 luku' },
    ]) {
      const run = await runToolContract(filawGetStatute, {
        statute: '9101/2025',
        ...override,
      });
      expectTextParity(run);
      const out = filawGetStatute.output.parse(run.structuredContent);
      expect(out.chapters?.[0]?.sections).toHaveLength(301);
      expect(out.notices?.some((n) => n.includes('outline: "chapters"'))).toBeFalsy();
    }
  });
});
