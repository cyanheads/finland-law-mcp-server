/** @fileoverview Statute reads and dated reconstruction against synthetic Finlex responses. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { first, markdown, parseDocuments } from '@/services/finlex/xml.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';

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
        chapters?.map(({ path, sections }) => [path, sections.map((row) => row.path)]),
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
    expect(parsedChapter?.sections[0]?.wording).toBeUndefined();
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
      expect(parsed.chapters?.[0]?.sections[0]?.state).toBe('unresolved');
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
