/**
 * @fileoverview Decision and government proposal read contracts over Finlex XML.
 * @module tests/integration/finlex-document-reads.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import {
  base,
  courtRoot,
  expectTextParity,
  expression,
  page,
  proposalRoot,
  stubFinlex,
} from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex>;
beforeEach(() => {
  http = stubFinlex();
});
afterEach(() => http.restore());

describe('Decision reads', () => {
  it('keeps future-year headnote links without a dated selector', async () => {
    const uri = `${courtRoot}/1996/15/fin@`;
    const future = '/akn/fi/act/statute-consolidated/2001/55';
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          `<judgmentBody><introduction><p><ref href="${future}/fin@latest">TSL 41 a § 1 mom 1 kohta</ref></p><p>TSL 7 luku 3 §</p><p><ref href="/akn/fi/act/statute-consolidated/1996/88">5 luku 1 ja 2 §</ref></p><p>RL 21 luku 1 §</p></introduction></judgmentBody>`,
          { work: '<FRBRdate name="dateIssued" date="1996-02-07"/>' },
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, { decisions: ['KKO:1996:15'] });
    expectTextParity(run);
    const [result] = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(result?.status === 'found' && result.cited_provisions).toEqual([
      { text: 'TSL 41 a § 1 mom 1 kohta', url: `${base}${future}/fin@latest` },
      { text: 'TSL 7 luku 3 §', url: `${base}${future}/fin@latest` },
      {
        text: '5 luku 1 ja 2 §',
        url: `${base}/akn/fi/act/statute-consolidated/1996/88`,
        provision_input: {
          statute: '88/1996',
          collection: 'consolidated',
          language: 'fin',
          asof: '1996-02-07',
          provisions: [
            { chapter: '5', section: '1' },
            { chapter: '5', section: '2' },
          ],
        },
      },
      {
        text: 'RL 21 luku 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/1889/39-001/fin@latest`,
        provision_input: {
          statute: '39-001/1889',
          collection: 'consolidated',
          language: 'fin',
          asof: '1996-02-07',
          provisions: [{ chapter: '21', section: '1' }],
        },
      },
    ]);
    expect(http.calls).toHaveLength(1);
  });

  it('recognizes unlinked Constitution titles locally in the expression language', async () => {
    const uri = `${courtRoot}/2024/13/swe@`;
    const names = ['Perustuslaki', 'Suomen perustuslaki', 'Finlands grundlag'];
    const texts = names.map((name) => `${name} 6 §`);
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          `<judgmentBody><introduction>${texts.map((text) => `<p>${text}</p>`).join('')}</introduction></judgmentBody>`,
          { work: '<FRBRdate name="dateIssued" date="2024-02-13"/>' },
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, {
      decisions: ['KKO:2024:13'],
      language: 'swe',
    });
    expectTextParity(run);
    const [result] = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(result?.status === 'found' && result.cited_provisions).toEqual(
      texts.map((text) => ({
        text,
        url: `${base}/akn/fi/act/statute-consolidated/1999/731/swe@latest`,
        provision_input: {
          statute: '731/1999',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-02-13',
          provisions: [{ section: '6' }],
        },
      })),
    );
    expect(http.calls).toHaveLength(1);
  });

  it('round-trips decision numbers emitted by Swedish reads', async () => {
    const records = [
      ['KKO:2024:12', 'HD:2024:12', `${courtRoot}/2024/12/swe@`],
      [
        'KHO:2024:100',
        'HFD:2024:100',
        '/akn/fi/doc/supreme-administrative-court-precedent/2024/100/swe@',
      ],
    ] as const;
    for (const [, number, uri] of records) {
      http.route({
        match: base + uri,
        respond: () =>
          new Response(expression(uri, `<header><docNumber>${number}</docNumber></header>`)),
      });
    }
    const read = async (decisions: string[]) => {
      const run = await runToolContract(getDecisionTool, { decisions, language: 'swe' });
      expectTextParity(run);
      return getDecisionTool.output.parse(run.structuredContent).decisions;
    };
    const originals = await read(records.map(([citation]) => citation));
    const emitted = originals.map((row) => {
      if (row.status !== 'found') throw new Error('Expected a Swedish expression');
      return row.number;
    });
    expect(emitted).toEqual(records.map(([, number]) => number));
    expect(await read(emitted)).toMatchObject(
      records.map(([, number, uri]) => ({
        status: 'found',
        number,
        uri,
      })),
    );
  });

  it('adds a dated selector for a complete headnote list without statute requests', async () => {
    const uri = '/akn/fi/doc/supreme-administrative-court-precedent/2025/2/fin@';
    const text = 'Suomen perustuslaki 3 §, 20 §, 21 § 1 momentti, 22 § ja 46 § 1 momentti';
    const linked = '/akn/fi/act/statute-consolidated/2001/55';
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          `<judgmentBody><introduction><p><b>${text}</b></p><p>UK 10 §</p><p><ref href="${linked}">7 luku 3 §</ref></p></introduction></judgmentBody>`,
          { work: '<FRBRdate name="dateIssued" date="2025-01-08"/>' },
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, { decisions: ['KHO:2025:2'] });
    expectTextParity(run);
    const [result] = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(result?.status === 'found' && result.cited_provisions).toEqual([
      {
        text,
        url: `${base}/akn/fi/act/statute-consolidated/1999/731/fin@latest`,
        provision_input: {
          statute: '731/1999',
          collection: 'consolidated',
          language: 'fin',
          asof: '2025-01-08',
          provisions: [
            { section: '3' },
            { section: '20' },
            { section: '21', subsection: 1 },
            { section: '22' },
            { section: '46', subsection: 1 },
          ],
        },
      },
      { text: 'UK 10 §' },
      {
        text: '7 luku 3 §',
        url: base + linked,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2025-01-08',
          provisions: [{ chapter: '7', section: '3' }],
        },
      },
    ]);
    expect(http.calls).toHaveLength(1);
  });

  it.each(['', '<FRBRdate name="dateIssued" date="2025-02-30"/>'])(
    'preserves locally recognized links without a usable decision date (%s)',
    async (work) => {
      const number = work ? '9402' : '9401';
      const uri = `${courtRoot}/2025/${number}/fin@`;
      http.route({
        match: base + uri,
        respond: new Response(
          expression(
            uri,
            '<judgmentBody><introduction><p>PL 21 § 1 momentti</p><p>SK 731/1999 22 §</p></introduction></judgmentBody>',
            { work },
          ),
        ),
      });
      const run = await runToolContract(getDecisionTool, { decisions: [`KKO:2025:${number}`] });
      expectTextParity(run);
      const [result] = getDecisionTool.output.parse(run.structuredContent).decisions;
      expect(result?.status === 'found' && result.cited_provisions).toEqual([
        {
          text: 'PL 21 § 1 momentti',
          url: `${base}/akn/fi/act/statute-consolidated/1999/731/fin@latest`,
        },
        { text: 'SK 731/1999 22 §', url: `${base}/akn/fi/act/statute/1999/731/fin@` },
      ]);
      expect(http.calls).toHaveLength(1);
    },
  );
  it('keeps a search row usable as an exact selector on a legacy continuation', async () => {
    const slug = 'supreme-administrative-court-precedent';
    const legacy = '/akn/fi/judgment/supreme-administrative-court-precedent/1985/A-II-80/swe@';
    const xml = expression(legacy, '<header><docNumber>KHO:1985-A-II-80</docNumber></header>');
    const query = 'limit=1&langAndVersion=swe%40&sortBy=number';
    const list = `${base}/akn/fi/doc/${slug}/list?${query}`;
    http.route(
      { match: list, respond: Response.json([{ akn_uri: base + legacy }]) },
      { match: `${base}/akn/fi/doc/${slug}?${query}`, respond: page(xml) },
      {
        match: `${list}&lastSeen=${encodeURIComponent(legacy)}`,
        respond: Response.json([]),
      },
      {
        match: `${base}/akn/fi/doc/${slug}/1985/A-II-999/fin@`,
        respond: new Response(null, { status: 404 }),
      },
    );
    const args = { court: 'KHO', language: 'swe', limit: 1 } as const;
    const search = await runToolContract(searchDecisionsTool, args);
    expectTextParity(search);
    const { items, next_cursor } = searchDecisionsTool.output.parse(search.structuredContent);
    expect(items).toMatchObject([{ uri: legacy, number: 'KHO:1985-A-II-80' }]);
    expect(next_cursor).toEqual(expect.any(String));
    const selector = items[0]?.uri;
    if (!selector) throw new Error('Expected a usable decision URI');
    const read = await runToolContract(getDecisionTool, {
      decisions: [selector, 'KHO:1985-A-II-999', 'KHO nope'],
    });
    expectTextParity(read);
    expect(read.structuredContent).toMatchObject({
      decisions: [
        { status: 'found', collection: 'precedent', uri: legacy },
        { status: 'not_found', stage: 'lookup' },
        { status: 'not_found', stage: 'parse' },
      ],
    });
    const continuation = await runToolContract(searchDecisionsTool, {
      ...args,
      cursor: next_cursor,
    });
    expectTextParity(continuation);
    expect(continuation.structuredContent).toMatchObject({ items: [] });
    expect(http.calls).toHaveLength(4);
  });

  it.each([
    ['TT', 'labour-court-decision', 'TT 2025:1'],
    ['MAO', 'market-court-decision', 'MAO:1/2025'],
  ] as const)(
    'searches and reads the sole %s collection by default',
    async (court, slug, number) => {
      const uri = `/akn/fi/judgment/${slug}/2025/1/fin@`;
      const path = `${base}/akn/fi/doc/${slug}`;
      const query = 'limit=5&langAndVersion=fin%40&sortBy=number';
      const xml = expression(
        uri,
        `<header><docNumber>${number}</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
      );
      http.route(
        { match: `${path}/list?${query}`, respond: Response.json([{ akn_uri: uri }]) },
        { match: `${path}?${query}`, respond: page(xml) },
      );
      const search = await runToolContract(searchDecisionsTool, { court });
      expectTextParity(search);
      expect(search.structuredContent).toMatchObject({ items: [{ uri, number }] });
      const read = await runToolContract(getDecisionTool, {
        decisions: [{ court, year: 2025, number: '1' }],
      });
      expectTextParity(read);
      expect(read.structuredContent).toMatchObject({
        decisions: [{ status: 'found', uri, number, collection: 'decision' }],
      });
      const wrong = await runToolContract(searchDecisionsTool, { court, type: 'other_decision' });
      expect(wrong.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'unsupported_decision_type',
            recovery: { hint: expect.stringContaining('decision') },
          },
        },
      });
      expect(JSON.stringify(wrong.content)).toContain('unsupported_decision_type');
      expect(http.calls).toHaveLength(2);
    },
  );

  it('keeps literal Markdown punctuation distinct from published AKN formatting', async () => {
    const path = `${courtRoot}/2024/85/fin@`;
    const uri = path.replace('/doc/', '/judgment/');
    const statute = '/akn/fi/act/statute/2001/55/fin@';
    const body = `<judgmentBody><motivation>
      <p>Kirjaimelliset *sanat*, [laki](example) ja &lt;merkintä&gt; sekä <i>kursiivi</i>.</p>
      <block><p># Teksti</p><p>1. Kohta</p><p>--- Näytetty viiva</p>
        <p><b>Vahva</b> <ref href="${statute}">laki [1]</ref> <img src="kuva(1).png" alt="Kuva [1]"/></p>
      </block>
    </motivation></judgmentBody>`;
    http.route({ match: base + path, respond: new Response(expression(uri, body)) });
    const run = await runToolContract(getDecisionTool, { decisions: ['KKO:2024:85'] });
    expectTextParity(run);
    const row = getDecisionTool.output.parse(run.structuredContent).decisions[0];
    if (row?.status !== 'found') throw new Error('Expected a published decision');
    expect(row.sections).toEqual([
      {
        name: 'motivation',
        text: [
          String.raw`Kirjaimelliset \*sanat\*, \[laki\](example) ja \<merkintä\> sekä *kursiivi*.`,
          String.raw`\# Teksti`,
          String.raw`1\. Kohta`,
          '--- Näytetty viiva',
          String.raw`**Vahva** [laki \[1\]](<${base + statute}>) ![Kuva \[1\]](<${base + path}/kuva(1).png>)`,
        ].join('\n\n'),
      },
    ]);
  });

  it('keeps cited wording and source links without fetching statute expressions or lists', async () => {
    const path = `${courtRoot}/2024/83/fin@`;
    const expressionUri = path.replace('/doc/', '/judgment/');
    const original = '/akn/fi/act/statute/2001/55/fin@';
    const criminalCode = '/akn/fi/act/statute-consolidated/1889/39-001/fin@latest';
    http.route({
      match: base + path,
      respond: new Response(
        expression(
          expressionUri,
          `<judgmentBody><introduction>
        <block><p>UK 10 luku 6 §</p><p>UK 10:6</p><p>rL 21 luku 1 §</p><p>39/1889 21:1</p></block>
        <p>55/2001 1 §</p>
        <p><ref href="${original}">55/2001 1 §</ref></p>
        <p>55/2001 1 §</p>
        <p>55/2001 2 §</p>
        <p>39-001/1889 21:1</p>
        <p>SK 55/2001 7:3</p>
      </introduction></judgmentBody>`,
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, { decisions: ['KKO:2024:83'] });
    expectTextParity(run);
    expect(http.calls).toHaveLength(1);
    const row = getDecisionTool.output.parse(run.structuredContent).decisions[0];
    if (row?.status !== 'found') throw new Error('Expected a published decision');
    expect(row.cited_provisions).toEqual([
      { text: 'UK 10 luku 6 §' },
      { text: 'UK 10:6' },
      { text: 'rL 21 luku 1 §', url: base + criminalCode },
      { text: '39/1889 21:1' },
      { text: '55/2001 1 §', url: base + original },
      { text: '55/2001 2 §', url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest` },
      { text: '39-001/1889 21:1', url: base + criminalCode },
      { text: 'SK 55/2001 7:3', url: base + original },
    ]);
    expect(row.headnote).toContain(`[55/2001 1 §](<${base + original}>)`);
  });

  it.each([
    { number: '70', alias: undefined },
    { number: '71', alias: 'Ecli:FI:kko:2022:71' },
  ])('retains the exact source identity for numeric ECLI $number', async ({ number, alias }) => {
    const transport = `${courtRoot}/2022/${number}/fin@`;
    const uri = transport.replace('/doc/', '/judgment/');
    const ecli = `ECLI:FI:KKO:2022:${number}`;
    const docNumber = `KKO:2022:${number}`;
    http.route({
      match: base + transport,
      respond: new Response(
        expression(
          uri,
          `<header><docNumber>${docNumber}</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
          {
            work: alias ? `<FRBRalias name="ecli" value="${alias}"/>` : '',
          },
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, { decisions: [ecli] });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      source: expect.stringContaining('CC BY 4.0'),
      decisions: [
        {
          status: 'found',
          number: docNumber,
          uri,
          sections: [{ name: 'decision', text: 'Ratkaisu.' }],
        },
      ],
    });
    const row = getDecisionTool.output.parse(run.structuredContent).decisions[0];
    if (row?.status !== 'found') throw new Error('Expected a published decision');
    expect(row.ecli).toBe(alias);
    expect(http.calls).toHaveLength(1);
  });

  it('accepts modern ECLI and pre-1980 KKO series, returning the mixed batch in request order', async () => {
    const uri = '/akn/fi/judgment/supreme-court-precedent/2024/42/fin@';
    const old = '/akn/fi/judgment/supreme-court-precedent/1976/II-9/fin@';
    const ecli = 'ECLI:FI:KKO:2024:42';
    const statute = '/akn/fi/act/statute/2001/55/fin@';
    const sections = `<introduction><p>Ks. <ref href="${statute}">55/2001 1 §</ref>.</p></introduction><background><p>Tausta.</p></background><conclusions><p>Muu julkaistu osa.</p></conclusions><motivation><p>Ennen <b>korostusta</b>.</p><block><p>Sisäkkäinen kappale.</p></block></motivation><decision><p>Ratkaisu.</p></decision>`;
    http.route(
      {
        match: `${base + courtRoot}/2024/42/fin@`,
        respond: new Response(
          expression(
            uri,
            `<header><docNumber>KKO:2024:42</docNumber></header><judgmentBody>${sections}</judgmentBody>`,
            {
              work: `<FRBRalias name="ecli" value="${ecli}"/><FRBRalias name="diaryNumber" value="S2023/10"/>`,
            },
          ),
        ),
      },
      {
        match: `${base + courtRoot}/1976/II-9/fin@`,
        respond: new Response(
          expression(
            old,
            '<header><docNumber>KKO 1976 II 9</docNumber></header><judgmentBody><introduction><p>Historiallinen tiivistelmä.</p></introduction></judgmentBody>',
            {
              meta: '<classification><keyword showAs="Historiallinen"/></classification>',
            },
          ),
        ),
      },
      { match: `${base + courtRoot}/2024/99/fin@`, respond: new Response(null, { status: 404 }) },
    );
    const run = await runToolContract(getDecisionTool, {
      decisions: ['KKO 1976 II 9', 'KKO:2024:99', ecli],
    });
    expectTextParity(run);
    const unselected = getDecisionTool.output.parse(run.structuredContent);
    expect(unselected.decisions).toMatchObject([
      {
        status: 'found',
        uri: old,
        number: 'KKO 1976 II 9',
        keywords: ['Historiallinen'],
        headnote: 'Historiallinen tiivistelmä.',
        notice: expect.stringContaining('short summary'),
      },
      {
        status: 'not_found',
        found: false,
        selector: 'KKO:2024:99',
        guidance: expect.stringContaining('filaw_search_decisions'),
      },
      {
        status: 'found',
        uri,
        ecli,
        diary_number: 'S2023/10',
        cited_provisions: [{ text: '55/2001 1 §', url: base + statute }],
      },
    ]);
    const modern = unselected.decisions[2];
    if (modern?.status !== 'found') throw new Error('Expected the modern decision');
    expect(modern.sections.map(({ name }) => name)).toEqual([
      'introduction',
      'background',
      'conclusions',
      'motivation',
      'decision',
    ]);
    expect(modern.sections[2]?.text).toBe('Muu julkaistu osa.');
    expect(unselected.decisions[0]).toHaveProperty('ecli', undefined);

    const runSelected = await runToolContract(getDecisionTool, {
      decisions: [ecli],
      sections: ['decision', 'arguments', 'motivation'],
    });
    expectTextParity(runSelected);
    expect(runSelected.structuredContent).toMatchObject({
      decisions: [
        {
          sections: [
            {
              name: 'motivation',
              text: expect.stringContaining('Ennen **korostusta**.\n\nSisäkkäinen kappale.'),
            },
            { name: 'decision', text: 'Ratkaisu.' },
          ],
          missing_sections: ['arguments'],
        },
      ],
    });
    expect(http.calls).toHaveLength(3);
  });

  it('returns a miss when the published ECLI differs from the selector', async () => {
    const path = `${courtRoot}/2024/55/fin@`;
    http.route({
      match: base + path,
      respond: new Response(
        expression(path, '<judgmentBody/>', {
          work: '<FRBRalias name="ecli" value="ECLI:FI:KKO:2024:56"/>',
        }),
      ),
    });
    const ecli = 'ECLI:FI:KKO:2024:55';
    const result = await runToolContract(getDecisionTool, { decisions: [ecli] });
    expectTextParity(result);
    expect(result.structuredContent).toMatchObject({
      decisions: [{ status: 'not_found', selector: ecli }],
    });
    expect(http.calls).toHaveLength(1);
  });

  it('defers decisions past the batch limit and exposes unsupported collection recovery', async () => {
    const selector = 'unknown citation';
    const full = await runToolContract(getDecisionTool, { decisions: Array(11).fill(selector) });
    expectTextParity(full);
    expect(getDecisionTool.output.parse(full.structuredContent).decisions).toHaveLength(10);
    expect(full.structuredContent).toMatchObject({ deferred: [selector] });
    const empty = await runToolContract(getDecisionTool, { decisions: [] });
    expect(empty).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
    });
    expect(JSON.stringify(empty.content)).toContain('decisions');
    const invalid = await runToolContract(getDecisionTool, {
      decisions: [{ court: 'KKO', type: 'summary_archive', year: 2000, number: '1' }],
    });
    expectTextParity(invalid);
    expect(invalid.structuredContent).toMatchObject({
      decisions: [
        {
          status: 'not_found',
          stage: 'parse',
          reason: 'unsupported_decision_type',
          guidance: 'Use KHO for summary_archive or select precedent or other_decision.',
        },
      ],
    });
    expect(JSON.stringify(invalid.content)).toContain(
      'Use KHO for summary_archive or select precedent or other_decision.',
    );
    expect(http.calls).toHaveLength(0);
  });
});

describe('Government proposal reads', () => {
  it('reads an RP selector with or without the parliamentary suffix', async () => {
    const uri = `${proposalRoot}/2025/158/swe@`;
    http.route({
      match: base + uri,
      respond: () =>
        new Response(
          expression(
            uri,
            '<mainBody><section eId="s1"><heading>Bakgrund</heading><p>Motivering.</p></section></mainBody>',
          ),
        ),
    });
    for (const proposal of ['RP 158/2025', 'rp 158/2025 RD']) {
      const run = await runToolContract(getGovernmentProposalTool, { proposal, language: 'swe' });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        result: { status: 'outline', number: 'HE 158/2025', uri },
      });
    }
  });
  it('publishes an ordered nested outline and accepts both selector and unique heading', async () => {
    const uri = `${proposalRoot}/2010/35/swe@`;
    const law = '/akn/fi/act/statute-consolidated/2001/55/swe@';
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          '<preface><docTitle>Förslag</docTitle></preface><mainBody><section><heading>Motiv</heading><subsection><heading>Detaljer</heading><p>Text 😀.</p></subsection></section><section><heading>Motiv</heading><p>Slut.</p></section></mainBody>',
          {
            meta: `<references><TLCOrganization eId="min" showAs="Ministeriet"/></references><proprietary><administrativeBranch refersTo="#min"/><state value="in_review"/><affects><ref href="${law}">55/2001</ref></affects></proprietary>`,
            work: '<FRBRdate name="dateIssued" date="2010-03-15"/>',
          },
        ),
      ),
    });
    const input = { proposal: 'HE 35/2010', language: 'swe' } as const;
    const outline = await runToolContract(getGovernmentProposalTool, { ...input, part: '' });
    expectTextParity(outline);
    expect(outline.structuredContent).toMatchObject({
      result: {
        status: 'outline',
        number: 'HE 35/2010',
        uri,
        title: 'Förslag',
        date: '2010-03-15',
        ministry: 'Ministeriet',
        state: 'in_review',
        affected_statutes: [{ number: '55/2001', uri: law }],
        text_availability: 'xml',
        headings: [
          { selector: 'heading-1', heading: 'Motiv', characters: 20 },
          { selector: 'heading-2', heading: 'Detaljer', characters: 15 },
          { selector: 'heading-3', heading: 'Motiv', characters: 10 },
        ],
      },
    });
    for (const part of ['heading-2', 'Detaljer']) {
      const selected = await runToolContract(getGovernmentProposalTool, { ...input, part });
      expectTextParity(selected);
      expect(selected.structuredContent).toMatchObject({
        result: {
          status: 'part',
          selector: 'heading-2',
          heading: 'Detaljer',
          text: '(1) Detaljer\n\nText 😀.',
        },
      });
    }
    const ambiguous = await runToolContract(getGovernmentProposalTool, { ...input, part: 'Motiv' });
    expectTextParity(ambiguous);
    expect(ambiguous.structuredContent).toMatchObject({
      result: {
        status: 'ambiguous',
        candidates: [{ selector: 'heading-1' }, { selector: 'heading-3' }],
      },
    });
    const missing = await runToolContract(getGovernmentProposalTool, { ...input, part: 'okänd' });
    expectTextParity(missing);
    expect(missing.structuredContent).toMatchObject({
      result: {
        status: 'part_not_found',
        guidance: expect.stringContaining('Omit part to get the outline'),
      },
    });
    expect(http.calls).toHaveLength(1);
  });

  it('describes numbered and unnumbered nested headings in outlines and ambiguous candidates', async () => {
    const uri = `${proposalRoot}/2025/199/fin@`;
    const body =
      '<mainBody><hcontainer name="rationale"><heading>Skäl</heading><content><tblock><num>2</num><heading>Motiv</heading><tblock><heading>Bakgrund</heading><tblock><num>2.1.1</num><heading>Motiv</heading><p>Text.</p></tblock></tblock></tblock></content></hcontainer></mainBody>';
    http.route({ match: base + uri, respond: new Response(expression(uri, body)) });
    const proposal = 'HE 199/2025';
    const outline = await runToolContract(getGovernmentProposalTool, { proposal });
    expectTextParity(outline);
    const result = getGovernmentProposalTool.output.parse(outline.structuredContent).result;
    if (result.status !== 'outline') throw new Error('Expected an outline');
    expect(result.headings).toMatchObject([
      { selector: 'heading-1', heading: 'Skäl', level: 1 },
      { selector: 'heading-2', heading: 'Motiv', num: '2', level: 1 },
      { selector: 'heading-3', heading: 'Bakgrund', level: 2 },
      { selector: 'heading-4', heading: 'Motiv', num: '2.1.1', level: 3 },
    ]);
    expect(result.headings[2]?.num).toBeUndefined();
    const ambiguous = await runToolContract(getGovernmentProposalTool, { proposal, part: 'Motiv' });
    expectTextParity(ambiguous);
    expect(ambiguous.structuredContent).toMatchObject({
      result: {
        status: 'ambiguous',
        candidates: [
          { selector: 'heading-2', num: '2', level: 1 },
          { selector: 'heading-4', num: '2.1.1', level: 3 },
        ],
      },
    });
    expect(http.calls).toHaveLength(1);
  });

  it('distinguishes PDF-only proposals, unidentified bodies, and missing expressions', async () => {
    const pdf = `${proposalRoot}/1999/52/fin@`;
    const unknown = `${proposalRoot}/1999/53/fin@`;
    const missing = `${proposalRoot}/1999/54/fin@`;
    http.route(
      {
        match: base + pdf,
        respond: new Response(
          expression(
            pdf,
            '<preface><docTitle>Vanha esitys</docTitle></preface><mainBody><componentRef src="main.pdf"/></mainBody>',
            { format: 'pdf' },
          ),
        ),
      },
      { match: base + unknown, respond: new Response(expression(unknown, '<mainBody/>')) },
      { match: base + missing, respond: new Response(null, { status: 404 }) },
      { match: `${base}${unknown}/main.pdf`, respond: new Response(null, { status: 404 }) },
    );
    const results = await Promise.all(
      ['52/1999', '53/1999', '54/1999'].map((proposal) =>
        runToolContract(getGovernmentProposalTool, { proposal, part: 'heading-1' }),
      ),
    );
    for (const run of results) expectTextParity(run);
    expect(
      results.map((run) => getGovernmentProposalTool.output.parse(run.structuredContent).result),
    ).toMatchObject([
      {
        status: 'pdf_only',
        text_availability: 'pdf_only',
        title: 'Vanha esitys',
        url: `${base + pdf}/main.pdf`,
        notice: 'Finlex supplies this proposal as a PDF.',
      },
      {
        status: 'text_unavailable',
        text_availability: 'unknown',
        notice: expect.stringContaining('did not supply an identifiable text or PDF'),
      },
      {
        status: 'not_found',
        found: false,
        guidance: expect.stringContaining('filaw_search_government_proposals'),
      },
    ]);
    expect(http.calls).toHaveLength(4);
  });

  it('exposes the invalid HE number recovery on both response surfaces', async () => {
    const invalid = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE ilman numeroa',
    });
    const hint = 'Supply a number and year, such as HE 157/2000 or RP 157/2000 rd.';
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'invalid_proposal', recovery: { hint } } } },
    });
    expect(JSON.stringify(invalid.content)).toContain(hint);
    expect(http.calls).toHaveLength(0);
  });
});
