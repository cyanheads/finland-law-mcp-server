/** @fileoverview Statute reads and dated reconstruction against synthetic Finlex responses. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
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
        respond: snapshot('/akn/fi/act/statute-foreign-language-translation/2001/99/eng@20240010'),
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
    });
    expect(second).toMatchObject({
      status: 'found',
      address: { section: '58', subsection: 2 },
      markdown: '(2) Second whole.',
    });
    expect(missing).toMatchObject({
      status: 'not_found',
      guidance: expect.stringContaining('filaw_get_statute'),
    });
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
