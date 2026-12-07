/** @fileoverview Temporal evidence regressions through the provision tool contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';

const earliest = '20230001';
const intervening = '20240010';
const latest = '20240011';
const section = 'chp_1__sec_1';
const moment = `${section}__subsec_1`;
const item = `${moment}__para_1`;
const terms = { earlier: 'Earlier heading.', adopted: 'Adopted heading.' };

let http: ReturnType<typeof stubFinlex> | undefined;
afterEach(() => http?.restore());

function versioned(path: string, label?: string) {
  return label ? `${path}v${label}` : path;
}

function wording(
  text: string,
  {
    sectionLabel,
    momentLabel,
    itemLabel,
    heading,
  }: {
    sectionLabel?: string;
    momentLabel?: string;
    itemLabel?: string;
    heading?: string;
  } = {},
) {
  return `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${versioned(section, sectionLabel)}"><num>1 §</num><heading>${heading ?? terms.earlier}</heading>
      <subsection eId="${versioned(moment, momentLabel)}">
        <paragraph eId="${versioned(item, itemLabel)}"><num>1)</num><content><p>${text}</p></content></paragraph>
      </subsection>
    </section></chapter></body>`;
}

function scenario(
  number: number,
  versions: Record<string, string | undefined>,
  dates: Record<string, string>,
  extraRoutes: Parameters<typeof stubFinlex>[0] = [],
  language: 'fin' | 'swe' = 'fin',
) {
  const work = `/akn/fi/act/statute-consolidated/2001/${number}`;
  const uri = (label: string) => `${work}/${language}@${label}`;
  const counterpart = language === 'fin' ? 'swe' : 'fin';
  const expressionAt = (label: string, body: string) =>
    new Response(
      expression(uri(label), body, {
        meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2001-01-01"/></finlex:inForce>
      <finlex:amendedBy>${Object.entries(dates)
        .map(
          ([key, date]) => `<finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/${key.slice(0, 4)}/${Number(key.slice(4))}"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="${date}"/></finlex:inForce>
      </finlex:statuteReference>`,
        )
        .join('')}</finlex:amendedBy>
      </proprietary>`,
      }),
    );
  const adopted = versions[latest];
  if (!adopted) throw new Error('Fixture requires a latest expression.');
  http = stubFinlex([
    { match: base + uri('latest'), respond: expressionAt(latest, adopted) },
    { match: `${base}${work}/${counterpart}@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: `${base}${work}/${counterpart}@${latest}`,
      respond: new Response(null, { status: 404 }),
    },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(Object.keys(versions).map((label) => ({ akn_uri: uri(label) }))),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2001/${number}/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    { match: /\/main\.pdf$/, respond: new Response(null, { status: 404 }) },
    ...Object.entries(versions).map(([label, body]) => ({
      match: base + uri(label),
      respond: body ? expressionAt(label, body) : new Response(null, { status: 404 }),
    })),
    ...extraRoutes,
  ]);
  return { statute: `${number}/2001`, uri };
}

it('combines an older parent with an independently effective nested child', async () => {
  const { statute, uri } = scenario(
    191,
    {
      [earliest]: wording('Older item.'),
      [latest]: wording('Effective item.', {
        sectionLabel: intervening,
        itemLabel: latest,
        heading: terms.adopted,
      }),
    },
    { [earliest]: '2023-01-01', [intervening]: '2026-01-01', [latest]: '2025-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-06-01',
    provisions: ['1:1', '1:1'],
  });
  expectTextParity(run);
  const results = filawGetProvision.output.parse(run.structuredContent).provisions;
  expect(results?.[0]).toMatchObject({
    status: 'not_yet_in_force',
    predecessor: 'established',
    in_force_wording: expect.stringMatching(/Earlier heading\.[\s\S]*Effective item\./),
    evidence: expect.arrayContaining([
      expect.objectContaining({ path: item, expression_uri: uri(latest), label: latest }),
    ]),
  });
  expect(results?.[0]?.in_force_wording).not.toContain('Older item.');
  expect(results?.[1]).toEqual(results?.[0]);
  expect(http?.calls.filter(({ request }) => request.url === base + uri(earliest))).toHaveLength(1);
});

it('compares visible reference wording while retaining the returned destinations', async () => {
  const { statute } = scenario(
    197,
    {
      [earliest]: wording('Read <ref href="/akn/fi/act/statute/2023/380">section 3</ref>.'),
      [latest]: wording(
        'Read <ref href="/akn/fi/act/statute-consolidated/2023/380#sec_3">section 3</ref>.',
      ),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'found',
        in_force_wording: expect.stringContaining('statute-consolidated/2023/380#sec_3'),
      },
    ],
  });
});

it('leaves an unmarked structural change unresolved when the visible wording is identical', async () => {
  const { statute } = scenario(
    204,
    { [earliest]: wording('Same wording.'), [latest]: wording('<span>Same wording.</span>') },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({ reason: 'missing_commencement' }),
        ]),
      },
    ],
  });
});

it.each([
  [198, '2 luvun 1 §', 'found', 'fin'],
  [199, '1 luvun 1 §', 'unresolved', 'fin'],
  [200, '2–4 luvun määräykset', 'unresolved', 'fin'],
  [203, '2 luvun 1 § ja kilpailulain 3 luvun 2 §', 'unresolved', 'fin'],
  [205, '2 luvun 1 §', 'found', 'swe'],
  [211, '1 luvun 2 §', 'found', 'fin'],
  [212, '1 luku', 'unresolved', 'fin'],
  [
    216,
    '1 luvun 2 §',
    'unresolved',
    'fin',
    '<hcontainer name="statuteProvisionsWrapper"><chapter><num>1 luku</num><section><num>1 §</num></section></chapter></hcontainer>',
  ],
  [
    217,
    '1 luvun 2 §',
    'unresolved',
    'fin',
    '<chapter><num>1 luku</num><section><num>1 §</num></section></chapter>',
  ],
  [218, '1 luvun 2 §', 'unresolved', 'fin', '', '2'],
  [219, '1 luvun 2 §, sellaisena kuin se on sekä 1 §', 'unresolved', 'fin'],
  [
    215,
    '1 luvun 2 §, sellaisena kuin se on laissa (<affectedDocument href="/akn/fi/act/statute/1967/621">621/67</affectedDocument>)',
    'found',
    'fin',
  ],
] as const)(
  'checks the scope of an enacted competing amendment for %s',
  async (number, repealed, status, language, extraBody = '', printedSection: string = '1') => {
    const amendment = `2022${String(number).padStart(4, '0')}`;
    const act = `/akn/fi/act/statute/2022/${number}/fin@`;
    const { statute } = scenario(
      number,
      {
        [earliest]: wording('Earlier wording.').replace(
          '<num>1 §</num>',
          `<num>${printedSection} §</num>`,
        ),
        [latest]: wording('Effective wording.', { sectionLabel: latest }).replace(
          '<num>1 §</num>',
          `<num>${printedSection} §</num>`,
        ),
      },
      { [earliest]: '2023-01-01', [amendment]: '2025-06-01', [latest]: '2025-01-01' },
      [
        {
          match: base + act,
          respond: new Response(
            expression(
              act,
              `<preamble><formula name="enactingClause"><blockContainer><block name="repeals"><i>kumotaan</i> ${repealed}, sekä</block></blockContainer><blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 1 § seuraavasti:</block></blockContainer></formula></preamble>
        <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num><content><p>Other wording.</p></content></section></chapter></hcontainer>${extraBody}</body>`,
            ),
          ),
        },
      ],
      language,
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      language,
      asof: '2025-07-01',
      provisions: [`1:${printedSection}`, `1:${printedSection}`],
    });
    expectTextParity(run);
    const expected =
      status === 'found'
        ? { status, in_force_wording: expect.stringContaining('Effective wording.') }
        : {
            status,
            unresolved: [{ path: section, reason: 'conflicting_effect' }],
            evidence: [
              expect.objectContaining({ label: latest, effective_from: '2025-01-01' }),
              expect.objectContaining({ label: amendment, effective_from: '2025-06-01' }),
            ],
          };
    expect(run.structuredContent).toMatchObject({ provisions: [expected, expected] });
    expect(http?.calls.filter(({ request }) => request.url === base + act)).toHaveLength(1);
  },
);

it.each([
  [213, '213', 'found'],
  [214, '999', 'unresolved'],
] as const)(
  'checks the linked target and historic wording in an enacted clause for %s',
  async (number, affected, status) => {
    const amendment = `2022${String(number).padStart(4, '0')}`;
    const act = `/akn/fi/act/statute/2022/${number}/fin@`;
    const { statute } = scenario(
      number,
      {
        [earliest]: wording('Earlier wording.'),
        [latest]: wording('Effective wording.', { sectionLabel: latest }),
      },
      { [earliest]: '2023-01-01', [amendment]: '2025-06-01', [latest]: '2025-01-01' },
      [
        {
          match: base + act,
          respond: new Response(
            expression(
              act,
              `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 2001 annetun lain (<affectedDocument href="/akn/fi/act/statute/2001/${affected}">${affected}/2001</affectedDocument>) 48 luvun 1 §:n 3 momentti ja 6 §:n 1 momentin 1 kohta,</block><block name="substitutions-originals">sellaisina kuin ne ovat, 1 §:n 3 momentti laissa 1095/1996, seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>48 luku</num><section><num>1 §</num><hcontainer name="omission"/><subsection><content><p>Third subsection.</p></content></subsection></section><section><num>6 §</num><subsection><paragraph><num>1)</num><content><p>First item.</p></content></paragraph></subsection></section></chapter></hcontainer></body>`,
            ),
          ),
        },
      ],
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-07-01',
      provisions: ['1:1'],
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({ provisions: [{ status }] });
  },
);

it('emits identical dated wording only as in-force wording', async () => {
  const { statute } = scenario(
    210,
    {
      [earliest]: wording('Earlier wording.'),
      [latest]: wording('Effective wording.', { sectionLabel: latest }),
    },
    { [earliest]: '2023-01-01', [latest]: '2025-01-01' },
  );
  for (const asof of ['2025-07-01', undefined]) {
    const run = await runToolContract(filawGetProvision, { statute, asof, provisions: ['1:1'] });
    expectTextParity(run);
    const [row] = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(row).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('Effective wording.'),
    });
    expect(row?.markdown).toBeUndefined();
    expect(row?.snapshot_wording).toBeUndefined();
  }
});

it.each([400, 403, 404, 422, 429, 500, 'bot-check', 'malformed', 'wrong-language'] as const)(
  'preserves the unresolved result when optional enacted scope returns %s',
  async (failure) => {
    const number =
      (typeof failure === 'number'
        ? failure
        : { 'bot-check': 601, malformed: 602, 'wrong-language': 603 }[failure]) + 1000;
    const amendment = `2022${String(number).padStart(4, '0')}`;
    const act = `/akn/fi/act/statute/2022/${number}/fin@`;
    const { statute } = scenario(
      number,
      {
        [earliest]: wording('Earlier wording.'),
        [latest]: wording('Effective wording.', { sectionLabel: latest }),
      },
      { [earliest]: '2023-01-01', [amendment]: '2025-06-01', [latest]: '2025-01-01' },
      [
        {
          match: base + act,
          respond: () =>
            typeof failure === 'number'
              ? new Response(null, { status: failure })
              : new Response(
                  failure === 'bot-check'
                    ? '<html>Verification required</html>'
                    : failure === 'malformed'
                      ? '<not-a-document>'
                      : expression(act.replace('/fin@', '/swe@'), '<body/>'),
                ),
        },
      ],
    );
    const result = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-07-01',
      provisions: ['1:1', '1:1'],
    });
    expectTextParity(result);
    const expected = {
      status: 'unresolved',
      unresolved: [{ path: section, reason: 'conflicting_effect' }],
    };
    expect(result.structuredContent).toMatchObject({ provisions: [expected, expected] });
  },
);

it('resolves side-by-side snapshot versions through provisions and chapter wording', async () => {
  const variants = [
    wording('Adopted item.', {
      sectionLabel: latest,
      momentLabel: latest,
      itemLabel: latest,
    }).replace(
      '</subsection>',
      `<paragraph eId="${moment}__para_3v${latest}"><num>3)</num><content><p>Pending third item.</p></content></paragraph><paragraph eId="${moment}__para_4v${latest}"><content><p>Closing clause.</p></content></paragraph></subsection>`,
    ),
    wording('Current item.', {
      sectionLabel: earliest,
      momentLabel: earliest,
      itemLabel: earliest,
    }).replace(
      '</subsection>',
      `<paragraph eId="${moment}__para_2v${earliest}"><num>2)</num><content><p>Old second item.</p></content></paragraph><paragraph eId="${moment}__para_3v${earliest}"><content><p>Closing clause.</p></content></paragraph></subsection>`,
    ),
  ].map((body) => /<section[\s\S]+<\/section>/.exec(body)?.[0]);
  const chapterRule =
    '<crossHeading>Cross-heading.</crossHeading><hcontainer><content><p>Chapter-only rule.</p></content></hcontainer>';
  const { statute } = scenario(
    201,
    {
      [earliest]: `<body><chapter eId="chp_1"><num>1 luku</num>${variants[1]}${chapterRule}</chapter></body>`,
      [latest]: `<body><chapter eId="chp_1"><num>1 luku</num>${variants.join('')}${chapterRule}</chapter></body>`,
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  for (const [asof, expected, pending] of [
    ['2025-12-31', 'Current item.', [latest]],
    ['2026-01-01', 'Adopted item.', undefined],
  ] as const) {
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof,
      provisions: [
        '1:1',
        { chapter: '1', section: '1', subsection: 1, item: 1 },
        { chapter: '1', section: '1', subsection: 1, item: 2 },
        { chapter: '1', section: '1', subsection: 1, item: 3 },
        { chapter: '1', section: '1', subsection: 1, item: 4 },
      ],
    });
    expectTextParity(run);
    const results = filawGetProvision.output.parse(run.structuredContent).provisions;
    for (const result of results?.slice(0, 2) ?? []) {
      expect(result).toMatchObject({
        status: 'found',
        in_force_wording: expect.stringContaining(expected),
      });
      expect(result.snapshot_variants?.map(({ label }) => label)).toEqual(pending);
    }
    expect(results?.[2]).toMatchObject(
      pending
        ? { status: 'found', in_force_wording: expect.stringContaining('Old second item.') }
        : { status: 'not_found' },
    );
    expect(results?.[3]).toMatchObject(
      pending
        ? {
            status: 'not_yet_in_force',
            predecessor: 'unresolved',
            unresolved: [{ path: `${moment}__para_3`, reason: 'ambiguous_element_identity' }],
            snapshot_wording: expect.stringContaining('Pending third item.'),
            evidence: expect.arrayContaining([
              expect.objectContaining({
                path: `${moment}__para_3`,
                label: latest,
                effective_from: '2026-01-01',
              }),
            ]),
          }
        : { status: 'found', in_force_wording: expect.stringContaining('Pending third item.') },
    );
    if (pending) {
      expect(results?.[3]?.in_force_wording).toBeUndefined();
      expect(results?.[3]?.evidence?.map(({ label }) => label)).toEqual([latest]);
    }
    expect(results?.[4]).toMatchObject({ status: 'not_found' });
    const chapter = await runToolContract(filawGetStatute, { statute, asof, part: '1' });
    expectTextParity(chapter);
    const rows = filawGetStatute.output.parse(chapter.structuredContent).chapters;
    expect(rows?.[0]?.wording).toBe('Cross-heading.\n\nChapter-only rule.');
    expect(rows?.[0]?.sections).toHaveLength(1);
    expect(rows?.[0]?.sections[0]?.wording).toContain(expected);
    expect(rows?.[0]?.sections[0]?.wording).toContain('Closing clause.');
  }
  const exact = await runToolContract(filawGetProvision, {
    statute,
    version: latest,
    provisions: ['1:1'],
  });
  expectTextParity(exact);
  expect(exact.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'found',
        snapshot_variants: [
          { label: latest, wording: expect.stringContaining('Adopted item.') },
          { label: earliest, wording: expect.stringContaining('Current item.') },
        ],
      },
    ],
  });
  const [exactResult] = filawGetProvision.output.parse(exact.structuredContent).provisions ?? [];
  expect(exactResult?.markdown).toBeUndefined();
});

it.each([
  ['tämä tieto on kuitenkin ilmoitettava lain voimaantulosta alkaen', 'found', 'in_force'],
  [
    'sopimukseen sovelletaan kuitenkin tämän lain voimaan tullessa voimassa olleita säännöksiä',
    'found',
    'in_force',
  ],
  ['tämä laki tulee kuitenkin voimaan erikseen säädettävänä ajankohtana', 'unresolved', 'unknown'],
  ['tämän lain voimaantulosta säädetään erikseen lailla', 'unresolved', 'unknown'],
  [
    'lagen träder dock i kraft vid en tidpunkt som bestäms genom förordning',
    'unresolved',
    'unknown',
  ],
] as const)('classifies the commencement scope of %s', async (text, status, amendmentStatus) => {
  const ids = ['tämä tieto', 'sopimukseen', 'tämä laki', 'tämän lain', 'lagen'];
  const number = 710 + ids.findIndex((prefix) => text.startsWith(prefix));
  const newest = wording('Adopted wording.', { sectionLabel: latest }).replace(
    '</body>',
    `<hcontainer name="entryIntoForce" eId="entryIntoForce_${latest}"><content><p>Tämä laki tulee voimaan 1.1.2025.</p><p>${text}.</p></content></hcontainer></body>`,
  );
  const { statute } = scenario(
    number,
    { [earliest]: wording('Earlier wording.'), [latest]: newest },
    { [earliest]: '2023-01-01', [latest]: '2025-01-01' },
  );
  const provision = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  const amendments = await runToolContract(filawListAmendments, { statute });
  expectTextParity(provision);
  expectTextParity(amendments);
  expect(provision.structuredContent).toMatchObject({
    provisions: [
      status === 'found'
        ? { status, in_force_wording: expect.stringContaining('Adopted wording.') }
        : {
            status,
            unresolved: [{ path: section, reason: 'staggered_or_conditional_commencement' }],
          },
    ],
  });
  expect(amendments.structuredContent).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({
        act: '11/2024',
        status: amendmentStatus,
        commencement: expect.stringContaining(text),
      }),
    ]),
  });
});

it('preserves partial composed wording with source numbering and reports each unresolved pair once', async () => {
  const numbered = wording('Proven first item.').replace(
    '</section>',
    `<subsection eId="${section}__subsec_2"><paragraph eId="${section}__subsec_2__para_1"><num>1)</num><content><p>Proven second item.</p></content></paragraph><paragraph eId="${section}__subsec_2__para_2v${latest}"><num>2)</num><content><p>Future item.</p></content></paragraph></subsection><subsection eId="${section}__subsec_3"><content><p>Duplicate A.</p></content></subsection><subsection eId="${section}__subsec_3"><content><p>Duplicate B.</p></content></subsection></section>`,
  );
  const { statute } = scenario(
    721,
    { [earliest]: numbered, [latest]: numbered },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  const row = filawGetProvision.output.parse(run.structuredContent).provisions?.[0];
  expect(row?.proven_wording).toMatch(/\(2\) 1\\\)[\s\S]*Proven second item/);
  expect(row?.unresolved?.filter(({ path }) => path === `${section}__subsec_3`)).toEqual([
    { path: `${section}__subsec_3`, reason: 'ambiguous_element_identity' },
  ]);
});

/** Same-path subsection variants and a variant section holding only its amended subsections. */
function subsectionVariants(adopted: boolean) {
  const moment = (path: string, text: string) =>
    `<subsection eId="${path}"><content><p>${text}</p></content></subsection>`;
  const sec = (number: number, label?: string) => versioned(`chp_1__sec_${number}`, label);
  return `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${sec(1)}"><num>1 §</num>${moment(`${sec(1)}__subsec_1`, 'First.')}${moment(`${sec(1)}__subsec_2`, 'Second.')}${moment(`${sec(1)}__subsec_3v${earliest}`, 'Current third.')}${adopted ? moment(`${sec(1)}__subsec_3v${latest}`, 'Adopted third.') : ''}</section>
    <section eId="${sec(2)}"><num>2 §</num>${moment(`${sec(2)}__subsec_1`, 'First.')}${moment(`${sec(2)}__subsec_2`, 'Second.')}${adopted ? moment(`${sec(2)}__subsec_3v${latest}`, 'Recorded third.') : ''}${moment(`${sec(2)}__subsec_3`, 'Plain third.')}</section>
    ${
      adopted
        ? `<section eId="${sec(3, latest)}"><num>3 §</num>${moment(`${sec(3, latest)}__subsec_1v${latest}`, 'Amended first.')}${moment(`${sec(3, latest)}__subsec_3v${latest}`, 'Amended third.')}</section>`
        : `<section eId="${sec(3)}"><num>3 §</num>${['first', 'second', 'third'].map((text, index) => moment(`${sec(3)}__subsec_${index + 1}`, `Old ${text}.`)).join('')}</section>`
    }
  </chapter></body>`;
}

