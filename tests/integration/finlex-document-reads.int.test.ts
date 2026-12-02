/**
 * @fileoverview Decision and government proposal read contracts over Finlex XML.
 * @module tests/integration/finlex-document-reads.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import {
  base,
  courtRoot,
  expectTextParity,
  expression,
  proposalRoot,
  stubFinlex,
} from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex>;
beforeEach(() => {
  http = stubFinlex();
});
afterEach(() => http.restore());

describe('Decision reads', () => {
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

  it('validates the batch limit and exposes unsupported collection recovery', async () => {
    const selector = 'unknown citation';
    const full = await runToolContract(getDecisionTool, { decisions: Array(10).fill(selector) });
    expectTextParity(full);
    expect(getDecisionTool.output.parse(full.structuredContent).decisions).toHaveLength(10);
    for (const decisions of [[], Array(11).fill(selector)]) {
      const invalid = await runToolContract(getDecisionTool, { decisions });
      expect(invalid).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
      });
      expect(JSON.stringify(invalid.content)).toContain('decisions');
    }
    const invalid = await runToolContract(getDecisionTool, {
      decisions: [{ court: 'KKO', type: 'summary_archive', year: 2000, number: '1' }],
    });
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          data: {
            reason: 'unsupported_decision_type',
            recovery: {
              hint: 'Use KHO for summary_archive or select precedent or other_decision.',
            },
          },
        },
      },
    });
    expect(JSON.stringify(invalid.content)).toContain(
      'Use KHO for summary_archive or select precedent or other_decision.',
    );
    expect(http.calls).toHaveLength(0);
  });
});

describe('Government proposal reads', () => {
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
    expect(http.calls).toHaveLength(3);
  });

  it('exposes the invalid HE number recovery on both response surfaces', async () => {
    const invalid = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE ilman numeroa',
    });
    const hint = 'Supply the proposal number in HE 157/2000 form.';
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'invalid_proposal', recovery: { hint } } } },
    });
    expect(JSON.stringify(invalid.content)).toContain(hint);
    expect(http.calls).toHaveLength(0);
  });
});
