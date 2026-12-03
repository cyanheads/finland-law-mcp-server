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

function snapshot(uri: string, amended = false) {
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
      </proprietary>`,
    }),
  );
}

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
    expect(repealResult?.markdown).toContain(
      repeal === 'repealed' ? 'on kumottu' : 'Kumottava säännös.',
    );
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