function variantScenario(number: number) {
  return scenario(
    number,
    { [earliest]: subsectionVariants(false), [latest]: subsectionVariants(true) },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
}

it('labels exact consolidated subsections by their eId number', async () => {
  const { statute } = variantScenario(741);
  const exact = await runToolContract(filawGetProvision, {
    statute,
    version: latest,
    provisions: ['1:1', '1:2', '1:3'],
  });
  expectTextParity(exact);
  const wordings = filawGetProvision.output
    .parse(exact.structuredContent)
    .provisions?.map(({ snapshot_wording }) => snapshot_wording);
  expect(wordings).toEqual([
    '1 §\n\n(1) First.\n\n(2) Second.\n\n(3) Current third.\n\n(3) Adopted third.',
    '2 §\n\n(1) First.\n\n(2) Second.\n\n(3) Recorded third.\n\n(3) Plain third.',
    '3 §\n\n(1) Amended first.\n\n(3) Amended third.',
  ]);
});

it('labels dated consolidated subsection variants by their eId number', async () => {
  const { statute } = variantScenario(742);
  const address = (section: string, subsection: number) => ({ chapter: '1', section, subsection });
  const expected = {
    '2025-06-01': [
      {
        status: 'found',
        address: address('1', 3),
        in_force_wording: '(3) Current third.',
        snapshot_variants: [
          { label: latest, effective_from: '2026-01-01', wording: '(3) Adopted third.' },
        ],
      },
      {
        status: 'not_yet_in_force',
        address: address('3', 3),
        in_force_wording: '(3) Old third.',
        snapshot_wording: '(3) Amended third.',
      },
      { status: 'found', address: address('3', 2), in_force_wording: '(2) Old second.' },
    ],
    '2026-01-01': [
      { status: 'found', address: address('1', 3), in_force_wording: '(3) Adopted third.' },
      { status: 'found', address: address('3', 3), in_force_wording: '(3) Amended third.' },
      { status: 'not_found', guidance: expect.stringContaining('filaw_get_statute') },
    ],
  };
  for (const [asof, rows] of Object.entries(expected)) {
    const dated = await runToolContract(filawGetProvision, {
      statute,
      asof,
      provisions: ['1:1 3 mom.', '1:3 3 mom.', '1:3 2 mom.'],
    });
    expectTextParity(dated);
    expect(dated.structuredContent).toMatchObject({ provisions: rows });
  }
});

it('preserves chapter-specific text and evidence while omitting represented section copies', async () => {
  const body = wording('Section wording.', { sectionLabel: latest })
    .replace(
      '<num>1 luku</num>',
      '<num>1 luku</num><heading>Chapter heading</heading><intro><p>Chapter-only rule.</p></intro>',
    )
    .replace(
      '</chapter>',
      '<hcontainer><content><p>Nested chapter rule.</p></content></hcontainer></chapter>',
    );
  const { statute, uri } = scenario(722, { [latest]: body }, { [latest]: '2025-01-01' });
  const run = await runToolContract(filawGetStatute, { statute, version: latest, part: '1' });
  expectTextParity(run);
  const row = filawGetStatute.output.parse(run.structuredContent).chapters?.[0];
  expect(row).toMatchObject({
    heading: 'Chapter heading',
    wording: 'Chapter-only rule.\n\nNested chapter rule.',
    evidence: [{ path: 'chp_1', expression_uri: uri(latest) }],
    sections: [
      {
        address: { chapter: '1', section: '1' },
        wording: expect.stringContaining('Section wording.'),
        evidence: [expect.objectContaining({ path: section, label: latest })],
      },
    ],
  });
});

it.each([false, true])(
  'allows enacted-scope lookup to leave the pacer queue in a cold outline (429: %s)',
  async (rateLimited) => {
    const nativeTimeout = AbortSignal.timeout;
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      if (ms !== 6_000) return nativeTimeout(ms);
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      const queued = [
        '20240002',
        '20240003',
        '20240004',
        '20240005',
        '20240006',
        '20240007',
        '20240008',
        latest,
      ];
      const chapter2 = (current: boolean) =>
        queued
          .map(
            (label, i) =>
              `<section eId="chp_2__sec_${i + 1}v${current ? label : earliest}"><num>${i + 1} §</num><content><p>Section ${i + 1}.</p></content></section>`,
          )
          .join('');
      const body = (current: boolean) =>
        `<body><chapter eId="chp_2"><num>2 luku</num>${chapter2(current)}</chapter><chapter eId="chp_3"><num>3 luku</num><section eId="chp_3__sec_1v${earliest}"><num>1 §</num><content><p>Effective wording.</p></content></section></chapter></body>`;
      const actNumber = rateLimited ? 209 : 208;
      const act = `/akn/fi/act/statute/2022/${actNumber}/fin@`;
      let attempts = 0;
      const { statute } = scenario(
        rateLimited ? 724 : 723,
        {
          [earliest]: body(false),
          ...Object.fromEntries(queued.map((label) => [label, body(label === latest)])),
        },
        {
          [earliest]: '2025-01-01',
          [`20220${actNumber}`]: '2025-06-01',
          ...Object.fromEntries(queued.map((label) => [label, '2026-01-01'])),
        },
        [
          {
            match: base + act,
            respond: () =>
              ++attempts === 1 && rateLimited
                ? new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
                : new Response(
                    expression(
                      act,
                      '<preamble><formula name="enactingClause"><blockContainer><block name="substitutions"><i>muutetaan</i> 2 luvun 1 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num><content><p>Other wording.</p></content></section></chapter></hcontainer></body>',
                    ),
                  ),
          },
        ],
      );
      const asof = '2025-07-01';
      const outline = await runToolContract(filawGetStatute, { statute, asof });
      const chapter = await runToolContract(filawGetStatute, { statute, asof, part: '3' });
      const provision = await runToolContract(filawGetProvision, {
        statute,
        asof,
        provisions: ['3:1'],
      });
      for (const run of [outline, chapter, provision]) expectTextParity(run);
      expect(http?.calls.map(({ request }) => request.url)).toContain(base + act);
      for (const run of [outline, chapter]) {
        const row = filawGetStatute.output
          .parse(run.structuredContent)
          .chapters?.find(({ number }) => number === '3')?.sections[0];
        expect(row).toMatchObject({ state: 'effective', unresolved: [] });
      }
      expect(provision.structuredContent).toMatchObject({ provisions: [{ status: 'found' }] });
      expect(http?.calls.filter(({ request }) => request.url === base + act)).toHaveLength(
        rateLimited ? 2 : 1,
      );
    } finally {
      timeout.mockRestore();
    }
  },
);

it.each([
  [192, '2025-06-01'],
  [196, '2026-06-01'],
] as const)('leaves changed unmarked wording unresolved for %s on %s', async (number, asof) => {
  const { statute } = scenario(
    number,
    {
      [earliest]: wording('Earlier wording.'),
      [latest]: wording('Changed wording.'),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof,
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({
            path: expect.stringContaining(item),
            reason: 'missing_commencement',
          }),
        ]),
      },
    ],
  });
});

it('leaves identical paths with conflicting version markers unresolved', async () => {
  const first = wording('Current wording.', { sectionLabel: earliest });
  const collision = `<section eId="${section}v${latest}" finlex:originalVersion="@${earliest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 §</num><content>Other wording.</content></section>`;
  const { statute } = scenario(
    206,
    { [earliest]: first, [latest]: first.replace('</chapter>', `${collision}</chapter>`) },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: section, reason: 'ambiguous_element_identity' }],
      },
    ],
  });
});

it('preserves source order when interleaved section paths cannot be grouped', async () => {
  const second = 'chp_1__sec_2';
  const body = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${section}"><num>1 §</num><content>First wording.</content></section>
    <section eId="${second}"><num>2 §</num><content>Second wording.</content></section>
    <section eId="${section}"><num>1 §</num><content>Unresolved collision.</content></section>
  </chapter></body>`;
  const { statute } = scenario(207, { [latest]: body }, { [latest]: '2026-01-01' });
  const result = await runToolContract(filawGetStatute, { statute, version: latest });
  expectTextParity(result);
  const rows = filawGetStatute.output.parse(result.structuredContent).chapters?.[0]?.sections;
  expect(rows?.map(({ path }) => path)).toEqual([section, second, section]);
});

it('preserves conflict evidence when a listed competing expression cannot be retrieved', async () => {
  const { statute, uri } = scenario(
    193,
    {
      [earliest]: wording('Earlier wording.'),
      [intervening]: undefined,
      [latest]: wording('Adopted wording.', { sectionLabel: latest }),
    },
    { [earliest]: '2023-01-01', [intervening]: '2025-06-01', [latest]: '2025-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: section, reason: 'conflicting_effect' }],
        evidence: expect.arrayContaining([
          expect.objectContaining({ label: intervening, expression_uri: uri(intervening) }),
        ]),
      },
    ],
  });
});

it('does not infer a common floor over independently dated grandchildren', async () => {
  const { statute } = scenario(
    194,
    {
      [earliest]: wording('Earlier nested wording.', {
        sectionLabel: earliest,
        itemLabel: '20090001',
      }),
      [latest]: wording('Earlier nested wording.', { sectionLabel: latest, itemLabel: '20090001' }),
    },
    { '20090001': '2010-01-01', [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2020-01-01',
    provisions: [{ chapter: '1', section: '1', subsection: 1, item: 1 }],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      { status: 'found', in_force_wording: expect.stringContaining('Earlier nested wording.') },
    ],
  });
});

it('does not certify unmarked wording before the first served interval', async () => {
  const { statute } = scenario(
    195,
    { [earliest]: wording('Same wording.'), [latest]: wording('Same wording.') },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2005-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    first_served_version: earliest,
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({ reason: 'missing_predecessor' }),
        ]),
      },
    ],
  });
});

it('reports typed recovery with the evidence for a verified shared coverage floor', async () => {
  const { statute, uri } = scenario(
    290,
    {
      [earliest]: wording('Earliest wording.', { sectionLabel: earliest }),
      [latest]: wording('Latest wording.', { sectionLabel: latest }),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const result = await runToolContract(filawGetProvision, {
    statute,
    asof: '2005-01-01',
    provisions: ['1:1'],
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'before_earliest_served_wording',
          first_served_version: earliest,
          evidence: { effective_from: '2023-01-01', expression_uri: uri(earliest) },
          recovery: { hint: expect.stringContaining('later asof date') },
        },
      },
    },
  });
  expect(JSON.stringify(result.content)).toContain('later asof date');
});
