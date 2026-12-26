/** @fileoverview Temporal evidence regressions through the provision tool contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import {
  additionNoteTarget,
  elementPath,
  isSubsectionRepeal,
  logicalSiblings,
  nodePath,
  normalizeWording,
  repealedSubsectionNumber,
  repealNoticeTarget,
  versionGroup,
} from '@/services/finlex/statute-history.js';
import { statuteForce } from '@/services/finlex/statute-metadata.js';
import { desc, isPriorWordingNote, parseDocuments } from '@/services/finlex/xml.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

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
  [200, '2–4 luvun määräykset', 'found', 'fin'],
  [220, '1–4 luvun määräykset', 'unresolved', 'fin'],
  [221, '1 §', 'unresolved', 'fin'],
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
      unresolved: [{ path: section, reason: 'conflict_not_checked' }],
    };
    expect(result.structuredContent).toMatchObject({
      provisions: [expected, expected],
      notices: [expect.stringMatching(/1 competing amending act.*filaw_get_provision/i)],
    });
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
  const sectionNote =
    '<hcontainer name="noteAuthorial"><content><p>L:lla 11/2024 muutettu 1 § tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>';
  const chapterRule =
    '<crossHeading>Cross-heading.</crossHeading><hcontainer><content><p>Chapter-only rule.</p></content></hcontainer>';
  const { statute } = scenario(
    201,
    {
      [earliest]: `<body><chapter eId="chp_1"><num>1 luku</num>${variants[1]}${chapterRule}</chapter></body>`,
      [latest]: `<body><chapter eId="chp_1"><num>1 luku</num>${variants.join(sectionNote)}${chapterRule}</chapter></body>`,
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
    expect(rows?.[0]?.sections?.[0]?.wording).toContain(expected);
    expect(rows?.[0]?.sections?.[0]?.wording).toContain('Closing clause.');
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
  const priorNote =
    '<hcontainer name="noteAuthorial"><content><p>L:lla 11/2024 muutettu 3 momentti tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>';
  const sec = (number: number, label?: string) => versioned(`chp_1__sec_${number}`, label);
  return `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${sec(1)}"><num>1 §</num>${moment(`${sec(1)}__subsec_1`, 'First.')}${moment(`${sec(1)}__subsec_2`, 'Second.')}${adopted ? `${moment(`${sec(1)}__subsec_3v${latest}`, 'Adopted third.')}${priorNote}` : ''}${moment(`${sec(1)}__subsec_3v${earliest}`, 'Current third.')}</section>
    <section eId="${sec(2)}"><num>2 §</num>${moment(`${sec(2)}__subsec_1`, 'First.')}${moment(`${sec(2)}__subsec_2`, 'Second.')}${adopted ? `${moment(`${sec(2)}__subsec_3v${latest}`, 'Recorded third.')}${priorNote}` : ''}${moment(`${sec(2)}__subsec_3`, 'Plain third.')}</section>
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
  const note = 'L:lla 11/2024 muutettu 3 momentti tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:';
  const wordings = filawGetProvision.output
    .parse(exact.structuredContent)
    .provisions?.map(({ snapshot_wording }) => snapshot_wording);
  expect(wordings).toEqual([
    `1 §\n\n(1) First.\n\n(2) Second.\n\n(3) Adopted third.\n\n${note}\n\n(3) Current third.`,
    `2 §\n\n(1) First.\n\n(2) Second.\n\n(3) Recorded third.\n\n${note}\n\n(3) Plain third.`,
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
          .chapters?.find(({ number }) => number === '3')?.sections?.[0];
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

it('recognizes Swedish sole-subsection section repeals post-repeal, pre-repeal, and in statute outlines without affecting sibling subsections', async () => {
  const preLabel = '20250950';
  const repealLabel = '20251390';
  const work = '/akn/fi/act/statute-consolidated/2001/555';
  const uri = (label: string) => `${work}/swe@${label}`;
  const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:isInForce value="true"/>
    <finlex:inForce><finlex:dateEntryIntoForce date="2001-06-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2025/950">950/2025</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2025-11-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2025/1390">1390/2025</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce>
      </finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;
  const olderBody = `<body><chapter eId="chp_7"><num>7 kap.</num>
    <section eId="chp_7__sec_1"><num>1 §</num>
      <subsection eId="chp_7__sec_1__subsec_1"><content><p>Tidigare lydelse av 1 §.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_2a"><num>2 a §</num>
      <subsection eId="chp_7__sec_2a__subsec_1"><content><p>Tidigare 2 a §.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_3"><num>3 §</num>
      <subsection eId="chp_7__sec_3__subsec_1"><content><p>Första momentet.</p></content></subsection>
      <subsection eId="chp_7__sec_3__subsec_2"><content><p>Andra momentet består.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_4"><num>4 §</num>
      <subsection eId="chp_7__sec_4__subsec_1"><content><p>Enda momentet.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_5"><num>5 §</num>
      <subsection eId="chp_7__sec_5__subsec_1"><content><p>Gällande 5 §.</p></content></subsection>
    </section>
  </chapter></body>`;
  const newerBody = `<body><chapter eId="chp_7"><num>7 kap.</num>
    <section eId="chp_7__sec_1v${repealLabel}" finlex:originalVersion="@${repealLabel}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 §</num>
      <subsection eId="chp_7__sec_1v${repealLabel}__subsec_1v${repealLabel}"><content><p>1 § har upphävts genom L <ref href="#entryIntoForce_${repealLabel}">22.12.2025/1390</ref>.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_2av${repealLabel}" finlex:originalVersion="@${repealLabel}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2 a §</num>
      <subsection eId="chp_7__sec_2av${repealLabel}__subsec_1v${repealLabel}"><content><p>2 a § har upphävts genom L <ref href="#entryIntoForce_${repealLabel}">22.12.2025/1390</ref>.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_3"><num>3 §</num>
      <subsection eId="chp_7__sec_3__subsec_1v${repealLabel}" finlex:originalVersion="@${repealLabel}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>1 mom. har upphävts genom L <ref href="#entryIntoForce_${repealLabel}">22.12.2025/1390</ref>.</p></content></subsection>
      <subsection eId="chp_7__sec_3__subsec_2"><content><p>Andra momentet består.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_4"><num>4 §</num>
      <subsection eId="chp_7__sec_4__subsec_1v${repealLabel}" finlex:originalVersion="@${repealLabel}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>1 mom. har upphävts genom L <ref href="#entryIntoForce_${repealLabel}">22.12.2025/1390</ref>.</p></content></subsection>
    </section>
    <section eId="chp_7__sec_5v${repealLabel}" finlex:originalVersion="@${repealLabel}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>5 §</num>
      <subsection eId="chp_7__sec_5v${repealLabel}__subsec_1v${repealLabel}"><content><p>9 § har upphävts genom L <ref href="#entryIntoForce_${repealLabel}">22.12.2025/1390</ref>.</p></content></subsection>
    </section>
  </chapter></body>`;

  http = stubFinlex([
    {
      match: base + uri('latest'),
      respond: () => new Response(expression(uri(repealLabel), newerBody, { meta })),
    },
    {
      match: base + uri(repealLabel),
      respond: () => new Response(expression(uri(repealLabel), newerBody, { meta })),
    },
    {
      match: base + uri(preLabel),
      respond: () => new Response(expression(uri(preLabel), olderBody, { meta })),
    },
    { match: `${base}${work}/fin@latest`, respond: new Response(null, { status: 404 }) },
    { match: `${base}${work}/fin@${repealLabel}`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: uri(preLabel) }, { akn_uri: uri(repealLabel) }]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2001/555/swe@`,
      respond: new Response(null, { status: 404 }),
    },
  ]);

  const post = await runToolContract(filawGetProvision, {
    statute: '555/2001',
    language: 'swe',
    asof: '2026-01-01',
    provisions: ['7:1', '7:1 1 mom.', '7:2a', '7:3', '7:3 1 mom.', '7:4', '7:5'],
  });
  expectTextParity(post);
  const postRows = filawGetProvision.output.parse(post.structuredContent).provisions ?? [];
  expect(postRows.map(({ status }) => status)).toEqual([
    'repealed',
    'repealed',
    'repealed',
    'found',
    'repealed',
    'found',
    'found',
  ]);
  expect(postRows[0]?.evidence?.[0]).toMatchObject({
    act: '1390/2025',
    effective_from: '2026-01-01',
  });
  expect(postRows[3]?.in_force_wording).toContain('Andra momentet består.');

  const pre = await runToolContract(filawGetProvision, {
    statute: '555/2001',
    language: 'swe',
    asof: '2025-12-31',
    provisions: ['7:1', '7:1 1 mom.', '7:2a', '7:3 1 mom.'],
  });
  expectTextParity(pre);
  const preRows = filawGetProvision.output.parse(pre.structuredContent).provisions ?? [];
  expect(preRows.map(({ status }) => status)).toEqual(['found', 'found', 'found', 'found']);
  expect(preRows[0]).toMatchObject({
    in_force_wording: expect.stringContaining('Tidigare lydelse av 1 §.'),
    evidence: expect.arrayContaining([
      expect.objectContaining({ act: '1390/2025', effective_from: '2026-01-01' }),
    ]),
  });
  expect(preRows[2]?.in_force_wording).toContain('Tidigare 2 a §.');
  expect(preRows[3]?.in_force_wording).toContain('Första momentet.');

  const exact = await runToolContract(filawGetProvision, {
    statute: '555/2001',
    language: 'swe',
    version: repealLabel,
    provisions: ['7:1', '7:1 1 mom.'],
  });
  expectTextParity(exact);
  expect(exact.structuredContent).toMatchObject({
    provisions: [{ status: 'repealed' }, { status: 'repealed' }],
  });

  for (const part of [undefined, '7 kap.']) {
    const stat = await runToolContract(filawGetStatute, {
      statute: '555/2001',
      language: 'swe',
      asof: '2026-01-01',
      ...(part && { part }),
    });
    expectTextParity(stat);
    const sections =
      filawGetStatute.output.parse(stat.structuredContent).chapters?.[0]?.sections ?? [];
    expect(sections.find(({ path }) => path === 'chp_7__sec_1')?.state).toBe('repealed');
    expect(sections.find(({ path }) => path === 'chp_7__sec_2a')?.state).toBe('repealed');
    expect(sections.find(({ path }) => path === 'chp_7__sec_3')?.state).toBe('effective');
    expect(sections.find(({ path }) => path === 'chp_7__sec_4')?.state).toBe('effective');
    expect(sections.find(({ path }) => path === 'chp_7__sec_5')?.state).toBe('effective');
  }
});

it('resolves Finnish and Swedish subsection repeals and corroborated entryIntoForce links without extra fetches', async () => {
  const prev = '20230108';
  const cur = '20240896';

  function climateFixture(
    number: number,
    language: 'fin' | 'swe',
    {
      subsecAttrs = `eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${prev}"`,
      notice = language === 'fin'
        ? `<i>5 momentti on kumottu L:lla <ref href="#entryIntoForce_${cur}">19.12.2024/896</ref>.</i>`
        : `5 mom. har upphävts genom L <ref href="#entryIntoForce_${cur}">19.12.2024/896</ref>.`,
      note = 'kum. 14 a §; muutt. 3 ja 21 b §:ää',
      includeAmendmentRow = true,
      includeBlock = true,
      olderAlreadyRepealed = false,
    } = {},
  ) {
    const work = `/akn/fi/act/statute-consolidated/2022/${number}`;
    const uri = (label: string) => `${work}/${language}@${label}`;
    const other = language === 'fin' ? 'swe' : 'fin';
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2022-07-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2023/108">108/2023</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2023-03-01"/></finlex:inForce>
          <finlex:noteEditorial>lis. 14 a § ja 4 a luku</finlex:noteEditorial>
        </finlex:statuteReference>
        ${
          includeAmendmentRow
            ? `<finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2024/896">896/2024</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
          ${note !== undefined ? `<finlex:noteEditorial>${note}</finlex:noteEditorial>` : ''}
        </finlex:statuteReference>`
            : ''
        }
      </finlex:amendedBy>
    </proprietary>`;
    const olderSub5 = olderAlreadyRepealed
      ? `<subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${prev}"><content><p>${notice}</p></content></subsection>`
      : `<subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${prev}"><content><p>Muutoksenhausta säädetään kuntalaissa.</p></content></subsection>`;
    const olderBody = `<body><chapter eId="chp_4av${prev}"><num>4 a ${language === 'fin' ? 'luku' : 'kap.'}</num>
      <section eId="chp_4av${prev}__sec_21bv${prev}" finlex:originalVersion="@${prev}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>21 b §</num><heading>Muutoksenhaku</heading>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_1v${prev}"><content><p>Ensimmäinen momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_2v${prev}"><content><p>Toinen momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_3v${prev}"><content><p>Kolmas momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_4v${prev}"><content><p>Neljäs momentti.</p></content></subsection>
        ${olderSub5}
      </section>
    </chapter></body>`;
    const newerBody = `<body><chapter eId="chp_4av${prev}"><num>4 a ${language === 'fin' ? 'luku' : 'kap.'}</num>
      <section eId="chp_4av${prev}__sec_21bv${prev}" finlex:originalVersion="@${prev}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>21 b §</num><heading>Muutoksenhaku</heading>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_1v${prev}"><content><p>Ensimmäinen momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_2v${prev}"><content><p>Toinen momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_3v${prev}"><content><p>Kolmas momentti.</p></content></subsection>
        <subsection eId="chp_4av${prev}__sec_21bv${prev}__subsec_4v${prev}"><content><p>Neljäs momentti.</p></content></subsection>
        <subsection ${subsecAttrs}><content><p>${notice}</p></content></subsection>
      </section>
    </chapter>
    ${
      includeBlock
        ? `<hcontainer name="entryIntoForce" eId="entryIntoForce_${cur}"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2025.</p></content></hcontainer>`
        : ''
    }
    </body>`;

    http = stubFinlex([
      {
        match: base + uri('latest'),
        respond: () => new Response(expression(uri(cur), newerBody, { meta })),
      },
      {
        match: base + uri(cur),
        respond: () => new Response(expression(uri(cur), newerBody, { meta })),
      },
      {
        match: base + uri(prev),
        respond: () => new Response(expression(uri(prev), olderBody, { meta })),
      },
      { match: `${base}${work}/${other}@latest`, respond: new Response(null, { status: 404 }) },
      { match: `${base}${work}/${other}@${cur}`, respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: uri(prev) }, { akn_uri: uri(cur) }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    ]);
    return { statute: `${number}/2022`, uri };
  }

  // 1. Finnish stale eId + corroborated #entryIntoForce_20240896 (0 extra fetches on post-repeal & exact)
  {
    const { statute, uri } = climateFixture(423, 'fin');
    const postSub = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(postSub);
    expect(filawGetProvision.output.parse(postSub.structuredContent).provisions?.[0]).toMatchObject(
      {
        status: 'repealed',
        evidence: [expect.objectContaining({ act: '896/2024', effective_from: '2025-01-01' })],
      },
    );
    expect(http?.calls.filter(({ request }) => request.url === base + uri(prev))).toHaveLength(0);

    const exact = await runToolContract(filawGetProvision, {
      statute,
      version: cur,
      provisions: ['21 b § 5 mom.', '21 b §'],
    });
    expectTextParity(exact);
    expect(exact.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'repealed',
          evidence: [expect.objectContaining({ act: '896/2024', effective_from: '2025-01-01' })],
        },
        { status: 'found', markdown: expect.stringContaining('Neljäs momentti.') },
      ],
    });
    expect(http?.calls.filter(({ request }) => request.url === base + uri(prev))).toHaveLength(0);

    const postWhole = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-01-08',
      provisions: ['21 b §'],
    });
    expectTextParity(postWhole);
    expect(postWhole.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'found',
          in_force_wording: expect.stringContaining('Neljäs momentti.'),
        },
      ],
    });

    const pre = await runToolContract(filawGetProvision, {
      statute,
      asof: '2023-06-07',
      provisions: ['21 b § 5 mom.', '21 b §'],
    });
    expectTextParity(pre);
    const preRows = filawGetProvision.output.parse(pre.structuredContent).provisions ?? [];
    expect(preRows[0]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('Muutoksenhausta säädetään kuntalaissa.'),
      evidence: expect.arrayContaining([
        expect.objectContaining({ act: '896/2024', effective_from: '2025-01-01' }),
        expect.objectContaining({ act: '108/2023', expression_uri: uri(prev) }),
      ]),
    });
    expect(preRows[1]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringMatching(
        /Neljäs momentti\.[\s\S]*Muutoksenhausta säädetään kuntalaissa\./,
      ),
    });
    http?.restore();
  }

  // 2. Swedish accurate eId subsection repeal (mom. and momentet)
  {
    const { statute } = climateFixture(424, 'swe', {
      subsecAttrs: `eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${cur}" finlex:originalVersion="@${cur}" xmlns:finlex="http://data.finlex.fi/schema/finlex"`,
    });
    const post = await runToolContract(filawGetProvision, {
      statute,
      language: 'swe',
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.', '21 b §'],
    });
    const pre = await runToolContract(filawGetProvision, {
      statute,
      language: 'swe',
      asof: '2023-06-07',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(post);
    expectTextParity(pre);
    expect(post.structuredContent).toMatchObject({
      provisions: [
        { status: 'repealed', evidence: [expect.objectContaining({ act: '896/2024' })] },
        { status: 'found' },
      ],
    });
    expect(pre.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'found',
          in_force_wording: expect.stringContaining('Muutoksenhausta säädetään kuntalaissa.'),
        },
      ],
    });
    http?.restore();
  }

  // 2b. Absent eId marker on subsection repeal + Swedish "momentet" phrasing
  {
    const { statute } = climateFixture(433, 'swe', {
      subsecAttrs: `eId="chp_4av${prev}__sec_21bv${prev}__subsec_5"`,
      notice: `5 momentet har upphävts genom L <ref href="#entryIntoForce_${cur}">19.12.2024/896</ref>.`,
    });
    const post = await runToolContract(filawGetProvision, {
      statute,
      language: 'swe',
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(post);
    expect(post.structuredContent).toMatchObject({
      provisions: [
        { status: 'repealed', evidence: [expect.objectContaining({ act: '896/2024' })] },
      ],
    });
    http?.restore();
  }

  // 3. Absent/uncertain noteEditorial corroborated via served snapshot < label on dated read (not on exact read)
  {
    const { statute, uri } = climateFixture(425, 'fin', { note: '' });
    const exact = await runToolContract(filawGetProvision, {
      statute,
      version: cur,
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(exact);
    expect(exact.structuredContent).toMatchObject({
      provisions: [
        { status: 'repealed', evidence: [expect.objectContaining({ act: '108/2023' })] },
      ],
    });
    expect(http?.calls.filter(({ request }) => request.url === base + uri(prev))).toHaveLength(0);

    const post = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(post);
    expect(post.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'repealed',
          evidence: [expect.objectContaining({ act: '896/2024', effective_from: '2025-01-01' })],
        },
      ],
    });
    expect(http?.calls.filter(({ request }) => request.url === base + uri(prev))).toHaveLength(1);
    http?.restore();
  }

  // 3b. Empty #entryIntoForce_ still resolves when explicit finlex:originalVersion & eId already match ref text
  {
    const { statute } = climateFixture(434, 'fin', {
      subsecAttrs: `eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${cur}" finlex:originalVersion="@${cur}" xmlns:finlex="http://data.finlex.fi/schema/finlex"`,
      notice:
        '<i>5 momentti on kumottu L:lla <ref href="#entryIntoForce_">19.12.2024/896</ref>.</i>',
    });
    const post = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(post);
    expect(post.structuredContent).toMatchObject({
      provisions: [
        { status: 'repealed', evidence: [expect.objectContaining({ act: '896/2024' })] },
      ],
    });
    http?.restore();
  }

  // 4. Uncorroborated / conflicting #entryIntoForce_* repeal links stay unresolved
  const failCases: [string, number, Parameters<typeof climateFixture>[2]][] = [
    ['missing amendment row', 426, { includeAmendmentRow: false }],
    ['missing commencement block', 427, { includeBlock: false }],
    ['nonmatching editorialScope', 428, { note: 'kum. 14 a §' }],
    [
      'conflicting finlex:originalVersion',
      429,
      {
        subsecAttrs: `eId="chp_4av${prev}__sec_21bv${prev}__subsec_5v${prev}" finlex:originalVersion="@${prev}" xmlns:finlex="http://data.finlex.fi/schema/finlex"`,
      },
    ],
    [
      'empty #entryIntoForce_',
      430,
      {
        notice:
          '<i>5 momentti on kumottu L:lla <ref href="#entryIntoForce_">19.12.2024/896</ref>.</i>',
      },
    ],
    [
      'mismatched ref citation',
      431,
      {
        notice: `<i>5 momentti on kumottu L:lla <ref href="#entryIntoForce_${cur}">19.12.2024/999</ref>.</i>`,
      },
    ],
    [
      'older snapshot already repealed with uncertain note',
      432,
      { note: '', olderAlreadyRepealed: true },
    ],
    [
      'multiple distinct #entryIntoForce_* refs',
      435,
      {
        notice: `<i>5 momentti on kumottu L:lla <ref href="#entryIntoForce_${cur}">19.12.2024/896</ref> ja <ref href="#entryIntoForce_${prev}">19.1.2023/108</ref>.</i>`,
      },
    ],
  ];
  for (const [label, num, opts] of failCases) {
    const { statute } = climateFixture(num, 'fin', opts);
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-01-08',
      provisions: ['21 b § 5 mom.'],
    });
    expectTextParity(run);
    expect(run.structuredContent, label).toMatchObject({
      provisions: [{ status: 'unresolved' }],
    });
    http?.restore();
  }
});

it('exports reusable subsection repeal helpers and keeps statuteForce shape backwards-compatible', () => {
  const [doc] = parseDocuments(
    expression(
      '/akn/fi/act/statute-consolidated/2022/423/fin@20240896',
      `<body><section eId="sec_1"><num>1 §</num>
        <subsection eId="sec_1__subsec_1"><content><p>1 momentti on kumottu L:lla 896/2024.</p></content></subsection>
        <subsection eId="sec_1__subsec_2"><content><p>5 mom. har upphävts genom L 896/2024.</p></content></subsection>
        <subsection><content><p>3 momentet har upphävts.</p></content></subsection>
        <hcontainer name="omission"/>
        <subsection><content><p>7 momentti on kumottu.</p></content></subsection>
        <subsection eId="sec_1__subsec_8"><content><p>8 momentti on kumottu.</p></content><paragraph><num>1)</num><content><p>Still operative.</p></content></paragraph></subsection>
      </section></body>`,
      {
        meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <finlex:isInForce value="false"/>
          <finlex:inForce><finlex:dateEntryIntoForce date="1971-01-01"/></finlex:inForce>
          <finlex:repealedBy><finlex:statuteReference>
            <finlex:ref href="/akn/fi/act/statute-consolidated/2001/55">55/2001</finlex:ref>
            <finlex:inForce><finlex:dateEntryIntoForce date="2001-06-01"/></finlex:inForce>
          </finlex:statuteReference></finlex:repealedBy>
        </proprietary>`,
      },
    ),
  );
  if (!doc) throw new Error('Expected parsed document');
  const subsecs = Array.from(doc.getElementsByTagNameNS('*', 'subsection'));
  expect(repealedSubsectionNumber(subsecs[0]!)).toBe(1);
  expect(isSubsectionRepeal(subsecs[0]!)).toBe(true);
  expect(repealedSubsectionNumber(subsecs[1]!)).toBe(5);
  expect(isSubsectionRepeal(subsecs[1]!)).toBe(false); // eId says 2, text says 5
  expect(isSubsectionRepeal(subsecs[1]!, 5)).toBe(true); // explicit expectedNumber overrides
  expect(repealedSubsectionNumber(subsecs[2]!)).toBe(3);
  expect(isSubsectionRepeal(subsecs[2]!)).toBe(true);
  expect(repealedSubsectionNumber(subsecs[3]!)).toBe(7);
  expect(isSubsectionRepeal(subsecs[3]!)).toBe(true); // unknown position after omission
  expect(isSubsectionRepeal(subsecs[3]!, 6)).toBe(false);
  expect(repealedSubsectionNumber(subsecs[4]!)).toBeUndefined(); // has sibling <paragraph>
  expect(isSubsectionRepeal(subsecs[4]!)).toBe(false);

  expect(statuteForce(doc)).toEqual({
    is_in_force: false,
    effective_from: '1971-01-01',
    effective_to: '2001-05-31',
    uncertainEnd: false,
  });
});

it.each<[string, (size: number) => string]>([
  ['leading whitespace before section notice', (n) => `${' '.repeat(n)}1 § on kumottu`],
  ['whitespace between digit and letter', (n) => `1${' '.repeat(n)}x`],
  ['long digit prefix before momentti', (n) => `${'1'.repeat(n)} momentti`],
  ['long digit prefix before kohta', (n) => `${'1'.repeat(n)} kohta`],
  ['whitespace before punkten', (n) => `1${' '.repeat(n)}punkten`],
  ['repeated section marker long line', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
  ['repeated CRLF whitespace', (n) => '  \r\n'.repeat(n / 4)],
])(
  'scans repeal notice text linearly for %s',
  (_, make) => expectLinearScan(make, repealNoticeTarget),
  0,
);

it('rejects unproven duplicate subsection eIds, preserves all interleaved siblings, and keeps proven alternatives intact', async () => {
  // 1. 55/2001 13:3 shape: versioned 3v20240942 + unversioned 3 with no note
  {
    const body = `<body><chapter eId="chp_13"><num>13 luku</num>
      <section eId="chp_13__sec_3"><num>3 §</num><heading>Luottamusvaltuutettu</heading>
        <subsection eId="chp_13__sec_3__subsec_1"><content><p>Ensimmäinen.</p></content></subsection>
        <subsection eId="chp_13__sec_3__subsec_2"><content><p>Toinen.</p></content></subsection>
        <subsection eId="chp_13__sec_3__subsec_3v${latest}" finlex:originalVersion="@${latest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Lisätty kolmas.</p></content></subsection>
        <subsection eId="chp_13__sec_3__subsec_3"><content><p>Alkuperäinen neljäs.</p></content></subsection>
      </section>
    </chapter></body>`;
    const { statute } = scenario(
      841,
      { [earliest]: body, [latest]: body },
      { [earliest]: '2023-01-01', [latest]: '2025-01-01' },
    );
    for (const selector of [{ asof: '2026-12-07' }, { version: latest }] as const) {
      const run = await runToolContract(filawGetProvision, {
        statute,
        ...selector,
        provisions: ['13:3', '13:3 2 mom.', '13:3 3 mom.', '13:3 4 mom.'],
      });
      expectTextParity(run);
      const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
      expect(rows[0]).toMatchObject({
        status: 'unresolved',
        unresolved: [{ path: 'chp_13__sec_3__subsec_3', reason: 'ambiguous_element_identity' }],
      });
      expect(rows[0]?.snapshot_wording).toBe(
        '3 §\n\nLuottamusvaltuutettu\n\n(1) Ensimmäinen.\n\n(2) Toinen.\n\nLisätty kolmas.\n\nAlkuperäinen neljäs.',
      );
      expect(rows[1]).toMatchObject({ status: 'found' });
      expect(rows[1]?.in_force_wording ?? rows[1]?.markdown).toBe('(2) Toinen.');
      for (const row of [rows[2], rows[3]]) {
        expect(row).toMatchObject({
          status: 'unresolved',
          unresolved: [{ path: 'chp_13__sec_3__subsec_3', reason: 'ambiguous_element_identity' }],
          guidance: expect.stringMatching(/subsec_3[\s\S]*whole section/i),
          evidence: expect.arrayContaining([
            expect.objectContaining({ path: 'chp_13__sec_3__subsec_3', label: latest }),
          ]),
        });
      }
    }
    // Before act commencement (2001-01-01): whole-act absence takes precedence over unproven repeat.
    const beforeAct = await runToolContract(filawGetProvision, {
      statute,
      asof: '2000-01-01',
      provisions: ['13:3 3 mom.'],
    });
    expectTextParity(beforeAct);
    expect(beforeAct.structuredContent).toMatchObject({
      provisions: [{ status: 'not_found' }],
    });
    http?.restore();
  }

  // 1b. Repeated item across two unnumbered shifted subsections: same eId -> unresolved; distinct eIds -> ambiguous with repeat guidance
  {
    const body = `<body><chapter eId="chp_1"><num>1 luku</num>
      <section eId="chp_1__sec_5"><num>5 §</num>
        <subsection eId="chp_1__sec_5__subsec_1"><content><p>Yksi.</p></content></subsection>
        <subsection eId="chp_1__sec_5__subsec_2v${latest}"><paragraph eId="chp_1__sec_5__subsec_2v${latest}__para_1"><num>1)</num><content><p>A1.</p></content></paragraph></subsection>
        <subsection eId="chp_1__sec_5__subsec_2"><paragraph eId="chp_1__sec_5__subsec_2__para_1"><num>1)</num><content><p>B1.</p></content></paragraph><paragraph eId="chp_1__sec_5__subsec_2__para_2"><num>2)</num><content><p>B2.</p></content></paragraph></subsection>
        <subsection eId="chp_1__sec_5__subsec_3"><paragraph eId="chp_1__sec_5__subsec_3__para_2"><num>2)</num><content><p>C2.</p></content></paragraph></subsection>
      </section>
    </chapter></body>`;
    const { statute } = scenario(
      846,
      { [earliest]: body, [latest]: body },
      { [earliest]: '2023-01-01', [latest]: '2025-01-01' },
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      version: latest,
      provisions: ['1:5 1 kohta', '1:5 2 kohta'],
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      provisions: [
        {
          status: 'unresolved',
          unresolved: [
            { path: 'chp_1__sec_5__subsec_2__para_1', reason: 'ambiguous_element_identity' },
          ],
        },
        {
          status: 'ambiguous',
          candidates: [
            { chapter: '1', section: '5', item: 2 },
            { chapter: '1', section: '5', item: 2 },
          ],
          guidance: expect.stringMatching(/subsec_2[\s\S]*whole section/i),
        },
      ],
    });
    http?.restore();
  }

  // 2. 1535/1992 149 a § shape: ascending 4v19941109 before 4v19951565 + shifted 5v19941109 with item
  {
    const vOld = '19941109';
    const vNew = '19951565';
    const body = `<body><part eId="part_7"><num>VII OSA</num>
      <section eId="part_7__sec_149av${vOld}" finlex:originalVersion="@${vOld}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>149 a §</num>
        <subsection eId="part_7__sec_149av${vOld}__subsec_1v${vOld}"><content><p>Yksi.</p></content></subsection>
        <subsection eId="part_7__sec_149av${vOld}__subsec_2v${vOld}"><content><p>Kaksi.</p></content></subsection>
        <subsection eId="part_7__sec_149av${vOld}__subsec_3v${vOld}"><content><p>Kolme.</p></content></subsection>
        <subsection eId="part_7__sec_149av${vOld}__subsec_4v${vOld}"><content><p>Neljä.</p></content></subsection>
        <subsection eId="part_7__sec_149av${vOld}__subsec_4v${vNew}" finlex:originalVersion="@${vNew}"><content><p>Viisi.</p></content></subsection>
        <subsection eId="part_7__sec_149av${vOld}__subsec_5v${vOld}"><intro><p>Kuusi:</p></intro><paragraph eId="part_7__sec_149av${vOld}__subsec_5v${vOld}__para_1"><num>1)</num><content><p>Kohta yksi.</p></content></paragraph></subsection>
      </section>
    </part></body>`;
    const { statute } = scenario(
      842,
      { [earliest]: body, [latest]: body },
      {
        [vOld]: '1995-01-01',
        [vNew]: '1996-01-01',
        [earliest]: '2023-01-01',
        [latest]: '2025-01-01',
      },
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof: '2026-12-07',
      provisions: [
        '149 a §',
        '149 a § 3 mom.',
        '149 a § 4 mom.',
        '149 a § 5 mom.',
        '149 a § 1 kohta',
      ],
    });
    expectTextParity(run);
    const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(rows[0]).toMatchObject({
      status: 'unresolved',
      unresolved: [{ path: 'part_7__sec_149a__subsec_4', reason: 'ambiguous_element_identity' }],
    });
    expect(rows[0]?.snapshot_wording).toContain('(1) Yksi.');
    expect(rows[0]?.snapshot_wording).toContain('(3) Kolme.');
    expect(rows[0]?.snapshot_wording).not.toContain('(4)');
    expect(rows[0]?.snapshot_wording).not.toContain('(5)');
    expect(rows[1]).toMatchObject({ status: 'found', in_force_wording: '(3) Kolme.' });
    for (const row of [rows[2], rows[3]]) {
      expect(row).toMatchObject({
        status: 'unresolved',
        unresolved: [{ path: 'part_7__sec_149a__subsec_4', reason: 'ambiguous_element_identity' }],
        guidance: expect.stringContaining('subsec_4'),
      });
    }
    expect(rows[4]).toMatchObject({
      status: 'found',
      address: { section: '149a', item: 1 },
    });
    expect(rows[4]?.address).not.toHaveProperty('subsection');
    http?.restore();
  }

  // 3. 1501/1993 173 § shape: interleaved 2v24, 3v24, 2v07, 3v94 — must NOT drop active 3v94
  {
    const v24 = '20240448';
    const v07 = '20071061';
    const v94 = '19940377';
    const body = `<body><part eId="part_2"><chapter eId="part_2__chp_18"><num>18 luku</num>
      <section eId="part_2__chp_18__sec_173"><num>173 §</num>
        <subsection eId="part_2__chp_18__sec_173__subsec_1"><content><p>Yksi.</p></content></subsection>
        <subsection eId="part_2__chp_18__sec_173__subsec_2v${v24}" finlex:originalVersion="@${v24}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Uusi kaksi.</p></content></subsection>
        <hcontainer name="noteAuthorial"><content><p>L:lla 448/2024 lisätty 2 momentti tuli voimaan 1.1.2025.</p></content></hcontainer>
        <subsection eId="part_2__chp_18__sec_173__subsec_3v${v24}" finlex:originalVersion="@${v24}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Muutettu kolme.</p></content></subsection>
        <hcontainer name="noteAuthorial"><content><p>L:lla 448/2024 muutettu 3 momentti tuli voimaan 1.1.2025. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
        <subsection eId="part_2__chp_18__sec_173__subsec_2v${v07}" finlex:originalVersion="@${v07}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Vanha kaksi.</p></content></subsection>
        <subsection eId="part_2__chp_18__sec_173__subsec_3v${v94}" finlex:originalVersion="@${v94}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Aktiivinen neljäs.</p></content></subsection>
      </section>
    </chapter></part></body>`;
    const [parsed] = parseDocuments(
      expression('/akn/fi/act/statute-consolidated/1993/1501/fin@20240448', body),
    );
    const subsecs = Array.from(parsed!.getElementsByTagNameNS('*', 'subsection'));
    expect(logicalSiblings(subsecs)).toHaveLength(5);
    expect(versionGroup([subsecs[1]!, subsecs[3]!])).toBeUndefined();
    expect(versionGroup([subsecs[2]!, subsecs[4]!])).toBeUndefined();

    const { statute } = scenario(
      843,
      { [earliest]: body, [latest]: body },
      {
        [v94]: '1994-06-01',
        [v07]: '2008-01-01',
        [v24]: '2025-01-01',
        [earliest]: '2023-01-01',
        [latest]: '2025-01-01',
      },
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      version: latest,
      provisions: ['173 §', '173 § 1 mom.', '173 § 2 mom.', '173 § 3 mom.', '173 § 4 mom.'],
    });
    expectTextParity(run);
    const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(rows[0]).toMatchObject({ status: 'unresolved' });
    expect(rows[0]?.snapshot_wording).toContain('(1) Yksi.');
    expect(rows[0]?.snapshot_wording).toContain('Aktiivinen neljäs.');
    expect(rows[0]?.snapshot_wording).not.toContain('(2)');
    expect(rows[0]?.snapshot_wording).not.toContain('(3)');
    expect(rows[1]).toMatchObject({ status: 'found', markdown: '(1) Yksi.' });
    for (const row of [rows[2], rows[3], rows[4]]) {
      expect(row).toMatchObject({
        status: 'unresolved',
        unresolved: [
          { path: 'part_2__chp_18__sec_173__subsec_2', reason: 'ambiguous_element_identity' },
        ],
        guidance: expect.stringContaining('subsec_2'),
      });
    }
    http?.restore();
  }

  // 4. 1535/1992 68 § swe + non-adjacent section/paragraph collisions
  {
    const body = `<body><part eId="part_3"><chapter eId="part_3__chp_3"><num>3 kap.</num>
      <section eId="part_3__chp_3__sec_54v20040772"><num>54 §</num><content><p>54.</p></content></section>
      <section eId="part_3__chp_3__sec_54a"><num>54 a §</num><content><p>54 a.</p></content></section>
      <section eId="part_3__chp_3__sec_54v20250377"><num>54 d §</num><content><p>54 d.</p></content></section>
    </chapter><chapter eId="part_3__chp_4"><num>4 kap.</num>
      <section eId="part_3__chp_4__sec_68v20040772"><num>68 §</num>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_1v20040772"><content><p>Ett A.</p></content></subsection>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_1v20250377"><content><p>Ett B.</p></content></subsection>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_2v20170876"><content><p>Två A.</p></content></subsection>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_3v20040772"><content><p>Tre A.</p></content></subsection>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_2v20250377"><content><p>Två B.</p></content></subsection>
        <subsection eId="part_3__chp_4__sec_68v20040772__subsec_3v20250377"><content><p>Tre B.</p></content></subsection>
      </section>
      <section eId="part_3__chp_4__sec_76"><num>76 §</num><subsection eId="part_3__chp_4__sec_76__subsec_1">
        <paragraph eId="part_3__chp_4__sec_76__subsec_1__para_5v20021026"><num>4 a)</num><content><p>4a.</p></content></paragraph>
        <paragraph eId="part_3__chp_4__sec_76__subsec_1__para_4b"><num>4 b)</num><content><p>4b.</p></content></paragraph>
        <paragraph eId="part_3__chp_4__sec_76__subsec_1__para_5v20100504"><num>5)</num><content><p>5.</p></content></paragraph>
      </subsection></section>
    </chapter></part></body>`;
    const [parsed] = parseDocuments(
      expression('/akn/fi/act/statute-consolidated/1992/1535/swe@20250377', body),
    );
    const chp3Secs = Array.from(parsed!.getElementsByTagNameNS('*', 'chapter')[0]!.children).filter(
      (el) => el.localName === 'section',
    );
    expect(versionGroup([chp3Secs[0]!, chp3Secs[2]!])).toBeUndefined();
    expect(logicalSiblings(chp3Secs)).toHaveLength(3);
    const sec76Paras = Array.from(parsed!.getElementsByTagNameNS('*', 'paragraph'));
    expect(versionGroup([sec76Paras[0]!, sec76Paras[2]!])).toBeUndefined();
    expect(logicalSiblings(sec76Paras)).toHaveLength(3);
    const sec68Subs = Array.from(
      parsed!.getElementsByTagNameNS('*', 'section')[3]!.getElementsByTagNameNS('*', 'subsection'),
    );
    expect(versionGroup([sec68Subs[0]!, sec68Subs[1]!])).toBeUndefined();
    expect(versionGroup([sec68Subs[2]!, sec68Subs[4]!])).toBeUndefined();
    expect(versionGroup([sec68Subs[3]!, sec68Subs[5]!])).toBeUndefined();
    expect(logicalSiblings(sec68Subs)).toHaveLength(6);
  }

  // 5. Proven true alternatives (Swedish Den tidigare lydelsen lyder, repeal placeholders, and 39-001/1889 10:9 version-conflict pair not poisoning subsec_4)
  {
    const body = `<body><chapter eId="chp_1"><num>1 kap.</num>
      <section eId="chp_1__sec_1"><num>1 §</num>
        <subsection eId="chp_1__sec_1__subsec_1v${latest}" finlex:originalVersion="@${latest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Ny lydelse.</p></content></subsection>
        <hcontainer name="noteAuthorial"><content><p>1 mom. har ändrats genom L 11/2024. Den tidigare lydelsen lyder:</p></content></hcontainer>
        <subsection eId="chp_1__sec_1__subsec_1v${earliest}" finlex:originalVersion="@${earliest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Tidigare lydelse.</p></content></subsection>
        <subsection eId="chp_1__sec_1__subsec_2v${latest}" finlex:originalVersion="@${latest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Återinfört andra mom.</p></content></subsection>
        <hcontainer name="noteAuthorial"><content><p>2 mom. har tillfogats genom L 11/2024.</p></content></hcontainer>
        <subsection eId="chp_1__sec_1__subsec_2v${earliest}" finlex:originalVersion="@${earliest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>2 mom. har upphävts genom L 1/2023.</p></content></subsection>
        <subsection eId="chp_1__sec_1__subsec_3v${earliest}" finlex:originalVersion="@${latest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Konflikt ny.</p></content></subsection>
        <hcontainer name="noteAuthorial"><content><p>3 mom. har ändrats genom L 11/2024. Den tidigare formen lyder:</p></content></hcontainer>
        <subsection eId="chp_1__sec_1__subsec_3v${intervening}" finlex:originalVersion="@${intervening}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Konflikt gammal.</p></content></subsection>
        <subsection eId="chp_1__sec_1__subsec_4v${earliest}"><content><p>Fjärde momentet.</p></content></subsection>
      </section>
    </chapter></body>`;
    const { statute } = scenario(
      844,
      { [earliest]: body, [latest]: body },
      { [earliest]: '2023-01-01', [intervening]: '2024-06-01', [latest]: '2026-01-01' },
      [],
      'swe',
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      language: 'swe',
      asof: '2025-06-01',
      provisions: ['1:1 1 mom.', '1:1 2 mom.', '1:1 3 mom.', '1:1 4 mom.'],
    });
    expectTextParity(run);
    const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(rows[0]).toMatchObject({
      status: 'found',
      in_force_wording: '(1) Tidigare lydelse.',
      snapshot_variants: [
        { label: latest, effective_from: '2026-01-01', wording: '(1) Ny lydelse.' },
      ],
    });
    expect(rows[1]).toMatchObject({
      status: 'repealed',
      snapshot_variants: [
        { label: latest, effective_from: '2026-01-01', wording: '(2) Återinfört andra mom.' },
      ],
    });
    expect(rows[2]).toMatchObject({
      status: 'unresolved',
      unresolved: [{ path: 'chp_1__sec_1__subsec_3', reason: 'ambiguous_element_identity' }],
    });
    expect(rows[3]).toMatchObject({
      status: 'found',
      in_force_wording: '(4) Fjärde momentet.',
    });
    http?.restore();
  }
});

it('emits identical document-unique paths for direct and composed eId-less nested fragments', async () => {
  const earlierBody = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_1"><num>1 §</num><heading>Otsikko</heading>
      <hcontainer name="omission"/>
      <subsection><intro><p>Intro A.</p></intro><hcontainer name="omission"/><paragraph><num>1)</num><content><p>Old item 1.</p></content></paragraph></subsection>
      <subsection><intro><p>Intro B.</p></intro><paragraph><num>2)</num><content><p>Old item 2.</p></content></paragraph></subsection>
    </section>
  </chapter></body>`;
  const changedBody = earlierBody
    .replace('Old item 1.', 'Changed item 1.')
    .replace('Old item 2.', 'Changed item 2.');

  const [parsed] = parseDocuments(
    expression('/akn/fi/act/statute-consolidated/2001/845/fin@20240011', changedBody),
  );
  const paras = Array.from(parsed!.getElementsByTagNameNS('*', 'paragraph'));
  const sec = parsed!.getElementsByTagNameNS('*', 'section')[0]!;
  const body = parsed!.getElementsByTagNameNS('*', 'body')[0]!;
  expect(elementPath(paras[0]!)).toBeUndefined();
  expect(elementPath(paras[1]!)).toBeUndefined();
  expect(elementPath(sec)).toBe('chp_1__sec_1');
  expect(nodePath(sec)).toBe('chp_1__sec_1');
  expect(nodePath(body)).toBe('body');
  expect(nodePath(paras[0]!)).toBe('chp_1__sec_1/subsection[1]/paragraph[1]');
  expect(nodePath(paras[1]!)).toBe('chp_1__sec_1/subsection[2]/paragraph[1]');

  const { statute } = scenario(
    845,
    { [earliest]: earlierBody, [latest]: changedBody },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-06-01',
    provisions: ['1:1', '1:1 1 kohta', '1:1 2 kohta'],
  });
  expectTextParity(run);
  const [composed, direct1, direct2] =
    filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
  expect(direct1).toMatchObject({
    status: 'unresolved',
    unresolved: [
      {
        path: 'chp_1__sec_1/subsection[1]/paragraph[1]/content[1]',
        reason: 'missing_commencement',
      },
    ],
    evidence: expect.arrayContaining([
      expect.objectContaining({ path: 'chp_1__sec_1/subsection[1]/paragraph[1]' }),
      expect.objectContaining({ path: 'chp_1__sec_1/subsection[1]/paragraph[1]/content[1]' }),
    ]),
  });
  expect(direct2).toMatchObject({
    status: 'unresolved',
    unresolved: [
      {
        path: 'chp_1__sec_1/subsection[2]/paragraph[1]/content[1]',
        reason: 'missing_commencement',
      },
    ],
    evidence: expect.arrayContaining([
      expect.objectContaining({ path: 'chp_1__sec_1/subsection[2]/paragraph[1]' }),
      expect.objectContaining({ path: 'chp_1__sec_1/subsection[2]/paragraph[1]/content[1]' }),
    ]),
  });
  expect(composed?.unresolved).toEqual(
    expect.arrayContaining([
      {
        path: 'chp_1__sec_1/subsection[1]/paragraph[1]/content[1]',
        reason: 'missing_commencement',
      },
      {
        path: 'chp_1__sec_1/subsection[2]/paragraph[1]/content[1]',
        reason: 'missing_commencement',
      },
    ]),
  );
  // Direct and composed unresolved paths match identically (same-tag sibling indexing, not mixed-tag index + 1)
  expect(direct1?.unresolved).toEqual([
    composed?.unresolved?.find((u) => u.path.includes('subsection[1]')),
  ]);
  expect(direct2?.unresolved).toEqual([
    composed?.unresolved?.find((u) => u.path.includes('subsection[2]')),
  ]);
});

it.each<[string, (size: number) => string]>([
  ['repeated near-match Finnish prefix', (n) => `${'aiempi sanamuoto '.repeat(n / 17)}x`],
  ['repeated near-match Swedish prefix', (n) => `${'den tidigare formen '.repeat(n / 20)}x`],
  ['long whitespace before match', (n) => `${' '.repeat(n)}Aiempi sanamuoto kuuluu:`],
])(
  'scans prior-wording authorial note text linearly for %s',
  (_, make) => expectLinearScan(make, isPriorWordingNote),
  0,
);

it('rejects unproven unversioned duplicate shapes across section, subsection, and paragraph', () => {
  const xml = expression(
    '/akn/fi/act/statute-consolidated/1992/1535/swe@20261422',
    `<body>
      <part eId="part_3">
        <chapter eId="part_3__chp_3">
          <num>3 kap.</num>
          <section eId="part_3__chp_3__sec_54"><num>54 §</num><content><p>Original 54.</p></content></section>
          <section eId="part_3__chp_3__sec_54a"><num>54 a §</num><content><p>54 a.</p></content></section>
          <section eId="part_3__chp_3__sec_54v20250377" finlex:originalVersion="@20250377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>54 d §</num><content><p>Mislabeled 54 d.</p></content></section>
        </chapter>
        <chapter eId="part_3__chp_4">
          <num>4 kap.</num>
          <section eId="part_3__chp_4__sec_1"><num>1 §</num><content><p>Unversioned first.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="part_3__chp_4__sec_1v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 §</num><content><p>Versioned second.</p></content></section>
          <section eId="part_3__chp_4__sec_2"><num>2 §</num><content><p>Unversioned A.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="part_3__chp_4__sec_2"><num>2 §</num><content><p>Unversioned B.</p></content></section>
          <section eId="part_3__chp_4__sec_3v20240010" finlex:originalVersion="@20240010" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 §</num><content><p>Older versioned.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="part_3__chp_4__sec_3v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 §</num><content><p>Newer versioned.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="part_3__chp_4__sec_3"><num>3 §</num><content><p>Original third.</p></content></section>
          <section eId="part_3__chp_4__sec_4"><num>4 §</num>
            <subsection eId="part_3__chp_4__sec_4__subsec_1">
              <paragraph eId="part_3__chp_4__sec_4__subsec_1__para_6v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>6)</num><content><p>Versioned para without note.</p></content></paragraph>
              <paragraph eId="part_3__chp_4__sec_4__subsec_1__para_6"><num>6)</num><content><p>Unversioned para without note.</p></content></paragraph>
            </subsection>
          </section>
          <section eId="part_3__chp_4__sec_5"><num>5 §</num>
            <subsection eId="part_3__chp_4__sec_5__subsec_3v20240942" finlex:originalVersion="@20240942" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Added third without note.</p></content></subsection>
            <subsection eId="part_3__chp_4__sec_5__subsec_3"><content><p>Original fourth without note.</p></content></subsection>
          </section>
        </chapter>
      </part>
    </body>`,
  );
  const [doc] = parseDocuments(xml);
  const byPath = (path: string) => desc(doc, '*').filter((el) => elementPath(el) === path);

  expect(versionGroup(byPath('part_3__chp_3__sec_54'))).toBeUndefined();
  expect(versionGroup(byPath('part_3__chp_4__sec_1'))).toBeUndefined();
  expect(versionGroup(byPath('part_3__chp_4__sec_2'))).toBeUndefined();
  expect(versionGroup(byPath('part_3__chp_4__sec_3'))).toBeUndefined();
  expect(versionGroup(byPath('part_3__chp_4__sec_4__subsec_1__para_6'))).toBeUndefined();
  expect(versionGroup(byPath('part_3__chp_4__sec_5__subsec_3'))).toBeUndefined();
});

it('does not let a nested noteAuthorial link unproven duplicate ancestor siblings while keeping leaf placeholders', () => {
  const xml = expression(
    '/akn/fi/act/statute-consolidated/1992/1535/fin@20261422',
    `<body>
      <chapter eId="chp_1">
        <section eId="chp_1__sec_5v20250100" finlex:originalVersion="@20250100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>5 §</num>
          <subsection eId="chp_1__sec_5v20250100__subsec_1v20260100" finlex:originalVersion="@20260100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Uusi 1 momentti.</p></content></subsection>
          <hcontainer name="noteAuthorial"><content><p>L:lla 100/2026 muutettu 1 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <subsection eId="chp_1__sec_5v20250100__subsec_1"><content><p>Vanha 1 momentti.</p></content></subsection>
        </section>
        <section eId="chp_1__sec_5"><num>5 a §</num><content><p>Unrelated section 5 a.</p></content></section>

        <section eId="chp_1__sec_6v20250100" finlex:originalVersion="@20250100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>6 §</num>
          <subsection eId="chp_1__sec_6v20250100__subsec_1">
            <paragraph eId="chp_1__sec_6v20250100__subsec_1__para_1v20260100" finlex:originalVersion="@20260100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1)</num><content><p>Ny punkt.</p></content></paragraph>
            <hcontainer name="noteAuthorial"><content><p>1 punkten har ändrats genom L 100/2026. Den tidigare formen lyder:</p></content></hcontainer>
            <paragraph eId="chp_1__sec_6v20250100__subsec_1__para_1"><num>1)</num><content><p>Gammal punkt.</p></content></paragraph>
          </subsection>
        </section>
        <section eId="chp_1__sec_6"><num>6 a §</num><content><p>Unrelated section 6 a.</p></content></section>

        <section eId="chp_1__sec_7"><num>7 §</num>
          <subsection eId="chp_1__sec_7__subsec_1">
            <paragraph eId="chp_1__sec_7__subsec_1__para_1v20250100" finlex:originalVersion="@20250100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1)</num>
              <intro><p>Intro:</p></intro>
              <subparagraph eId="chp_1__sec_7__subsec_1__para_1v20250100__subpara_1v20260100" finlex:originalVersion="@20260100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>a)</num><content><p>New a.</p></content></subparagraph>
              <hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer>
              <subparagraph eId="chp_1__sec_7__subsec_1__para_1v20250100__subpara_1"><num>a)</num><content><p>Old a.</p></content></subparagraph>
            </paragraph>
            <paragraph eId="chp_1__sec_7__subsec_1__para_1"><num>1 a)</num><content><p>Unrelated paragraph 1 a.</p></content></paragraph>
          </subsection>
        </section>

        <section eId="chp_1__sec_8"><num>8 §</num>
          <subsection eId="chp_1__sec_8__subsec_1">
            <paragraph eId="chp_1__sec_8__subsec_1__para_2v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex">
              <num>2)</num><content><p>2 kohta on kumottu L:lla 1141/2025. Aiempi sanamuoto kuuluu:</p></content>
            </paragraph>
            <paragraph eId="chp_1__sec_8__subsec_1__para_2">
              <num>2)</num><content><p>Alkuperäinen 2 kohta.</p></content>
            </paragraph>
          </subsection>
        </section>
      </chapter>
    </body>`,
  );
  const [doc] = parseDocuments(xml);
  const byPath = (path: string) => desc(doc, '*').filter((el) => elementPath(el) === path);

  const sec5 = byPath('chp_1__sec_5');
  expect(sec5).toHaveLength(2);
  expect(versionGroup(sec5)).toBeUndefined();
  expect(logicalSiblings(sec5)).toHaveLength(2);

  const sec6 = byPath('chp_1__sec_6');
  expect(sec6).toHaveLength(2);
  expect(versionGroup(sec6)).toBeUndefined();
  expect(logicalSiblings(sec6)).toHaveLength(2);

  const para1 = byPath('chp_1__sec_7__subsec_1__para_1');
  expect(para1).toHaveLength(2);
  expect(versionGroup(para1)).toBeUndefined();
  expect(logicalSiblings(para1)).toHaveLength(2);

  const para2 = byPath('chp_1__sec_8__subsec_1__para_2');
  expect(para2).toHaveLength(2);
  expect(versionGroup(para2)?.map(({ label }) => label)).toEqual(['20251141', undefined]);
  expect(logicalSiblings(para2)).toHaveLength(1);
});

it('resolves proven unversioned-original alternative groups across subsection, paragraph, and section on dated, exact, and statute reads', async () => {
  const vPrev = '20261299';
  const vLatest = '20261422';
  const work = '/akn/fi/act/statute-consolidated/1992/1535';
  const uri = (label: string) => `${work}/fin@${label}`;
  const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:isInForce value="true"/>
    <finlex:inForce><finlex:dateEntryIntoForce date="1993-01-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2024/702">702/2024</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2025/1141">1141/2025</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2026/1099">1099/2026</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2026/1172">1172/2026</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2026/1299">1299/2026</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2026/1422">1422/2026</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
      </finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;
  const body = `<body>
    <part eId="part_2">
      <chapter eId="part_2__chp_1"><num>1 luku</num>
        <section eId="part_2__chp_1__sec_10"><num>10 §</num>
          <subsection eId="part_2__chp_1__sec_10__subsec_1">
            <paragraph eId="part_2__chp_1__sec_10__subsec_1__para_9v20261172" finlex:originalVersion="@20261172" xmlns:finlex="http://data.finlex.fi/schema/finlex">
              <num>9)</num><content><p>suomalaisen sijoitusrahaston ja erikoissijoitusrahaston voitto-osuus;</p></content>
            </paragraph>
            <hcontainer eId="note_95" name="noteAuthorial"><content><p>L:lla 1172/2026 muutettu 9 kohta tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
            <paragraph eId="part_2__chp_1__sec_10__subsec_1__para_9">
              <num>9)</num><content><p>suomalaisen sijoitusrahaston voitto-osuus;</p></content>
            </paragraph>
          </subsection>
        </section>
      </chapter>
    </part>
    <part eId="part_3">
      <chapter eId="part_3__chp_1"><num>1 luku</num>
        <section eId="part_3__chp_1__sec_31"><num>31 §</num>
          <subsection eId="part_3__chp_1__sec_31__subsec_1">
            <paragraph eId="part_3__chp_1__sec_31__subsec_1__para_6v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex">
              <num>6)</num><content><p>työttömyyskassamaksut;</p></content>
            </paragraph>
            <hcontainer eId="note_9" name="noteAuthorial"><content><p>L:lla 1141/2025 muutettu 6 kohta tuli voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
            <paragraph eId="part_3__chp_1__sec_31__subsec_1__para_6">
              <num>6)</num><content><p>työmarkkinajärjestöjen jäsenmaksut ja työttömyyskassamaksut;</p></content>
            </paragraph>
          </subsection>
        </section>
      </chapter>
      <chapter eId="part_3__chp_3"><num>3 luku</num>
        <section eId="part_3__chp_3__sec_58"><num>58 §</num>
          <subsection eId="part_3__chp_3__sec_58__subsec_6v20240702" finlex:originalVersion="@20240702" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <content><p><i>6 momentti on kumottu L:lla <ref href="#entryIntoForce_20240702">5.12.2024/702</ref>, joka tuli voimaan 1.1.2025. Aiempi sanamuoto kuuluu:</i></p></content>
          </subsection>
          <subsection eId="part_3__chp_3__sec_58__subsec_6">
            <content><p>Korkoja vähennettäessä ensin vähennetään muut kuin ensiasunnon velan korot.</p></content>
          </subsection>
        </section>
      </chapter>
    </part>
    <part eId="part_4">
      <section eId="part_4__sec_110"><num>110 §</num>
        <subsection eId="part_4__sec_110__subsec_1"><content><p>Ensimmäinen momentti.</p></content></subsection>
        <subsection eId="part_4__sec_110__subsec_2v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <content><p><i>2 momentti on kumottu L:lla <ref href="#entryIntoForce_20251141">5.12.2025/1141</ref>, joka tuli voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</i></p></content>
        </subsection>
        <subsection eId="part_4__sec_110__subsec_2">
          <content><p>Luovutusvoitto katsotaan sen verovuoden tuloksi, jona kauppa tai vaihto on tehty.</p></content>
        </subsection>
      </section>
    </part>
    <part eId="part_5">
      <section eId="part_5__sec_119"><num>119 §</num>
        <subsection eId="part_5__sec_119__subsec_1v20261099" finlex:originalVersion="@20261099" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <content><p>Elinkeinoyhtymän tappio vähennetään seuraavan 25 verovuoden aikana.</p></content>
        </subsection>
        <hcontainer eId="note_93" name="noteAuthorial"><content><p>L:lla 1099/2026 muutettu 1 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
        <subsection eId="part_5__sec_119__subsec_1">
          <content><p>Elinkeinotoiminnan tappio vähennetään seuraavan 10 verovuoden aikana.</p></content>
        </subsection>
      </section>
    </part>
    <part eId="part_6">
      <chapter eId="part_6__chp_4"><num>4 luku</num><heading>Erinäiset säännökset</heading>
        <section eId="part_6__chp_4__sec_137v20261299" finlex:originalVersion="@20261299" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <num>137 §</num>
          <content><p>137 § on kumottu L:lla <ref href="#entryIntoForce_20261299">21.12.2026/1299</ref>, joka tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content>
        </section>
        <section eId="part_6__chp_4__sec_137">
          <num>137 §</num>
          <heading eId="part_6__chp_4__sec_137__heading">Tarkemmat säännökset ja määräykset</heading>
          <subsection eId="part_6__chp_4__sec_137__subsec_1">
            <content><p>Tarkemmat säännökset tämän lain täytäntöönpanosta annetaan asetuksella.</p></content>
          </subsection>
        </section>
      </chapter>
      <chapter eId="part_6__chp_5"><num>5 luku</num><heading>Lisäsäännökset</heading>
        <section eId="part_6__chp_5__sec_138v20261299" finlex:originalVersion="@20261299" xmlns:finlex="http://data.finlex.fi/schema/finlex">
          <num>138 §</num>
          <subsection eId="part_6__chp_5__sec_138v20261299__subsec_1v20261299">
            <paragraph eId="part_6__chp_5__sec_138v20261299__subsec_1v20261299__para_1v20261299"><num>1)</num><content><p>Uusi ensimmäinen kohta.</p></content></paragraph>
            <paragraph eId="part_6__chp_5__sec_138v20261299__subsec_1v20261299__para_2v20261299"><num>2)</num><content><p>Uusi lisätty toinen kohta.</p></content></paragraph>
          </subsection>
        </section>
        <hcontainer eId="note_138" name="noteAuthorial"><content><p>L:lla 1299/2026 muutettu 138 § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
        <section eId="part_6__chp_5__sec_138">
          <num>138 §</num>
          <subsection eId="part_6__chp_5__sec_138__subsec_1">
            <paragraph eId="part_6__chp_5__sec_138__subsec_1__para_1"><num>1)</num><content><p>Alkuperäinen ensimmäinen kohta.</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
    </part>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20240702"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2025. Lain 53 c § tulee voimaan 1 päivänä tammikuuta 2026.</p></content></hcontainer>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20251141"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2026.</p></content></hcontainer>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20261099"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2027.</p></content></hcontainer>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20261172"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2027.</p></content></hcontainer>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20261299"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2027.</p></content></hcontainer>
  </body>`;
  http = stubFinlex([
    {
      match: base + uri('latest'),
      respond: () => new Response(expression(uri(vLatest), body, { meta })),
    },
    {
      match: base + uri(vLatest),
      respond: () => new Response(expression(uri(vLatest), body, { meta })),
    },
    {
      match: base + uri(vPrev),
      respond: () => new Response(expression(uri(vPrev), body, { meta })),
    },
    {
      match: base + uri('20251141'),
      respond: () => new Response(expression(uri('20251141'), body, { meta })),
    },
    {
      match: base + uri('20240702'),
      respond: () => new Response(expression(uri('20240702'), body, { meta })),
    },
    { match: `${base}${work}/swe@latest`, respond: () => new Response(null, { status: 404 }) },
    { match: `${base}${work}/swe@${vLatest}`, respond: () => new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: () =>
        Response.json([
          { akn_uri: uri('20240702') },
          { akn_uri: uri('20251141') },
          { akn_uri: uri(vPrev) },
          { akn_uri: uri(vLatest) },
        ]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: () => Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/1992/1535/fin@`,
      respond: () => new Response(null, { status: 404 }),
    },
    { match: /\/main\.pdf$/, respond: () => new Response(null, { status: 404 }) },
  ]);

  // 1. Dated read at 2026-12-07 (with multi-snapshot checkUnmarked against 20261299 holding both siblings)
  const dated = await runToolContract(filawGetProvision, {
    statute: '1535/1992',
    asof: '2026-12-07',
    provisions: [
      '110 § 2 mom.',
      '31 § 1 mom. 6 kohta',
      '119 § 1 mom.',
      '10 § 1 mom. 9 kohta',
      '137 §',
      '137 § 1 mom.',
      '138 § 1 mom.',
      '138 § 1 mom. 2 kohta',
    ],
  });
  expectTextParity(dated);
  const datedRows = filawGetProvision.output.parse(dated.structuredContent).provisions ?? [];
  expect(datedRows[0]?.status).toBe('repealed');
  expect(datedRows[0]?.evidence?.[0]?.label).toBe('20251141');
  expect(datedRows[0]?.evidence?.[0]?.effective_from).toBe('2026-01-01');
  expect(datedRows[0]?.snapshot_variants).toBeUndefined();

  expect(datedRows[1]?.status).toBe('found');
  expect(datedRows[1]?.in_force_wording).toBe('6\\)\n\ntyöttömyyskassamaksut;');
  expect(datedRows[1]?.evidence?.[0]?.label).toBe('20251141');
  expect(datedRows[1]?.evidence?.[0]?.effective_from).toBe('2026-01-01');
  expect(datedRows[1]?.snapshot_variants).toBeUndefined();

  expect(datedRows[2]?.status).toBe('found');
  expect(datedRows[2]?.in_force_wording).toBe(
    '(1) Elinkeinotoiminnan tappio vähennetään seuraavan 10 verovuoden aikana.',
  );
  expect(datedRows[2]?.snapshot_variants).toHaveLength(1);
  expect(datedRows[2]?.snapshot_variants?.[0]?.label).toBe('20261099');
  expect(datedRows[2]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
  expect(datedRows[2]?.snapshot_variants?.[0]?.wording).toContain('25 verovuoden aikana');
  expect(datedRows[2]?.evidence?.[0]?.effective_from).toBe('1993-01-01');
  expect(datedRows[2]?.evidence?.[0]?.label).toBeUndefined();

  expect(datedRows[3]?.status).toBe('found');
  expect(datedRows[3]?.in_force_wording).toBe('9\\)\n\nsuomalaisen sijoitusrahaston voitto-osuus;');
  expect(datedRows[3]?.snapshot_variants).toHaveLength(1);
  expect(datedRows[3]?.snapshot_variants?.[0]?.label).toBe('20261172');
  expect(datedRows[3]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
  expect(datedRows[3]?.snapshot_variants?.[0]?.wording).toContain('erikoissijoitusrahaston');
  expect(datedRows[3]?.evidence?.[0]?.effective_from).toBe('1993-01-01');
  expect(datedRows[3]?.evidence?.[0]?.label).toBeUndefined();

  expect(datedRows[4]?.status).toBe('found');
  expect(datedRows[4]?.in_force_wording).toContain(
    'Tarkemmat säännökset tämän lain täytäntöönpanosta',
  );
  expect(datedRows[4]?.snapshot_variants).toHaveLength(1);
  expect(datedRows[4]?.snapshot_variants?.[0]?.label).toBe('20261299');
  expect(datedRows[4]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
  expect(datedRows[4]?.snapshot_variants?.[0]?.wording).toContain('137 § on kumottu');
  expect(datedRows[4]?.evidence?.[0]?.effective_from).toBe('1993-01-01');
  expect(datedRows[4]?.evidence?.[0]?.label).toBeUndefined();

  expect(datedRows[5]?.status).toBe('found');
  expect(datedRows[5]?.in_force_wording).toBe(
    '(1) Tarkemmat säännökset tämän lain täytäntöönpanosta annetaan asetuksella.',
  );
  expect(datedRows[5]?.evidence?.[0]?.effective_from).toBe('1993-01-01');
  expect(datedRows[5]?.evidence?.[0]?.label).toBeUndefined();

  // Descendant inside an unversioned section branch when the pending versioned sibling also has subsec_1
  expect(datedRows[6]?.status).toBe('found');
  expect(datedRows[6]?.in_force_wording).toContain('Alkuperäinen ensimmäinen kohta.');
  expect(datedRows[6]?.evidence?.[0]?.effective_from).toBe('1993-01-01');
  expect(datedRows[6]?.evidence?.[0]?.label).toBeUndefined();

  // Pending-replacement fallback when the active parent branch is unversioned
  expect(datedRows[7]?.status).toBe('not_yet_in_force');
  expect(datedRows[7]?.snapshot_wording).toContain('Uusi lisätty toinen kohta.');

  // 2. Dated 110 § 2 mom. pre-repeal (2025-12-31) and before act commencement (1992-01-01)
  const preRepeal = await runToolContract(filawGetProvision, {
    statute: '1535/1992',
    asof: '2025-12-31',
    provisions: ['110 § 2 mom.'],
  });
  expectTextParity(preRepeal);
  const preRow = filawGetProvision.output.parse(preRepeal.structuredContent).provisions?.[0];
  expect(preRow?.status).toBe('found');
  expect(preRow?.in_force_wording).toContain('Luovutusvoitto katsotaan');
  expect(preRow?.snapshot_variants).toHaveLength(1);
  expect(preRow?.snapshot_variants?.[0]?.label).toBe('20251141');
  expect(preRow?.snapshot_variants?.[0]?.effective_from).toBe('2026-01-01');
  expect(preRow?.snapshot_variants?.[0]?.wording).toContain('2 momentti on kumottu');
  expect(preRow?.evidence?.[0]?.label).toBeUndefined();

  const beforeAct = await runToolContract(filawGetProvision, {
    statute: '1535/1992',
    asof: '1992-01-01',
    provisions: ['110 § 2 mom.'],
  });
  expectTextParity(beforeAct);
  const beforeRow = filawGetProvision.output.parse(beforeAct.structuredContent).provisions?.[0];
  expect(beforeRow?.status).toBe('not_found');

  // 3. Exact read (version: 20261422) on 58 § 6 mom., 119 § 1 mom., 137 §
  const exact = await runToolContract(filawGetProvision, {
    statute: '1535/1992',
    version: vLatest,
    provisions: ['58 § 6 mom.', '119 § 1 mom.', '137 §'],
  });
  expectTextParity(exact);
  const exactRows = filawGetProvision.output.parse(exact.structuredContent).provisions ?? [];
  expect(exactRows.map(({ status }) => status)).toEqual(['found', 'found', 'found']);
  expect(exactRows[0]?.snapshot_variants).toHaveLength(2);
  expect(exactRows[0]?.snapshot_variants?.[0]?.label).toBe('20240702');
  expect(exactRows[0]?.snapshot_variants?.[0]?.effective_from).toBe('2025-01-01');
  expect(exactRows[0]?.snapshot_variants?.[1]?.effective_from).toBe('1993-01-01');
  expect(exactRows[0]?.snapshot_variants?.[1]?.wording).toContain('Korkoja vähennettäessä');
  expect('label' in (exactRows[0]?.snapshot_variants?.[1] ?? {})).toBe(false);
  expect(exactRows[1]?.snapshot_variants?.[1]?.label).toBeUndefined();
  expect('label' in (exactRows[1]?.snapshot_variants?.[1] ?? {})).toBe(false);
  expect(exactRows[2]?.snapshot_variants?.[0]?.label).toBe('20261299');
  expect(exactRows[2]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
  expect(exactRows[2]?.snapshot_variants?.[1]?.effective_from).toBe('1993-01-01');
  expect(exactRows[2]?.snapshot_variants?.[1]?.wording).toContain('Tarkemmat säännökset');
  expect('label' in (exactRows[2]?.snapshot_variants?.[1] ?? {})).toBe(false);

  // 4. filaw_get_statute (4 luku and outline) deduplicates 137 § and preserves optional label
  for (const selector of [{ version: vLatest }, { asof: '2026-12-07' }] as const) {
    for (const part of [undefined, '4 luku'] as const) {
      const stat = await runToolContract(filawGetStatute, {
        statute: '1535/1992',
        ...selector,
        ...(part && { part }),
      });
      expectTextParity(stat);
      const parsed = filawGetStatute.output.parse(stat.structuredContent);
      const chp4 = parsed.chapters?.find(({ path }) => path === 'part_6__chp_4');
      const sec137s = chp4?.sections?.filter(({ path }) => path === 'part_6__chp_4__sec_137') ?? [];
      expect(sec137s).toHaveLength(1);
      if ('version' in selector) {
        expect(sec137s[0]?.snapshot_variants).toHaveLength(2);
        expect('label' in (sec137s[0]?.snapshot_variants?.[1] ?? {})).toBe(false);
      } else {
        expect(sec137s[0]?.state).toBe('effective');
        expect(sec137s[0]?.snapshot_variants?.[0]?.label).toBe('20261299');
      }
      if (part) expect(chp4?.wording).toBeUndefined();
    }
  }
});

it('resolves Swedish 1535/1992 and Finnish 1501/1993 unversioned-original section and paragraph groups', async () => {
  const sweXml = `<body>
    <part eId="part_3"><chapter eId="part_3__chp_1"><num>1 kap.</num>
      <section eId="part_3__chp_1__sec_31"><num>31 §</num>
        <subsection eId="part_3__chp_1__sec_31__subsec_1">
          <paragraph eId="part_3__chp_1__sec_31__subsec_1__para_6v20251141" finlex:originalVersion="@20251141" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>6)</num><content><p>avgifter till arbetslöshetskassor,</p></content></paragraph>
          <hcontainer eId="note_9" name="noteAuthorial"><content><p>6 punkten har ändrats genom L 1141/2025, som trädde i kraft 1.1.2026. Den tidigare formen lyder:</p></content></hcontainer>
          <paragraph eId="part_3__chp_1__sec_31__subsec_1__para_6"><num>6)</num><content><p>medlemsavgifter till arbetsmarknadsorganisationer och avgifter till arbetslöshetskassor,</p></content></paragraph>
        </subsection>
      </section>
    </chapter></part>
    <part eId="part_6"><chapter eId="part_6__chp_4"><num>4 kap.</num>
      <section eId="part_6__chp_4__sec_137v20261299" finlex:originalVersion="@20261299" xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <num>137 §</num>
        <content><p><i>137 § har upphävts genom L <ref href="#entryIntoForce_20261299">21.12.2026/1299</ref>, som träder i kraft 1.1.2027. Den tidigare formen lyder:</i></p></content>
      </section>
      <section eId="part_6__chp_4__sec_137">
        <num>137 §</num><heading>Närmare stadganden och bestämmelser</heading>
        <subsection eId="part_6__chp_4__sec_137__subsec_1"><content><p>Närmare stadganden om verkställigheten av denna lag utfärdas genom förordning.</p></content></subsection>
      </section>
    </chapter></part>
  </body>`;
  const { statute: sweStatute } = scenario(
    861,
    { [earliest]: sweXml, [latest]: sweXml },
    {
      '20251141': '2026-01-01',
      '20261299': '2027-01-01',
      [earliest]: '2023-01-01',
      [latest]: '2026-01-01',
    },
    [],
    'swe',
  );
  const sweRun = await runToolContract(filawGetProvision, {
    statute: sweStatute,
    language: 'swe',
    asof: '2026-12-07',
    provisions: ['31 § 1 mom. 6 kohta', '137 §'],
  });
  expectTextParity(sweRun);
  const sweRows = filawGetProvision.output.parse(sweRun.structuredContent).provisions ?? [];
  expect(sweRows[0]?.status).toBe('found');
  expect(sweRows[0]?.in_force_wording).toBe('6\\)\n\navgifter till arbetslöshetskassor,');
  expect(sweRows[0]?.evidence?.[0]?.label).toBe('20251141');
  expect(sweRows[1]?.status).toBe('found');
  expect(sweRows[1]?.in_force_wording).toContain('Närmare stadganden om verkställigheten');
  expect(sweRows[1]?.snapshot_variants?.[0]?.label).toBe('20261299');
  expect(sweRows[1]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
  http?.restore();

  // 1501/1993 221 § captured section repeal + unversioned original shape
  const sec221Body = `<body><part eId="part_2"><chapter eId="part_2__chp_22a"><num>22 a luku</num>
    <section eId="part_2__chp_22a__sec_221v20260989" finlex:originalVersion="@20260989" xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <num>221 §</num>
      <content><p><i>221 § on kumottu L:lla <ref href="#entryIntoForce_20260989">6.11.2026/989</ref>, joka tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</i></p></content>
    </section>
    <section eId="part_2__chp_22a__sec_221">
      <num>221 §</num>
      <subsection eId="part_2__chp_22a__sec_221__subsec_1"><content><p>Tarkempia säännöksiä tämän lain täytäntöönpanosta annetaan tarvittaessa asetuksella.</p></content></subsection>
    </section>
  </chapter></part></body>`;
  const { statute: fin1501 } = scenario(
    862,
    { [earliest]: sec221Body, [latest]: sec221Body },
    { '20260989': '2027-01-01', [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const finRun = await runToolContract(filawGetProvision, {
    statute: fin1501,
    asof: '2026-12-07',
    provisions: ['221 §'],
  });
  expectTextParity(finRun);
  const finRows = filawGetProvision.output.parse(finRun.structuredContent).provisions ?? [];
  expect(finRows[0]?.status).toBe('found');
  expect(finRows[0]?.in_force_wording).toContain(
    'Tarkempia säännöksiä tämän lain täytäntöönpanosta',
  );
  expect(finRows[0]?.snapshot_variants?.[0]?.label).toBe('20260989');
  expect(finRows[0]?.snapshot_variants?.[0]?.effective_from).toBe('2027-01-01');
});

it.each([
  ['missing timing.effective_from', 863, undefined],
  ['timing.effective_from equal to versioned start', 864, '2027-01-01'],
  ['timing.effective_from after versioned start', 865, '2028-01-01'],
] as const)(
  'fails closed as ambiguous_element_identity with snapshot_variants when %s',
  async (_label, number, actStart) => {
    const work = `/akn/fi/act/statute-consolidated/2001/${number}`;
    const uri = (label: string) => `${work}/fin@${label}`;
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      ${actStart ? `<finlex:inForce><finlex:dateEntryIntoForce date="${actStart}"/></finlex:inForce>` : ''}
      <finlex:amendedBy>
        <finlex:statuteReference>
          <finlex:ref href="/akn/fi/act/statute/2026/1099">1099/2026</finlex:ref>
          <finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce>
        </finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    const body = `<body><section eId="sec_119"><num>119 §</num>
      <subsection eId="sec_119__subsec_1v20261099" finlex:originalVersion="@20261099" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>New wording.</p></content></subsection>
      <hcontainer name="noteAuthorial"><content><p>L:lla 1099/2026 muutettu 1 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
      <subsection eId="sec_119__subsec_1"><content><p>Original wording.</p></content></subsection>
    </section></body>`;
    http = stubFinlex([
      {
        match: base + uri('latest'),
        respond: () => new Response(expression(uri('20261099'), body, { meta })),
      },
      {
        match: base + uri('20261099'),
        respond: () => new Response(expression(uri('20261099'), body, { meta })),
      },
      { match: `${base}${work}/swe@latest`, respond: new Response(null, { status: 404 }) },
      { match: `${base}${work}/swe@20261099`, respond: new Response(null, { status: 404 }) },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json([{ akn_uri: uri('20261099') }]),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    ]);
    const run = await runToolContract(filawGetProvision, {
      statute: `${number}/2001`,
      asof: '2029-01-01',
      provisions: ['119 § 1 mom.'],
    });
    expectTextParity(run);
    const row = filawGetProvision.output.parse(run.structuredContent).provisions?.[0];
    expect(row?.status).toBe('unresolved');
    expect(row?.unresolved).toEqual([
      { path: 'sec_119__subsec_1', reason: 'ambiguous_element_identity' },
    ]);
    expect(row?.snapshot_variants).toHaveLength(2);
    expect(row?.snapshot_variants?.[0]).toEqual({
      label: '20261099',
      effective_from: '2027-01-01',
      wording: '(1) New wording.',
    });
    expect(row?.snapshot_variants?.[1]?.wording).toBe('(1) Original wording.');
    expect('label' in (row?.snapshot_variants?.[1] ?? {})).toBe(false);
  },
);

it('rejects all-versioned non-subsection collisions, ascending order, and unproven groups while accepting repeal placeholders and temporary sections', async () => {
  // 55/2001 13:7 1 mom.: para_4 (3 a) vs 4)) and para_6 (5 a) vs 6)) collide with no noteAuthorial.
  const paraItems = [
    ['1', '20180377', '1)', 'Ensimmäinen kohta;'],
    ['2', '20220744', '2)', 'Toinen kohta;'],
    ['3', '20180377', '3)', 'Kolmas kohta;'],
    ['4', '20220744', '3 a)', 'Kolmas a kohta;'],
    ['4', '20180377', '4)', 'Neljäs kohta;'],
    ['5', '20180377', '5)', 'Viides kohta;'],
    ['6', '20220744', '5 a)', 'Viides a kohta;'],
    ['6', '20180377', '6)', 'Kuudes kohta;'],
    ['7', '20180377', '7)', 'Seitsemäs kohta;'],
    ['8', '20180377', '8)', 'Kahdeksas kohta;'],
    ['9', '20180377', '9)', 'Yhdeksäs kohta;'],
    ['10', '20180377', '10)', 'Kymmenes kohta;'],
    ['11', '20180377', '11)', 'Yhdestoista kohta;'],
    ['12', '20180377', '12)', 'Kahdestoista kohta;'],
    ['13', '20180377', '13)', 'Kolmastoista kohta;'],
    ['14', '20180377', '14)', 'Neljästoista kohta.'],
  ] as const;
  const subsecXml = `<subsection eId="chp_13__sec_7__subsec_1v20180377">
    <intro eId="chp_13__sec_7__subsec_1v20180377__introv20240942"><p>Poikkeaminen:</p></intro>
    ${paraItems
      .map(
        ([idx, ver, num, txt]) =>
          `<paragraph eId="chp_13__sec_7__subsec_1v20180377__para_${idx}v${ver}"><num>${num}</num><content><p>${txt}</p></content></paragraph>`,
      )
      .join('')}
  </subsection>`;
  const body55 = `<body><chapter eId="chp_13"><num>13 luku</num><section eId="chp_13__sec_7"><num>7 §</num>${subsecXml}</section></chapter></body>`;
  const [doc55] = parseDocuments(
    expression('/akn/fi/act/statute-consolidated/2001/55/fin@20240942', body55),
  );
  const paras55 = desc(doc55, 'paragraph');
  expect(paras55).toHaveLength(16);
  expect(versionGroup([paras55[3]!, paras55[4]!])).toBeUndefined();
  expect(versionGroup([paras55[6]!, paras55[7]!])).toBeUndefined();
  expect(logicalSiblings(paras55)).toHaveLength(16);

  const { statute: statute55 } = scenario(
    870,
    { '20180377': body55, '20220744': body55, '20240942': body55, [latest]: body55 },
    {
      '20180377': '2018-06-01',
      '20220744': '2022-08-01',
      '20240942': '2025-01-01',
      [latest]: '2025-01-01',
    },
  );
  for (const params of [{ asof: '2026-12-07' }, { version: latest }] as const) {
    const run = await runToolContract(filawGetProvision, {
      statute: statute55,
      ...params,
      provisions: ['13:7 1 mom.'],
    });
    expectTextParity(run);
    const [row] = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    expect(row?.status).toBe('found');
    expect(row?.unresolved).toBeUndefined();
    const text = row?.in_force_wording ?? row?.markdown ?? '';
    for (const marker of [
      '1\\)',
      '2\\)',
      '3\\)',
      '3 a)',
      '4\\)',
      '5\\)',
      '5 a)',
      '6\\)',
      '7\\)',
      '8\\)',
      '9\\)',
      '10\\)',
      '11\\)',
      '12\\)',
      '13\\)',
      '14\\)',
    ]) {
      expect(text).toContain(marker);
    }
    expect(row?.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ act: '744/2022', effective_from: '2022-08-01' }),
        expect.objectContaining({ act: '377/2018', effective_from: '2018-06-01' }),
      ]),
    );
  }
  http?.restore();

  // 1290/2002 2 a:9 1 mom. (1 a) vs 2)), 39-001/1889 44:1 1 mom. para_11 (11) + wrap-up),
  // ascending all-versioned collisions, and unproven adjacent all-versioned sections.
  const [unitDoc] = parseDocuments(
    expression(
      '/akn/fi/act/statute-consolidated/2002/1290/fin@20261275',
      `<body>
        <chapter eId="chp_2a"><num>2 a luku</num>
          <section eId="chp_2a__sec_9"><num>9 §</num>
            <subsection eId="chp_2a__sec_9__subsec_1">
              <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20251416"><num>1 a)</num><content><p>Added item.</p></content></paragraph>
              <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102"><num>2)</num><content><p>Existing item.</p></content></paragraph>
            </subsection>
          </section>
        </chapter>
        <chapter eId="chp_44"><num>44 luku</num>
          <section eId="chp_44__sec_1"><num>1 §</num>
            <subsection eId="chp_44__sec_1__subsec_1">
              <paragraph eId="chp_44__sec_1__subsec_1__para_11v20261275"><num>11)</num><content><p>Item eleven,</p></content></paragraph>
              <hcontainer name="noteAuthorial"><content><p>L:lla 1275/2026 lisätty 11 kohta tulee voimaan 20.1.2027.</p></content></hcontainer>
              <paragraph eId="chp_44__sec_1__subsec_1__para_11v20180217"><content><p>taikka niiden nojalla annetun säännöksen vastaisesti.</p></content></paragraph>
            </subsection>
          </section>
        </chapter>
        <chapter eId="chp_99"><num>99 luku</num>
          <section eId="chp_99__sec_1v20200001"><num>1 §</num><content><p>Older first.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>L:lla 2/2025 muutettu 1 § tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="chp_99__sec_1v20250002"><num>1 §</num><content><p>Newer second (ascending).</p></content></section>
          <section eId="chp_99__sec_2v20250002"><num>2 §</num><content><p>No note newer.</p></content></section>
          <section eId="chp_99__sec_2v20200001"><num>2 §</num><content><p>No note older.</p></content></section>
        </chapter>
        <chapter eId="chp_92"><num>92 luku</num>
          <section eId="chp_92__sec_92"><num>92 §</num>
            <subsection eId="chp_92__sec_92__subsec_1">
              <paragraph eId="chp_92__sec_92__subsec_1__para_9v20261299"><content><p><i>9 kohta on kumottu L:lla 21.12.2026/1299, joka tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</i></p></content></paragraph>
              <paragraph eId="chp_92__sec_92__subsec_1__para_9v20021360"><num>9)</num><content><p>maahanmuuttajan erityistuki;</p></content></paragraph>
              <paragraph eId="chp_92__sec_92__subsec_1__para_10v20261299"><content><p><i>10 kohta on kumottu L:lla 21.12.2026/1299, joka tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</i></p></content></paragraph>
              <paragraph eId="chp_92__sec_92__subsec_1__para_10v20080946"><num>10)</num><content><p>ammattitutkintostipendi;</p></content></paragraph>
            </subsection>
          </section>
          <section eId="chp_92__sec_9av20260547"><num>9 a §</num><content><p>Permanent 2027.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>L:lla 547/2026 lisätty 9 a § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <section eId="chp_92__sec_9av20250390"><num>9 a §</num><content><p>Temp 2026.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>L:lla 390/2025 lisätty 9 a § on väliaikaisesti voimassa 1.1.2026–31.12.2026.</p></content></hcontainer>
          <section eId="chp_92__sec_9av20231194"><num>9 a §</num><content><p>Temp 2024.</p></content></section>
          <section eId="chp_92__sec_64av20240702"><num>64 a §</num><content><p>Temp 2026-2029.</p></content></section>
          <hcontainer name="noteAuthorial"><content><p>64 a § har tillfogats genom L 702/2024, som gäller temporärt 1.1.2026–31.12.2029.</p></content></hcontainer>
          <section eId="chp_92__sec_64av20201205"><num>64 a §</num><content><p>Temp 2021-2025.</p></content></section>
        </chapter>
      </body>`,
    ),
  );
  const byPath = (p: string) =>
    desc(unitDoc, 'paragraph')
      .concat(desc(unitDoc, 'section'))
      .filter((el) => elementPath(el) === p);
  expect(versionGroup(byPath('chp_2a__sec_9__subsec_1__para_2'))).toBeUndefined();
  expect(logicalSiblings(byPath('chp_2a__sec_9__subsec_1__para_2'))).toHaveLength(2);
  expect(versionGroup(byPath('chp_44__sec_1__subsec_1__para_11'))).toBeUndefined();
  expect(versionGroup(byPath('chp_99__sec_1'))).toBeUndefined();
  expect(versionGroup(byPath('chp_99__sec_2'))).toBeUndefined();
  expect(versionGroup(byPath('chp_92__sec_92__subsec_1__para_9'))?.map((x) => x.label)).toEqual([
    '20261299',
    '20021360',
  ]);
  expect(versionGroup(byPath('chp_92__sec_92__subsec_1__para_10'))?.map((x) => x.label)).toEqual([
    '20261299',
    '20080946',
  ]);
  expect(versionGroup(byPath('chp_92__sec_9a'))?.map((x) => x.label)).toEqual([
    '20260547',
    '20250390',
    '20231194',
  ]);
  expect(versionGroup(byPath('chp_92__sec_64a'))?.map((x) => x.label)).toEqual([
    '20240702',
    '20201205',
  ]);
});

it('matches longest scoped_dates path and wires scoped effective_to in cite()', async () => {
  // 1535/1992 702/2024 shape (<part>-prefixed): general 2025-01-01, 53 c § 2026-01-01, 64 a § 2026-01-01..2029-12-31.
  // Plus a chapter 9 section 10 vs 10 § 5 mom. longest-path specificity check.
  const body = `<body>
    <part eId="part_3"><num>III OSA</num>
      <chapter eId="part_3__chp_2"><num>2 luku</num>
        <section eId="part_3__chp_2__sec_53cv20240702"><num>53 c §</num><content><p>New 53 c text.</p></content></section>
      </chapter>
      <chapter eId="part_3__chp_3"><num>3 luku</num>
        <section eId="part_3__chp_3__sec_58"><num>58 §</num>
          <subsection eId="part_3__chp_3__sec_58__subsec_6v20240702"><content><p><i>6 momentti on kumottu L:lla 5.12.2024/702.</i></p></content></subsection>
          <subsection eId="part_3__chp_3__sec_58__subsec_6"><content><p>Old 58 § 6 mom.</p></content></subsection>
        </section>
      </chapter>
      <chapter eId="part_3__chp_4"><num>4 luku</num>
        <section eId="part_3__chp_4__sec_64av20240702"><num>64 a §</num><content><p>Temp 64 a text.</p></content></section>
        <hcontainer name="noteAuthorial"><content><p>L:lla 702/2024 lisätty 64 a § on väliaikaisesti voimassa 1.1.2026–31.12.2029.</p></content></hcontainer>
        <section eId="part_3__chp_4__sec_64av20201205"><num>64 a §</num><content><p>Previous 64 a text.</p></content></section>
      </chapter>
      <chapter eId="part_3__chp_9"><num>9 luku</num>
        <section eId="part_3__chp_9__sec_10v20181319"><num>10 §</num>
          <subsection eId="part_3__chp_9__sec_10v20181319__subsec_1v20181319"><content><p>Sub 1 text.</p></content></subsection>
          <subsection eId="part_3__chp_9__sec_10v20181319__subsec_5v20181319">
            <paragraph eId="part_3__chp_9__sec_10v20181319__subsec_5v20181319__para_1v20181319"><num>1)</num><content><p>Sub 5 item 1.</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
    </part>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20240702"><content>
      <p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2025. Lain 53 c § tulee voimaan 1 päivänä tammikuuta 2026. Lain 64 a § tulee voimaan 1 päivänä tammikuuta 2026 ja on voimassa 31 päivään joulukuuta 2029.</p>
    </content></hcontainer>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20181319"><content>
      <p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2019. Lain 9 luvun 10 § tulee voimaan 1 päivänä helmikuuta 2019 ja on voimassa 31 päivään joulukuuta 2021. Lain 9 luvun 10 §:n 5 momentti tulee kuitenkin voimaan 1 päivänä huhtikuuta 2019.</p>
    </content></hcontainer>
  </body>`;
  const { statute } = scenario(
    871,
    { '20201205': body, '20240702': body, [latest]: body },
    {
      '20181319': '2019-01-01',
      '20201205': '2021-01-01',
      '20240702': '2025-01-01',
      [latest]: '2025-01-01',
    },
  );
  const runActive = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-07',
    provisions: ['58 § 6 mom.', '53 c §', '64 a §', '9:10 1 mom.', '9:10 5 mom. 1 kohta'],
  });
  expectTextParity(runActive);
  const activeRows = filawGetProvision.output.parse(runActive.structuredContent).provisions ?? [];
  expect(activeRows[0]).toMatchObject({
    status: 'repealed',
    evidence: [
      expect.objectContaining({
        label: '20240702',
        effective_from: '2025-01-01',
        effective_to: undefined,
      }),
    ],
  });
  expect(activeRows[1]).toMatchObject({
    status: 'found',
    evidence: [
      expect.objectContaining({
        label: '20240702',
        effective_from: '2026-01-01',
        effective_to: undefined,
      }),
    ],
  });
  expect(activeRows[2]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Temp 64 a text.'),
    evidence: [
      expect.objectContaining({
        label: '20240702',
        effective_from: '2026-01-01',
        effective_to: '2029-12-31',
      }),
    ],
  });
  // 9:10 1 mom. inherits section 10's scoped end (2021-12-31) -> unconfirmed_restoration in 2026.
  expect(activeRows[3]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'part_3__chp_9__sec_10__subsec_1', reason: 'unconfirmed_restoration' }],
    evidence: [
      expect.objectContaining({ effective_from: '2019-02-01', effective_to: '2021-12-31' }),
    ],
  });
  // 9:10 5 mom. 1 kohta matches the longer subsec_5 path (2019-04-01, no end) -> found in 2026!
  expect(activeRows[4]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Sub 5 item 1.'),
    evidence: [expect.objectContaining({ effective_from: '2019-04-01', effective_to: undefined })],
  });

  // After 2029-12-31, 64 a § expires to unconfirmed_restoration.
  const runExpired = await runToolContract(filawGetProvision, {
    statute,
    asof: '2030-01-01',
    provisions: ['64 a §'],
  });
  expectTextParity(runExpired);
  expect(runExpired.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: 'part_3__chp_4__sec_64a', reason: 'unconfirmed_restoration' }],
      },
    ],
  });
});

it('preserves snapshot_wording and descendant branch resolution when a chosen variant resolves with an issue (#64)', async () => {
  // 1) Versioned active subsection variant hits conflicting_effect alongside pending 20261299.
  // 2) Unversioned original subsection variant hits conflicting_effect alongside pending 20261299.
  // 3) Version-group section whose chosen active variant has a section-level conflicting_effect:
  //    descendant 1 mom. still resolves with branch; pending-only 2 mom. resolves not_yet_in_force.
  const competingAct = '/akn/fi/act/statute/2025/500/fin@';
  const body = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_127c"><num>127 c §</num>
      <subsection eId="chp_1__sec_127c__subsec_1v20261299"><content><p>Pending 2027 text.</p></content></subsection>
      <hcontainer name="noteAuthorial"><content><p>L:lla 1299/2026 muutettu 1 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
      <subsection eId="chp_1__sec_127c__subsec_1v20250600"><content><p>Active versioned text.</p></content></subsection>
      <subsection eId="chp_1__sec_127c__subsec_2v20261299"><content><p>Pending sub 2.</p></content></subsection>
      <hcontainer name="noteAuthorial"><content><p>L:lla 1299/2026 muutettu 2 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
      <subsection eId="chp_1__sec_127c__subsec_2"><content><p><i>2 momentti on kumottu L:lla <ref href="#entryIntoForce_bad">1/2020</ref>.</i></p></content></subsection>
    </section>
    <section eId="chp_1__sec_10v20261299"><num>10 §</num>
      <subsection eId="chp_1__sec_10v20261299__subsec_2v20261299"><content><p>Pending-only sec 10 sub 2.</p></content></subsection>
    </section>
    <hcontainer name="noteAuthorial"><content><p>L:lla 1299/2026 muutettu 10 § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
    <section eId="chp_1__sec_10v20250600"><num>10 §</num>
      <subsection eId="chp_1__sec_10v20250600__subsec_1v20230001"><content><p>Active sec 10 sub 1.</p></content></subsection>
    </section>
  </chapter></body>`;
  const { statute } = scenario(
    872,
    { '20230001': body, '20250600': body, [latest]: body },
    {
      '20230001': '2023-01-01',
      '20250500': '2025-07-01',
      '20250600': '2025-06-01',
      '20261299': '2027-01-01',
      [latest]: '2024-01-01',
    },
    [{ match: base + competingAct, respond: new Response(null, { status: 404 }) }],
  );
  // 20250600 hits conflicting_effect against unserved 20250500; 1:10 1 mom. (only in active branch,
  // version 20230001) and 1:10 2 mom. (only in pending 20261299 branch) exercise parent.variant paths.
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: ['1:127 c 1 mom.', '1:10 1 mom.', '1:10 2 mom.'],
  });
  expectTextParity(run);
  const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
  expect(rows[0]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_127c__subsec_1', reason: 'conflict_not_checked' }],
    snapshot_wording: '(1) Active versioned text.',
    snapshot_variants: [
      { label: '20261299', effective_from: '2027-01-01', wording: '(1) Pending 2027 text.' },
    ],
  });
  // Descendant 1:10 1 mom. resolves cleanly inside the chosen active section branch even though chp_1__sec_10 itself has conflicting_effect.
  expect(rows[1]).toMatchObject({
    status: 'found',
    in_force_wording: '(1) Active sec 10 sub 1.',
  });
  // Pending-only descendant 1:10 2 mom. falls through to pending 20261299 branch instead of failing early on parent's conflicting_effect.
  expect(rows[2]).toMatchObject({
    status: 'not_yet_in_force',
    snapshot_wording: '(2) Pending-only sec 10 sub 2.',
  });

  // Unversioned original chosen branch hitting an element-level issue (state: 'snapshot', label: undefined)
  // still emits snapshot_wording alongside pending snapshot_variants.
  const runOrig = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: ['1:127 c 2 mom.'],
  });
  expectTextParity(runOrig);
  const [origRow] = filawGetProvision.output.parse(runOrig.structuredContent).provisions ?? [];
  expect(origRow).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_127c__subsec_2', reason: 'missing_commencement' }],
    snapshot_wording: expect.stringContaining('2 momentti on kumottu'),
    snapshot_variants: [
      { label: '20261299', effective_from: '2027-01-01', wording: '(2) Pending sub 2.' },
    ],
  });

  // Exact read still omits snapshot_wording and exposes all variants in snapshot_variants.
  const runExact = await runToolContract(filawGetProvision, {
    statute,
    version: latest,
    provisions: ['1:127 c 1 mom.'],
  });
  expectTextParity(runExact);
  const [exactRow] = filawGetProvision.output.parse(runExact.structuredContent).provisions ?? [];
  expect(exactRow?.snapshot_wording).toBeUndefined();
  expect(exactRow?.snapshot_variants).toHaveLength(2);
});

it('places composed subsection markers on their own block before pipe tables (#67) and skips noteAuthorial in dated resolution (#69)', async () => {
  // 1) Subsection whose composed dated body starts with a pipe table (triggered by skipping a direct noteAuthorial).
  // 2) Section with a variant group + note_1 (1050/2018 24 § shape).
  // 3) Section with NO variant group whose only direct noteAuthorial sits beside unchanged statutory children.
  // 4) Chapter with a direct newly added noteAuthorial (1050/2018 5 luku shape) and an <hcontainer name="omission">.
  const body = `<body><chapter eId="chp_4"><num>4 luku</num>
    <hcontainer eId="note_3" name="noteAuthorial"><content><p>L:lla 1219/2026 muutettu 24 § tulee voimaan 1.1.2027.</p></content></hcontainer>
    <section eId="chp_4__sec_24"><num>24 §</num><heading>Hallinnollinen seuraamusmaksu</heading>
      <subsection eId="chp_4__sec_24__subsec_1v20231225"><content><p>Ensimmäinen momentti.</p></content></subsection>
      <subsection eId="chp_4__sec_24__subsec_5v20261219"><content><p>Tuleva viides momentti.</p></content></subsection>
      <hcontainer eId="note_1" name="noteAuthorial"><content><p>L:lla 1219/2026 muutettu 5 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
      <subsection eId="chp_4__sec_24__subsec_5"><content><p>Nykyinen viides momentti.</p></content></subsection>
    </section>
    <section eId="chp_4__sec_25v20231225"><num>25 §</num>
      <subsection eId="chp_4__sec_25v20231225__subsec_1v20231225">
        <content><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></content>
        <hcontainer eId="note_2" name="noteAuthorial"><content><p>Toimituksellinen huomautus taulukkomomentissa.</p></content></hcontainer>
      </subsection>
      <hcontainer eId="note_4" name="noteAuthorial"><content><p>Toimituksellinen huomautus muuttumattomassa pykälässä.</p></content></hcontainer>
    </section>
    <section eId="chp_4__sec_26v20231225"><num>26 §</num>
      <hcontainer name="omission"><content><p>...</p></content></hcontainer>
      <subsection eId="chp_4__sec_26v20231225__subsec_2v20231225"><content><p>Toinen momentti.</p></content></subsection>
    </section>
  </chapter></body>`;
  const { statute } = scenario(
    873,
    { '20231225': body, [latest]: body },
    { '20231225': '2024-01-01', '20261219': '2027-01-01', [latest]: '2026-01-01' },
  );
  const dated = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: ['4:24', '4:25', '4:25 1 mom.', '4:26'],
  });
  expectTextParity(dated);
  const rows = filawGetProvision.output.parse(dated.structuredContent).provisions ?? [];
  expect(rows[0]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Nykyinen viides momentti.'),
  });
  expect(rows[0]?.in_force_wording).not.toContain('Aiempi sanamuoto');
  expect(rows[0]?.snapshot_wording).toContain('Aiempi sanamuoto');
  expect(rows[0]?.evidence?.some((e) => e.path.includes('note_'))).toBe(false);

  // Unchanged statutory children + direct noteAuthorial: excluded from in_force_wording, retained in snapshot_wording.
  expect(rows[1]?.status).toBe('found');
  expect(rows[1]?.in_force_wording).not.toContain('Toimituksellinen huomautus');
  expect(rows[1]?.snapshot_wording).toContain('Toimituksellinen huomautus muuttumattomassa');
  expect(rows[1]?.evidence?.some((e) => e.path.includes('note_'))).toBe(false);

  // #67: Composed dated subsection starting with a pipe table places (1) on its own block.
  expect(rows[2]?.status).toBe('found');
  expect(rows[2]?.in_force_wording).toMatch(/^\(1\)\n\n\| A \| B \|/);
  expect(rows[2]?.in_force_wording).not.toContain('Toimituksellinen huomautus');

  // Non-noteAuthorial <hcontainer name="omission"> stays intact.
  expect(rows[3]?.status).toBe('found');
  expect(rows[3]?.in_force_wording).toContain('– – –');

  // Outline marks 24 § and chapter 4 effective without note_3 missing_predecessor.
  const outline = await runToolContract(filawGetStatute, { statute, asof: '2026-12-25' });
  expectTextParity(outline);
  const ch4 = filawGetStatute.output.parse(outline.structuredContent).chapters?.[0];
  expect(ch4?.sections?.find((s) => s.address?.section === '24')).toMatchObject({
    state: 'effective',
    unresolved: [],
  });
});

it('settles unmapped staggered commencements once settled_from passes across resolve, resolveVersions, resolveAnnex, and listAmendments (#70, #85)', async () => {
  // Act-wide unmapped staggered act (starts 2015-12-22, settled_from 2018-12-22 via cross-heading repeal)
  // plus 1022/2006 1308/2015 annex exception on Liite 1, a version group where older settled variant precedes
  // newer variant, and an inverted variant pair where older settled_from >= newer effective_from.
  const body = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_1v20151308"><num>1 §</num><content><p>Settled unmapped section.</p></content></section>
    <section eId="chp_1__sec_2v20251349"><num>2 §</num><content><p>Newer variant 2026.</p></content></section>
    <hcontainer name="noteAuthorial"><content><p>L:lla 1349/2025 muutettu 2 § tuli voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
    <section eId="chp_1__sec_2v20151308"><num>2 §</num><content><p>Older settled variant.</p></content></section>
    <section eId="chp_1__sec_3v20180500"><num>3 §</num><content><p>Newer variant 2018-06-01.</p></content></section>
    <hcontainer name="noteAuthorial"><content><p>L:lla 500/2018 muutettu 3 § tuli voimaan 1.6.2018. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
    <section eId="chp_1__sec_3v20151308"><num>3 §</num><content><p>Older variant whose settled_from (2018-12-22) exceeds 2018-06-01.</p></content></section>
    <section eId="chp_1__sec_4v20240999"><num>4 §</num><content><p>Future settled_from 2099.</p></content></section>
  </chapter>
  <hcontainer name="attachments">
    <hcontainer name="attachment" eId="attachment_1"><heading>Liite 1</heading><content><p>Annex 1 wording <ref href="#entryIntoForce_20151309">(1309/2015)</ref>.</p></content></hcontainer>
  </hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20151308"><content>
    <p>Tämä asetus tulee voimaan 22 päivänä joulukuuta 2015.</p>
    <p>Asetuksen 1 §:n edellä olevan väliotsikon kumoaminen tulee kuitenkin voimaan 22 päivänä joulukuuta 2018.</p>
  </content></hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20151309"><content>
    <p>Tämä asetus tulee voimaan 22 päivänä joulukuuta 2015.</p>
    <p>Liitteen 1 kohdan C2 aineiden 34–45 ympäristönlaatunormit tulevat kuitenkin voimaan 22 päivänä joulukuuta 2018.</p>
  </content></hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20240999"><content>
    <p>Tämä asetus tulee voimaan 1 päivänä tammikuuta 2024.</p>
    <p>Eräät säännökset tulevat kuitenkin voimaan 1 päivänä tammikuuta 2099.</p>
  </content></hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20251349"><content>
    <p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2026.</p>
  </content></hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20180500"><content>
    <p>Tämä laki tulee voimaan 1 päivänä kesäkuuta 2018.</p>
  </content></hcontainer>
  </body>`;
  const { statute } = scenario(
    874,
    {
      '20151308': body,
      '20151309': body,
      '20180500': body,
      '20240999': body,
      '20251349': body,
      [latest]: body,
    },
    {
      '20151308': '2015-12-22',
      '20151309': '2015-12-22',
      '20180500': '2018-06-01',
      '20240999': '2024-01-01',
      '20251349': '2026-01-01',
      [latest]: '2026-01-01',
    },
  );
  // Before settled_from (2018-12-21): unmapped scoped row and scoped annex stay unresolved.
  const before = await runToolContract(filawGetProvision, {
    statute,
    asof: '2018-12-21',
    provisions: ['1:1', '1:2'],
  });
  expectTextParity(before);
  expect(before.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: 'chp_1__sec_1', reason: 'staggered_or_conditional_commencement' }],
      },
      {
        status: 'unresolved',
        unresolved: [{ path: 'chp_1__sec_2', reason: 'ambiguous_element_identity' }],
      },
    ],
  });
  const annexBefore = await runToolContract(filawGetStatute, {
    statute,
    asof: '2018-12-21',
    part: 'attachment_1',
  });
  expectTextParity(annexBefore);
  expect(filawGetStatute.output.parse(annexBefore.structuredContent).annexes?.[0]).toMatchObject({
    state: 'unresolved',
    unresolved: [{ path: 'attachment_1', reason: 'staggered_or_conditional_commencement' }],
  });

  // On/after settled_from (2026-12-25): 1:1 and 1:2 resolve found, omitting misleading effective_from on
  // the settled unmapped 20151308 row while retaining commencement_label (#85), and Liite 1 does the same (F3);
  // 1:3 still fails closed ambiguous_element_identity because 2018-12-22 >= 2018-06-01.
  const after = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: ['1:1', '1:2', '1:3', '1:4'],
  });
  expectTextParity(after);
  const afterParsed = filawGetProvision.output.parse(after.structuredContent);
  const afterRows = afterParsed.provisions ?? [];
  expect(afterRows[0]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Settled unmapped section.'),
    evidence: [expect.objectContaining({ label: '20151308', commencement_label: '20151308' })],
  });
  expect(afterRows[0]?.evidence?.[0]?.effective_from).toBeUndefined();
  expect(afterParsed.commencement_blocks?.['20151308']).toContain('22 päivänä joulukuuta 2018');
  expect(afterRows[1]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Newer variant 2026.'),
  });
  expect(afterRows[2]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_3', reason: 'ambiguous_element_identity' }],
  });
  expect(afterRows[3]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_4', reason: 'staggered_or_conditional_commencement' }],
  });
  const annexAfter = await runToolContract(filawGetStatute, {
    statute,
    asof: '2026-12-25',
    part: 'attachment_1',
  });
  expectTextParity(annexAfter);
  const annexParsed = filawGetStatute.output.parse(annexAfter.structuredContent);
  expect(annexParsed.annexes?.[0]).toMatchObject({
    state: 'effective',
    evidence: [expect.objectContaining({ label: '20151309', commencement_label: '20151309' })],
  });
  expect(annexParsed.annexes?.[0]?.evidence?.[0]?.effective_from).toBeUndefined();

  // filaw_list_amendments: 1308/2015 is in_force (settled_from 2018-12-22 <= today), 999/2024 is unknown (settled_from 2099-01-01 > today).
  const list = await runToolContract(filawListAmendments, { statute });
  expectTextParity(list);
  const listRows = filawListAmendments.output.parse(list.structuredContent).rows ?? [];
  expect(listRows.find((r) => r.act === '1308/2015')).toMatchObject({
    status: 'in_force',
    effective_from: ['2015-12-22'],
  });
  expect(listRows.find((r) => r.act === '999/2024')).toMatchObject({
    status: 'unknown',
    effective_from: ['2024-01-01'],
  });
  http?.restore();

  // Swedish 1022/2006 shape: 1308/2015 settled annex decree + 342/2009 subordinate transition clause.
  const sweBody = `<body><chapter eId="chp_1"><num>1 kap.</num>
    <section eId="chp_1__sec_1v20151308"><num>1 §</num><content><p>Förordningsbestämmelse.</p></content></section>
    <section eId="chp_1__sec_2v20090342"><num>2 §</num><content><p>Övergångsbestämmelse.</p></content></section>
  </chapter>
  <hcontainer name="attachments">
    <hcontainer name="attachment" eId="attachment_1"><heading>Bilaga 1</heading><content><p>Bilaga 1 text <ref href="#entryIntoForce_20151308">(1308/2015)</ref>.</p></content></hcontainer>
  </hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20151308"><content>
    <p>Denna förordning träder i kraft den 22 december 2015.</p>
    <p>Miljökvalitetsnormerna för ämnena 34–45 i punkt C2 i bilaga 1 träder dock i kraft den 22 december 2018.</p>
  </content></hcontainer>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20090342"><content>
    <p>Denna förordning träder i kraft den 1 juni 2009.</p>
    <p>På ärenden som är anhängiga när denna förordning träder i kraft tillämpas de bestämmelser som gällde vid ikraftträdandet.</p>
  </content></hcontainer></body>`;
  const { statute: sweStatute } = scenario(
    876,
    { '20090342': sweBody, '20151308': sweBody, [latest]: sweBody },
    { '20090342': '2009-06-01', '20151308': '2015-12-22', [latest]: '2025-01-01' },
    [
      {
        match: `${base}/akn/fi/act/statute/2001/876/swe@`,
        respond: new Response(null, { status: 404 }),
      },
    ],
    'swe',
  );
  const sweList = await runToolContract(filawListAmendments, {
    statute: sweStatute,
    language: 'swe',
  });
  expectTextParity(sweList);
  const sweListRows = filawListAmendments.output.parse(sweList.structuredContent).rows ?? [];
  expect(sweListRows.find((r) => r.act === '1308/2015')?.status).toBe('in_force');
  expect(sweListRows.find((r) => r.act === '342/2009')?.status).toBe('in_force');
  const sweProv = await runToolContract(filawGetProvision, {
    statute: sweStatute,
    language: 'swe',
    asof: '2026-12-25',
    provisions: ['1:1', '1:2'],
  });
  expectTextParity(sweProv);
  expect(sweProv.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'found',
        in_force_wording: expect.stringContaining('Förordningsbestämmelse.'),
        evidence: [expect.objectContaining({ effective_from: '2015-12-22' })],
      },
      { status: 'found', in_force_wording: expect.stringContaining('Övergångsbestämmelse.') },
    ],
  });
  const sweAnnex = await runToolContract(filawGetStatute, {
    statute: sweStatute,
    language: 'swe',
    asof: '2026-12-25',
    part: 'attachment_1',
  });
  expectTextParity(sweAnnex);
  const sweAnnexParsed = filawGetStatute.output.parse(sweAnnex.structuredContent);
  expect(sweAnnexParsed.annexes?.[0]).toMatchObject({
    state: 'effective',
    evidence: [expect.objectContaining({ label: '20151308', commencement_label: '20151308' })],
  });
  expect(sweAnnexParsed.annexes?.[0]?.evidence?.[0]?.effective_from).toBeUndefined();
});

it('uses enactedScopeCovers for chapter ranges including suffixed chapters (2 c in 2–4) and Criminal Code conflicts (#71)', async () => {
  const rangeAct = '/akn/fi/act/statute/2022/875/fin@';
  const body = `<body>
    <chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1v${latest}"><num>1 §</num><content><p>Chp 1 text.</p></content></section></chapter>
    <chapter eId="chp_2c"><num>2 c luku</num><section eId="chp_2c__sec_1v${latest}"><num>1 §</num><content><p>Chp 2 c text.</p></content></section></chapter>
    <chapter eId="chp_5"><num>5 luku</num><section eId="chp_5__sec_1v${latest}"><num>1 §</num><content><p>Chp 5 text.</p></content></section></chapter>
  </body>`;
  const { statute } = scenario(
    875,
    { [earliest]: body, [latest]: body },
    { [earliest]: '2023-01-01', '20220875': '2025-06-01', [latest]: '2025-01-01' },
    [
      {
        match: base + rangeAct,
        respond: new Response(
          expression(
            rangeAct,
            `<preamble><formula name="enactingClause">
              <blockContainer><block name="repeals"><i>kumotaan</i> 2–4 luvun määräykset, sekä</block></blockContainer>
              <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 1 § seuraavasti:</block></blockContainer>
            </formula></preamble>
            <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num><content><p>Other.</p></content></section></chapter></hcontainer></body>`,
          ),
        ),
      },
    ],
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-07-01',
    provisions: ['1:1', '2 c:1', '5:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      { status: 'found', in_force_wording: expect.stringContaining('Chp 1 text.') },
      {
        status: 'unresolved',
        unresolved: [{ path: 'chp_2c__sec_1', reason: 'conflicting_effect' }],
      },
      { status: 'found', in_force_wording: expect.stringContaining('Chp 5 text.') },
    ],
  });
  http?.restore();

  // Criminal Code (39-001/1889) end-to-end: 21:6, 10:1, 24:3 resolve found while 8:1 2 mom. 4 kohta
  // retains conflicting_effect against 1718/2015 and rules out 27/2016 and 1087/2015.
  const ccWork = '/akn/fi/act/statute-consolidated/1889/39-001';
  const ccUri = (l: string) => `${ccWork}/fin@${l}`;
  const ccBody = `<preface><p><docTitle>Rikoslaki</docTitle></p></preface><body>
    <chapter eId="chp_8v20030297"><num>8 luku</num>
      <section eId="chp_8v20030297__sec_1v20030297"><num>1 §</num>
        <subsection eId="chp_8v20030297__sec_1v20030297__subsec_2v20051161">
          <paragraph eId="chp_8v20030297__sec_1v20030297__subsec_2v20051161__para_4v20160441"><num>4)</num><content><p>Kaksi vuotta.</p></content></paragraph>
        </subsection>
      </section>
    </chapter>
    <chapter eId="chp_10v20010875"><num>10 luku</num>
      <section eId="chp_10v20010875__sec_1v20010875"><num>1 §</num><content><p>Menettämisseuraamuksen yleiset edellytykset.</p></content></section>
    </chapter>
    <chapter eId="chp_21v19950578"><num>21 luku</num>
      <section eId="chp_21v19950578__sec_6v20010654"><num>6 §</num><content><p>Törkeä pahoinpitely.</p></content></section>
    </chapter>
    <chapter eId="chp_24v20000531"><num>24 luku</num>
      <section eId="chp_24v20000531__sec_3v20050585"><num>3 §</num><content><p>Julkisrauhan rikkominen.</p></content></section>
    </chapter>
  </body>`;
  const ccMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="1894-04-14"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2000/1285">1285/2000</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2002-07-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2001/480">480/2001</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2001-10-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2001/654">654/2001</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2001-09-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2001/875">875/2001</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2002-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2003/297">297/2003</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2006-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2005/585">585/2005</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2005-09-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2015/1087">1087/2015</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2017-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2015/1718">1718/2015</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2016-12-30"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2016/27">27/2016</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2023-06-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2016/441">441/2016</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="2016-06-20"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;
  const enacted = (actUri: string, clause: string, chapters: string) => ({
    match: base + actUri,
    respond: new Response(
      expression(
        actUri,
        `<preamble><formula name="enactingClause">${clause}</formula></preamble><body><hcontainer name="statuteProvisionsWrapper">${chapters}</hcontainer></body>`,
      ),
    ),
  });
  http = stubFinlex([
    {
      match: base + ccUri('latest'),
      respond: new Response(expression(ccUri('20160441'), ccBody, { meta: ccMeta })),
    },
    { match: `${base}${ccWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
    { match: `${base}${ccWork}/swe@20160441`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: ccUri('20160441') }]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: base + ccUri('20160441'),
      respond: new Response(expression(ccUri('20160441'), ccBody, { meta: ccMeta })),
    },
    enacted(
      '/akn/fi/act/statute/2001/480/fin@',
      '<blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 38 luvun 9 §:n 1 kohta seuraavasti:</block></blockContainer>',
      '<chapter><num>38 luku</num><section><num>9 §</num></section></chapter>',
    ),
    enacted(
      '/akn/fi/act/statute/2000/1285/fin@',
      '<blockContainer><block name="insertions"><i>lisätään</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 15 lukuun uusi 12 a § seuraavasti:</block></blockContainer>',
      '<chapter><num>15 luku</num><section><num>12 a §</num></section></chapter>',
    ),
    enacted(
      '/akn/fi/act/statute/2003/297/fin@',
      '<blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 8 luku siihen myöhemmin tehtyine muutoksineen seuraavasti:</block></blockContainer>',
      '<chapter><num>8 luku</num><section><num>1 §</num></section></chapter>',
    ),
    enacted(
      '/akn/fi/act/statute/2015/1087/fin@',
      '<blockContainer><block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 17 luvun 6 § seuraavasti:</block></blockContainer>',
      '<chapter><num>17 luku</num><section><num>6 §</num></section></chapter>',
    ),
    enacted(
      '/akn/fi/act/statute/2016/27/fin@',
      '<blockContainer><block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 15 luvun 12 § ja 49 luvun 2 § seuraavasti:</block></blockContainer>',
      '<chapter><num>15 luku</num><section><num>12 §</num></section></chapter><chapter><num>49 luku</num><section><num>2 §</num></section></chapter>',
    ),
    enacted(
      '/akn/fi/act/statute/2015/1718/fin@',
      '<blockContainer><block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39-001">39/1889</affectedDocument>) 8 luvun 1 § seuraavasti:</block></blockContainer>',
      '<chapter><num>8 luku</num><section><num>1 §</num></section></chapter>',
    ),
  ]);
  const ccRun = await runToolContract(filawGetProvision, {
    statute: '39-001/1889',
    asof: '2026-12-25',
    provisions: ['21:6', '10:1', '24:3', '8:1 2 mom. 4 kohta'],
  });
  expectTextParity(ccRun);
  const ccRows = filawGetProvision.output.parse(ccRun.structuredContent).provisions ?? [];
  expect(ccRows[0]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Törkeä pahoinpitely.'),
  });
  expect(ccRows[1]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Menettämisseuraamuksen'),
  });
  expect(ccRows[2]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Julkisrauhan rikkominen.'),
  });
  expect(ccRows[3]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_8__sec_1__subsec_2__para_4', reason: 'conflicting_effect' }],
    evidence: [
      expect.objectContaining({ label: '20160441' }),
      expect.objectContaining({ label: '20151718' }),
    ],
  });
});

it('omits effective_from on settled unmapped rows while keeping conservative lower-bound competing checks (#85) and resolves whole-act deferrals (#89)', async () => {
  // 1) 1535/1992 619/2021 shape + competing earlier act 20210500 (starts 2022-01-01 > 2021-07-01 lower bound)
  //    plus 55/2001 1331/2014 whole-act deferral in FIN and SWE.
  for (const language of ['fin', 'swe'] as const) {
    http?.restore();
    const isFin = language === 'fin';
    const body = `<body>
      <chapter eId="chp_2"><num>${isFin ? '2 luku' : '2 kap.'}</num>
        <section eId="chp_2__sec_2v20141331"><num>2 §</num><content><p>TSL 2:2 wording.</p></content></section>
      </chapter>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_97v20210619"><num>97 §</num><content><p>Settled 97 § wording.</p></content></section>
        <section eId="chp_5__sec_98v20210619"><num>98 §</num><content><p>Competing 98 § wording.</p></content></section>
      </chapter>
      <hcontainer name="entryIntoForce" eId="entryIntoForce_20210619"><content>
        <p>${
          isFin
            ? 'Tämä laki tulee voimaan 1 päivänä heinäkuuta 2021. Sen 97 ja 100 § sekä 100 §:n edellä olevan väliotsikon kumoaminen tulevat kuitenkin voimaan vasta 1 päivänä tammikuuta 2023.'
            : 'Denna lag träder i kraft den 1 juli 2021. Bestämmelserna i 97 §, upphävandet av mellanrubriken före 100 § och 100 § träder dock i kraft först den 1 januari 2023.'
        }</p>
      </content></hcontainer>
      <hcontainer name="entryIntoForce" eId="entryIntoForce_20141331"><content>
        <p>${
          isFin
            ? 'Tämän lain voimaantulosta säädetään erikseen lailla.'
            : 'Om ikraftträdandet av denna lag bestäms särskilt genom lag.'
        }</p>
        <block eId="note_2" name="noteAuthorial">${
          isFin
            ? 'Tämä laki on voimassa L:n 1347/2014 mukaisesti 1.1.2015 alkaen.'
            : 'L 1331/2014 trädde i kraft 1.1.2015 enligt L 1347/2014.'
        }</block>
      </content></hcontainer>
    </body>`;
    const competingBody = `<body>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_98v20210500"><num>98 §</num><content><p>Earlier competing act wording.</p></content></section>
      </chapter>
    </body>`;
    const num = isFin ? 877 : 878;
    const { statute } = scenario(
      num,
      { '20141331': body, '20210500': competingBody, '20210619': body, [latest]: body },
      {
        '20141331': '2015-01-01',
        '20210500': '2022-01-01',
        '20210619': '2021-07-01',
        [latest]: '2025-01-01',
      },
      [
        {
          match: `${base}/akn/fi/act/statute/2001/${num}/${language}@`,
          respond: new Response(null, { status: 404 }),
        },
      ],
      language,
    );

    const prov = await runToolContract(filawGetProvision, {
      statute,
      language,
      asof: '2026-12-25',
      provisions: ['2:2', '5:97', '5:98'],
    });
    expectTextParity(prov);
    const parsed = filawGetProvision.output.parse(prov.structuredContent);
    const rows = parsed.provisions ?? [];
    // #89: whole-act decree deferral resolves found with 2015-01-01.
    expect(rows[0]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('TSL 2:2 wording.'),
      evidence: [expect.objectContaining({ act: '1331/2014', effective_from: '2015-01-01' })],
    });
    // #85: settled unmapped 619/2021 omits effective_from and retains commencement_label.
    expect(rows[1]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('Settled 97 § wording.'),
      evidence: [expect.objectContaining({ act: '619/2021', commencement_label: '20210619' })],
    });
    expect(rows[1]?.evidence?.[0]?.effective_from).toBeUndefined();
    expect(parsed.commencement_blocks?.['20210619']).toBeDefined();
    // #85 conservative lower bound: 20210500 (starts 2022-01-01 > 2021-07-01) still triggers conflicting_effect on 5:98!
    expect(rows[2]).toMatchObject({
      status: 'unresolved',
      unresolved: [{ path: 'chp_5__sec_98', reason: 'conflicting_effect' }],
    });

    // #85: filaw_get_statute outline with include_evidence: true omits effective_from on settled unmapped 5:97.
    const outline = await runToolContract(filawGetStatute, {
      statute,
      language,
      asof: '2026-12-25',
      include_evidence: true,
    });
    expectTextParity(outline);
    const ch5 = filawGetStatute.output
      .parse(outline.structuredContent)
      .chapters?.find((c) => c.number === '5');
    const sec97 = ch5?.sections?.find((s) => s.address?.section === '97');
    expect(sec97?.state).toBe('effective');
    expect(sec97?.evidence?.[0]?.commencement_label).toBe('20210619');
    expect(sec97?.evidence?.[0]?.effective_from).toBeUndefined();
  }
});

it('scopes provision-deferred acts and annex exceptions end-to-end in FIN and SWE (#83, #90, F1)', async () => {
  // 4-000/1734 398/2026 (SWE fail-closed regression on 6 a kap. 6–8 §) + 729/2018 556/2023 (Liite 3.8 vs Liite 3.3 & 114 §).
  for (const language of ['fin', 'swe'] as const) {
    http?.restore();
    const isFin = language === 'fin';
    const body = `<body>
      <chapter eId="chp_2"><num>${isFin ? '2 luku' : '2 kap.'}</num>
        <section eId="chp_2__sec_5v20260398"><num>5 §</num><content><p>Unaffected 2:5 wording.</p></content></section>
      </chapter>
      <chapter eId="chp_6a"><num>${isFin ? '6 a luku' : '6 a kap.'}</num>
        <section eId="chp_6a__sec_6v20260398"><num>6 §</num><content><p>Deferred 6a:6 wording.</p></content></section>
      </chapter>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_114v20230556"><num>114 §</num><content><p>Unaffected 114 § wording.</p></content></section>
      </chapter>
      <hcontainer name="attachments">
        <hcontainer name="attachment" eId="attachment_5"><heading>${isFin ? 'Liite 3.3' : 'Bilaga 3.3'}</heading><content><p>Annex 3.3 text <ref href="#entryIntoForce_20230556">(556/2023)</ref>.</p></content></hcontainer>
        <hcontainer name="attachment" eId="attachment_10"><heading>${isFin ? 'Liite 3.8' : 'Bilaga 3.8'}</heading><content><p>Annex 3.8 text <ref href="#entryIntoForce_20230556">(556/2023)</ref>.</p></content></hcontainer>
      </hcontainer>
      <hcontainer name="entryIntoForce" eId="entryIntoForce_20260398"><content>
        <p>${
          isFin
            ? 'Tämän lain 6 a luvun 6–8 §:n voimaantulosta säädetään erikseen lailla.'
            : 'Bestämmelser om ikraftträdandet av 6 a kap. 6–8 § i denna lag utfärdas särskilt genom lag.'
        }</p>
        <p>${
          isFin
            ? 'Muilta osin tämä laki tulee voimaan 1 päivänä syyskuuta 2026.'
            : 'Till övriga delar träder denna lag i kraft den 1 september 2026.'
        }</p>
      </content></hcontainer>
      <hcontainer name="entryIntoForce" eId="entryIntoForce_20230556"><content>
        <p>${
          isFin
            ? 'Tämä laki tulee voimaan 1 päivänä syyskuuta 2023.'
            : 'Denna lag träder i kraft den 1 september 2023.'
        }</p>
        <p>${
          isFin
            ? 'Liitteen 3.8 kohtien H14 ja H15 kumoaminen tulee kuitenkin voimaan vasta 18 kuukauden kuluttua lain voimaantulosta.'
            : 'Upphävandet av punkterna H14 och H15 i bilaga 3.8 träder dock i kraft först 18 månader från lagens ikraftträdande.'
        }</p>
      </content></hcontainer>
    </body>`;
    const num = isFin ? 879 : 880;
    const { statute } = scenario(
      num,
      { '20230556': body, '20260398': body, [latest]: body },
      { '20230556': '2023-09-01', '20260398': '2026-09-01', [latest]: '2026-09-01' },
      [
        {
          match: `${base}/akn/fi/act/statute/2001/${num}/${language}@`,
          respond: new Response(null, { status: 404 }),
        },
      ],
      language,
    );

    const prov = await runToolContract(filawGetProvision, {
      statute,
      language,
      asof: '2026-12-25',
      provisions: ['2:5', '6 a:6', '5:114'],
    });
    expectTextParity(prov);
    const provRows = filawGetProvision.output.parse(prov.structuredContent).provisions ?? [];
    expect(provRows[0]).toMatchObject({
      status: 'found',
      evidence: [expect.objectContaining({ act: '398/2026', effective_from: '2026-09-01' })],
    });
    expect(provRows[1]).toMatchObject({
      status: 'unresolved',
      unresolved: [{ path: 'chp_6a__sec_6', reason: 'staggered_or_conditional_commencement' }],
    });
    expect(provRows[2]).toMatchObject({
      status: 'found',
      evidence: [expect.objectContaining({ act: '556/2023', effective_from: '2023-09-01' })],
    });

    const annex33 = await runToolContract(filawGetStatute, {
      statute,
      language,
      asof: '2026-12-25',
      part: 'attachment_1',
    });
    expectTextParity(annex33);
    expect(filawGetStatute.output.parse(annex33.structuredContent).annexes?.[0]).toMatchObject({
      state: 'effective',
      evidence: [expect.objectContaining({ act: '556/2023', effective_from: '2023-09-01' })],
    });

    const annex38 = await runToolContract(filawGetStatute, {
      statute,
      language,
      asof: '2026-12-25',
      part: 'attachment_2',
    });
    expectTextParity(annex38);
    expect(filawGetStatute.output.parse(annex38.structuredContent).annexes?.[0]).toMatchObject({
      state: 'unresolved',
      unresolved: [{ path: 'attachment_10', reason: 'staggered_or_conditional_commencement' }],
    });
  }
});

it('recognizes Finnish and Swedish paragraph repeal placeholders post-repeal, pre-repeal, and via entryIntoForce links (#81)', async () => {
  expect(repealNoticeTarget('1 kohta on kumottu L:lla 16.1.2026/49.')).toEqual({
    kind: 'paragraph',
    number: '1',
  });
  expect(repealNoticeTarget('3 a kohta on kumottu L:lla 16.1.2026/49.')).toEqual({
    kind: 'paragraph',
    number: '3a',
  });
  expect(repealNoticeTarget('1 punkten har upphävts genom L 16.1.2026/49.')).toEqual({
    kind: 'paragraph',
    number: '1',
  });
  expect(repealNoticeTarget('2 a punkt har upphävts genom F 16.1.2026/49.')).toEqual({
    kind: 'paragraph',
    number: '2a',
  });
  expect(repealNoticeTarget('1–2 kohdat on kumottu L:lla 16.1.2026/49.')).toBeUndefined();
  expect(repealNoticeTarget('1–2 punkterna har upphävts genom L 16.1.2026/49.')).toBeUndefined();
  expect(repealNoticeTarget('0 kohta on kumottu L:lla 16.1.2026/49.')).toBeUndefined();

  // 1290/2002 1:5 1 mom. shape in FIN and SWE: @20251472 numbered active items -> @20260629 range -> @20260709 split placeholders.
  for (const language of ['fin', 'swe'] as const) {
    http?.restore();
    const isFin = language === 'fin';
    const num = isFin ? 881 : 882;
    const preBody = `<body><part eId="part_1"><num>${isFin ? 'I OSA' : 'I AVDELNINGEN'}</num>
      <chapter eId="part_1__chp_1"><num>${isFin ? '1 luku' : '1 kap.'}</num>
        <section eId="part_1__chp_1__sec_5"><num>5 §</num><heading>${isFin ? 'Määritelmät' : 'Definitioner'}</heading>
          <subsection eId="part_1__chp_1__sec_5__subsec_1">
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_1v20091199" finlex:originalVersion="@20091199" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1)</num><content><p><i>${isFin ? 'työttömyysetuudella' : 'arbetslöshetsförmån'}</i> ${isFin ? 'työttömyyspäivärahaa ja työmarkkinatukea;' : 'arbetslöshetsdagpenning och arbetsmarknadsstöd,'}</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_2v20091199" finlex:originalVersion="@20091199" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>${isFin ? 'toinen määritelmä;' : 'andra definitionen,'}</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_3"><num>3)</num><content><p>${isFin ? 'kolmas määritelmä.' : 'tredje definitionen.'}</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
    </part></body>`;
    const splitRangeBody = `<body><part eId="part_1"><num>${isFin ? 'I OSA' : 'I AVDELNINGEN'}</num>
      <chapter eId="part_1__chp_1"><num>${isFin ? '1 luku' : '1 kap.'}</num>
        <section eId="part_1__chp_1__sec_5"><num>5 §</num><heading>${isFin ? 'Määritelmät' : 'Definitioner'}</heading>
          <subsection eId="part_1__chp_1__sec_5__subsec_1">
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_1v20260049"><content><p>${isFin ? '1–2 kohdat on kumottu L:lla 16.1.2026/49.' : '1–2 punkterna har upphävts genom L 16.1.2026/49.'}</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_3"><num>3)</num><content><p>${isFin ? 'kolmas määritelmä.' : 'tredje definitionen.'}</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
    </part></body>`;
    const latestBody = `<body><part eId="part_1"><num>${isFin ? 'I OSA' : 'I AVDELNINGEN'}</num>
      <chapter eId="part_1__chp_1"><num>${isFin ? '1 luku' : '1 kap.'}</num>
        <section eId="part_1__chp_1__sec_5"><num>5 §</num><heading>${isFin ? 'Määritelmät' : 'Definitioner'}</heading>
          <subsection eId="part_1__chp_1__sec_5__subsec_1">
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_1v20260049" finlex:originalVersion="@20260049" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>${isFin ? '<i>1 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</i>' : '1 punkten har upphävts genom L <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.'}</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_2v20260049" finlex:originalVersion="@20260049" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>${isFin ? '<i>2 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</i>' : '2 punkten har upphävts genom L <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.'}</p></content></paragraph>
            <paragraph eId="part_1__chp_1__sec_5__subsec_1__para_3"><num>3)</num><content><p>${isFin ? 'kolmas määritelmä.' : 'tredje definitionen.'}</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
    </part>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20260049"><content><p>${isFin ? 'Tämä laki tulee voimaan 1 päivänä toukokuuta 2026.' : 'Denna lag träder i kraft den 1 maj 2026.'}</p></content></hcontainer>
    </body>`;
    const work = `/akn/fi/act/statute-consolidated/2001/${num}`;
    const uri = (label: string) => `${work}/${language}@${label}`;
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2003-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2009/1199"/><finlex:inForce><finlex:dateEntryIntoForce date="2010-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1472"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/49"/><finlex:noteEditorial>${isFin ? 'kum. 1 luvun 5 §:n 1 momentin 1 ja 2 kohta' : 'upphäv. 1 kap. 5 § 1 mom. 1 och 2 punkten'}</finlex:noteEditorial><finlex:inForce><finlex:dateEntryIntoForce date="2026-05-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/629"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-07-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/709"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-08-01"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy></proprietary>`;
    const docs: Record<string, string> = {
      '20251472': preBody,
      '20260629': splitRangeBody,
      '20260709': latestBody,
    };
    http = stubFinlex([
      {
        match: base + uri('latest'),
        respond: new Response(expression(uri('20260709'), latestBody, { meta })),
      },
      {
        match: (request) => request.url.startsWith(`${base}${work}/${isFin ? 'swe' : 'fin'}@`),
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json(Object.keys(docs).map((label) => ({ akn_uri: uri(label) }))),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: (request) => request.url.startsWith(`${base}${work}/${language}@`),
        respond: (request) => {
          const label = request.url.split('@')[1] ?? '';
          const body = docs[label];
          return body
            ? new Response(expression(uri(label), body, { meta }))
            : new Response(null, { status: 404 });
        },
      },
    ]);

    const itemSelector = isFin ? '1:5 1 mom. 1 kohta' : '1:5 1 mom. 1 punkt';
    const post = await runToolContract(filawGetProvision, {
      statute: `${num}/2001`,
      language,
      asof: '2026-12-25',
      provisions: ['1:5', itemSelector],
    });
    expectTextParity(post);
    const postRows = filawGetProvision.output.parse(post.structuredContent).provisions ?? [];
    expect(postRows[0]).toMatchObject({ status: 'found' });
    expect(postRows[0]?.unresolved).toBeUndefined();
    expect(postRows[1]).toMatchObject({
      status: 'repealed',
      evidence: [expect.objectContaining({ act: '49/2026', effective_from: '2026-05-01' })],
    });

    const exact = await runToolContract(filawGetProvision, {
      statute: `${num}/2001`,
      language,
      version: '20260709',
      provisions: [itemSelector],
    });
    expectTextParity(exact);
    expect(filawGetProvision.output.parse(exact.structuredContent).provisions?.[0]).toMatchObject({
      status: 'repealed',
      evidence: [expect.objectContaining({ act: '49/2026', effective_from: '2026-05-01' })],
    });

    const pre = await runToolContract(filawGetProvision, {
      statute: `${num}/2001`,
      language,
      asof: '2026-04-01',
      provisions: [itemSelector],
    });
    expectTextParity(pre);
    const [preRow] = filawGetProvision.output.parse(pre.structuredContent).provisions ?? [];
    expect(preRow).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining(
        isFin ? 'työttömyysetuudella' : 'arbetslöshetsförmån',
      ),
    });
    expect(preRow?.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ act: '49/2026', effective_from: '2026-05-01' }),
        expect.objectContaining({ act: '1199/2009', effective_from: '2010-01-01' }),
      ]),
    );
  }

  // Stale/unversioned paragraph repeal placeholders: corroborated link adopts repeal version;
  // uncorroborated, conflicting, mismatched-number, and multi-child operative paragraphs fail closed.
  http?.restore();
  const numEdge = 883;
  const workEdge = `/akn/fi/act/statute-consolidated/2001/${numEdge}`;
  const uriEdge = (label: string) => `${workEdge}/fin@${label}`;
  const edgeOlder = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_1"><num>1 §</num><subsection eId="chp_1__sec_1__subsec_1">
      <paragraph eId="chp_1__sec_1__subsec_1__para_1"><num>1)</num><content><p>Old item 1.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_2"><num>2)</num><content><p>Old item 2.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_3"><num>3)</num><content><p>Old item 3.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_4"><num>4)</num><content><p>Old item 4.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_5"><num>5)</num><content><p>Old item 5.</p></content><subparagraph eId="chp_1__sec_1__subsec_1__para_5__subpara_1"><content><p>Subitem.</p></content></subparagraph></paragraph>
    </subsection></section>
  </chapter></body>`;
  const edgeLatest = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_1"><num>1 §</num><subsection eId="chp_1__sec_1__subsec_1">
      <paragraph eId="chp_1__sec_1__subsec_1__para_1"><content><p>1 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_2"><content><p>2 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/999</ref>.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_3v20250100" finlex:originalVersion="@20250100" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>3 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_4v20260049" finlex:originalVersion="@20260049" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>1 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</p></content></paragraph>
      <paragraph eId="chp_1__sec_1__subsec_1__para_5v20260049" finlex:originalVersion="@20260049" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>5)</num><content><p>5 kohta on kumottu L:lla <ref href="#entryIntoForce_20260049">16.1.2026/49</ref>.</p></content><subparagraph eId="chp_1__sec_1__subsec_1__para_5__subpara_1"><content><p>Subitem.</p></content></subparagraph></paragraph>
    </subsection></section>
  </chapter>
  <hcontainer name="entryIntoForce" eId="entryIntoForce_20260049"><content><p>Tämä laki tulee voimaan 1 päivänä toukokuuta 2026.</p></content></hcontainer>
  </body>`;
  const edgeMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2003-01-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/100"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-02-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/49"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-05-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy></proprietary>`;
  http = stubFinlex([
    {
      match: base + uriEdge('latest'),
      respond: new Response(expression(uriEdge('20260049'), edgeLatest, { meta: edgeMeta })),
    },
    { match: `${base}${workEdge}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: uriEdge('20250100') }, { akn_uri: uriEdge('20260049') }]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: base + uriEdge('20250100'),
      respond: new Response(expression(uriEdge('20250100'), edgeOlder, { meta: edgeMeta })),
    },
    {
      match: base + uriEdge('20260049'),
      respond: new Response(expression(uriEdge('20260049'), edgeLatest, { meta: edgeMeta })),
    },
  ]);

  const edgeRun = await runToolContract(filawGetProvision, {
    statute: `${numEdge}/2001`,
    asof: '2026-12-25',
    provisions: [
      '1:1 1 mom. 1 kohta',
      '1:1 1 mom. 2 kohta',
      '1:1 1 mom. 3 kohta',
      '1:1 1 mom. 4 kohta',
      '1:1 1 mom. 5 kohta',
    ],
  });
  expectTextParity(edgeRun);
  const edgeRows = filawGetProvision.output.parse(edgeRun.structuredContent).provisions ?? [];
  // 1: unversioned placeholder corroborated via previousNode -> repealed by 49/2026
  expect(edgeRows[0]).toMatchObject({
    status: 'repealed',
    evidence: [expect.objectContaining({ act: '49/2026', effective_from: '2026-05-01' })],
  });
  // 2: mismatched act text in #entryIntoForce ref -> fails closed (missing_commencement)
  expect(edgeRows[1]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_1__subsec_1__para_2', reason: 'missing_commencement' }],
  });
  // 3: explicit originalVersion conflicts with linked #entryIntoForce -> ambiguous_element_identity
  expect(edgeRows[2]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_1__subsec_1__para_3', reason: 'ambiguous_element_identity' }],
  });
  // 4: printed <num>4)</num> disagrees with "1 kohta on kumottu" -> not repealed (ordinary active node)
  expect(edgeRows[3]?.status).toBe('found');
  // 5: multi-child operative paragraph (<content> + <subparagraph>) -> not repealed
  expect(edgeRows[4]?.status).toBe('found');
});

it('proves pending additions via authorial remarks and editorialScope, recurses through added parents, and drops spurious original-act evidence (#88)', async () => {
  expect(additionNoteTarget('L:lla 787/2026 lisätty 4 momentti tulee voimaan 1.1.2027.')).toEqual({
    act: '787/2026',
    kind: 'subsection',
    number: '4',
  });
  expect(additionNoteTarget('A:lla 12/2026 väliaikaisesti lisätty 34 a § on voimassa.')).toEqual({
    act: '12/2026',
    kind: 'section',
    number: '34a',
  });
  expect(additionNoteTarget('L:lla 1233/2026 lisätty 5 a luku tulee voimaan 1.1.2027.')).toEqual({
    act: '1233/2026',
    kind: 'chapter',
    number: '5a',
  });
  expect(additionNoteTarget('L:lla 1233/2026 lisätty 12 kohta tulee voimaan 1.1.2027.')).toEqual({
    act: '1233/2026',
    kind: 'paragraph',
    number: '12',
  });
  expect(
    additionNoteTarget('4 mom. har tillfogats genom L 787/2026, som träder i kraft 1.1.2027.'),
  ).toEqual({ act: '787/2026', kind: 'subsection', number: '4' });
  expect(
    additionNoteTarget('8 punkten har fogats till genom F 1233/2026, som träder i kraft 1.1.2027.'),
  ).toEqual({ act: '1233/2026', kind: 'paragraph', number: '8' });
  expect(
    additionNoteTarget('5 a kap. har tillfogats genom L 1233/2026, som träder i kraft 1.1.2027.'),
  ).toEqual({ act: '1233/2026', kind: 'chapter', number: '5a' });
  // Prior-wording remarks and compound/non-addition remarks must not match.
  expect(
    additionNoteTarget(
      'L:lla 547/2026 lisätty 9 a § tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:',
    ),
  ).toBeUndefined();
  expect(
    additionNoteTarget(
      '9 a § har tillfogats genom L 547/2026, som träder i kraft 1.1.2027. Den tidigare formen lyder:',
    ),
  ).toBeUndefined();
  expect(
    additionNoteTarget('L:lla 787/2026 lisätty 4 momentti ja 5 momentti tulee voimaan 1.1.2027.'),
  ).toBeUndefined();

  // Test FIN and SWE across: chapterless editorialScope addition + child subsection (1050/2018 36 a §, 36 a § 1 mom., 34 a §),
  // added subsection inside existing section (751/2023 1 § + 1 § 4 mom.), added chapter + descendant section (5 a luku / 59 a §),
  // negative controls (prior-wording note, wrong act/number, amended-only missing predecessor, and missing annex predecessor).
  for (const language of ['fin', 'swe'] as const) {
    http?.restore();
    const isFin = language === 'fin';
    const num = isFin ? 884 : 885;
    const work = `/akn/fi/act/statute-consolidated/2018/${num}`;
    const uri = (label: string) => `${work}/${language}@${label}`;
    const olderBody = `<body>
      <chapter eId="chp_1"><num>${isFin ? '1 luku' : '1 kap.'}</num>
        <section eId="chp_1__sec_1"><num>1 §</num>
          <subsection eId="chp_1__sec_1__subsec_1"><content><p>Sub 1.</p></content></subsection>
          <subsection eId="chp_1__sec_1__subsec_2"><content><p>Sub 2.</p></content></subsection>
          <subsection eId="chp_1__sec_1__subsec_3"><content><p>Sub 3.</p></content></subsection>
        </section>
      </chapter>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_34"><num>34 §</num><content><p>Existing 34.</p></content></section>
      </chapter>
      <chapter eId="chp_6"><num>${isFin ? '6 luku' : '6 kap.'}</num>
        <section eId="chp_6__sec_36"><num>36 §</num><content><p>Existing 36.</p></content></section>
      </chapter>
      <hcontainer name="attachments">
        <hcontainer name="attachment" eId="attachment_1"><heading>${isFin ? 'Liite 1' : 'Bilaga 1'}</heading><content><p>Annex 1.</p></content></hcontainer>
      </hcontainer>
    </body>`;
    const latestBody = `<body>
      <chapter eId="chp_1"><num>${isFin ? '1 luku' : '1 kap.'}</num>
        <section eId="chp_1__sec_1"><num>1 §</num>
          <subsection eId="chp_1__sec_1__subsec_1"><content><p>Sub 1.</p></content></subsection>
          <subsection eId="chp_1__sec_1__subsec_2"><content><p>Sub 2.</p></content></subsection>
          <subsection eId="chp_1__sec_1__subsec_3"><content><p>Sub 3.</p></content></subsection>
          <subsection eId="chp_1__sec_1__subsec_4v20260787" finlex:originalVersion="@20260787" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Pending sub 4.</p></content></subsection>
          <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 787/2026 lisätty 4 momentti tulee voimaan 1.1.2027.' : '4 mom. har tillfogats genom L 787/2026, som träder i kraft 1.1.2027.'}</p></content></hcontainer>
        </section>
        <section eId="chp_1__sec_2"><num>2 §</num>
          <subsection eId="chp_1__sec_2__subsec_1"><content><p>Base sub 1.</p></content></subsection>
          <subsection eId="chp_1__sec_2__subsec_2v20260787" finlex:originalVersion="@20260787" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Wrong-number note.</p></content></subsection>
          <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 787/2026 lisätty 9 momentti tulee voimaan 1.1.2027.' : '9 mom. har tillfogats genom L 787/2026, som träder i kraft 1.1.2027.'}</p></content></hcontainer>
          <subsection eId="chp_1__sec_2__subsec_3v20260787" finlex:originalVersion="@20260787" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Prior-wording note.</p></content></subsection>
          <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 787/2026 lisätty 3 momentti tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:' : '3 mom. har tillfogats genom L 787/2026, som träder i kraft 1.1.2027. Den tidigare lydelsen lyder:'}</p></content></hcontainer>
        </section>
        <section eId="chp_1__sec_20v20260787" finlex:originalVersion="@20260787" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>20 §</num><content><p>Amended-only missing from older.</p></content></section>
      </chapter>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_34"><num>34 §</num><content><p>Existing 34.</p></content></section>
        <section eId="chp_5__sec_34av20261219" finlex:originalVersion="@20261219" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>34&#160;a §</num><content><p>Added 34 a.</p></content></section>
        <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1219/2026 lisätty 34 a § tulee voimaan 1.1.2027.' : '34 a § har tillfogats genom L 1219/2026, som träder i kraft 1.1.2027.'}</p></content></hcontainer>
      </chapter>
      <chapter eId="chp_5av20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>${isFin ? '5 a luku' : '5 a kap.'}</num>
        <section eId="chp_5av20261233__sec_59a"><num>59 a §</num>
          <subsection eId="chp_5av20261233__sec_59a__subsec_1"><content><p>Added 59 a sub 1.</p></content></subsection>
        </section>
      </chapter>
      <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1233/2026 lisätty 5 a luku tulee voimaan 1.1.2027.' : '5 a kap. har tillfogats genom L 1233/2026, som träder i kraft 1.1.2027.'}</p></content></hcontainer>
      <chapter eId="chp_6"><num>${isFin ? '6 luku' : '6 kap.'}</num>
        <section eId="chp_6__sec_36"><num>36 §</num><content><p>Existing 36.</p></content></section>
        <section eId="chp_6__sec_36av20260380" finlex:originalVersion="@20260380" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>36 a §</num>
          <subsection eId="chp_6__sec_36av20260380__subsec_1"><content><p>Added 36 a sub 1.</p></content></subsection>
        </section>
      </chapter>
      <hcontainer name="attachments">
        <hcontainer name="attachment" eId="attachment_1"><heading>${isFin ? 'Liite 1' : 'Bilaga 1'}</heading><content><p>Annex 1.</p></content></hcontainer>
        <hcontainer name="attachment" eId="attachment_2v20261233"><heading>${isFin ? 'Liite 2' : 'Bilaga 2'}</heading><content><p>Future annex 2.</p></content></hcontainer>
      </hcontainer>
    </body>`;
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2019-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/437"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-07-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/380"/><finlex:noteEditorial>${isFin ? 'muutt. 36 §:ää; lis. 36 a §' : 'ändrar 36 § delvis; fogas till 36 a §'}</finlex:noteEditorial><finlex:inForce><finlex:dateEntryIntoForce date="2026-09-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/787"/><finlex:noteEditorial>${isFin ? 'muutt. 1 ja 20 §:ää' : 'ändrar 1 och 20 § delvis'}</finlex:noteEditorial><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/1219"/><finlex:noteEditorial>${isFin ? 'muutt. 34 §:ää; lis. 34 a §' : 'ändrar 34 § delvis; fogas till 34 a §'}</finlex:noteEditorial><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/1233"/><finlex:noteEditorial>${isFin ? 'lis. 5 a luku' : 'fogas till 5 a kap.'}</finlex:noteEditorial><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy></proprietary>`;
    const docs: Record<string, string> = {
      '20250437': olderBody,
      '20260380': olderBody,
      '20260787': olderBody,
      '20261219': olderBody,
      '20261233': latestBody,
    };
    http = stubFinlex([
      {
        match: base + uri('latest'),
        respond: new Response(expression(uri('20261233'), latestBody, { meta })),
      },
      {
        match: `${base}/akn/fi/act/statute/2018/${num}/${language}@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}${work}/${isFin ? 'swe' : 'fin'}@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json(Object.keys(docs).map((label) => ({ akn_uri: uri(label) }))),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: (request) => request.url.startsWith(`${base}${work}/${language}@`),
        respond: (request) => {
          const label = request.url.split('@')[1] ?? '';
          const body = docs[label];
          return body
            ? new Response(expression(uri(label), body, { meta }))
            : new Response(null, { status: 404 });
        },
      },
    ]);

    const run = await runToolContract(filawGetProvision, {
      statute: `${num}/2018`,
      language,
      asof: '2026-08-01',
      provisions: [
        '36 a §',
        '36 a § 1 mom.',
        '34 a §',
        '1 §',
        '1 § 4 mom.',
        '59 a §',
        '59 a § 1 mom.',
        '2 § 2 mom.',
        '2 § 3 mom.',
        '20 §',
      ],
    });
    expectTextParity(run);
    const rows = filawGetProvision.output.parse(run.structuredContent).provisions ?? [];
    // 36 a §, 36 a § 1 mom., 34 a §: proven additions, no spurious original-act evidence
    for (const [idx, expectedAct] of [
      [0, '380/2026'],
      [1, '380/2026'],
      [2, '1219/2026'],
      [4, '787/2026'],
      [5, '1233/2026'],
      [6, '1233/2026'],
    ] as const) {
      expect(rows[idx]).toMatchObject({
        status: 'not_yet_in_force',
        predecessor: 'absent',
      });
      expect(rows[idx]?.unresolved).toBeUndefined();
      expect(rows[idx]?.evidence?.map((e) => e.act)).toEqual([expectedAct]);
    }
    // 1 §: found with subsections 1-3 in in_force_wording and subsection 4 only in snapshot_wording
    expect(rows[3]).toMatchObject({ status: 'found' });
    expect(rows[3]?.in_force_wording).toContain('Sub 3.');
    expect(rows[3]?.in_force_wording).not.toContain('Pending sub 4.');
    expect(rows[3]?.snapshot_wording).toContain('Pending sub 4.');
    // Negative controls: wrong-number note, prior-wording note, and amended-only missing predecessor
    // all stay missing_predecessor and emit NO spurious original-act evidence row.
    for (const idx of [7, 8, 9]) {
      expect(rows[idx]).toMatchObject({
        status: 'not_yet_in_force',
        predecessor: 'unresolved',
        unresolved: [expect.objectContaining({ reason: 'missing_predecessor' })],
      });
      expect(rows[idx]?.evidence?.map((e) => e.act)).toEqual(['787/2026']);
    }

    // Annex fold-in: future annex absent from older snapshot emits no spurious original-act evidence.
    const annexRun = await runToolContract(filawGetStatute, {
      statute: `${num}/2018`,
      language,
      asof: '2026-08-01',
      part: 'attachment_2',
    });
    expectTextParity(annexRun);
    const annexRow = filawGetStatute.output.parse(annexRun.structuredContent).annexes?.[0];
    expect(annexRow).toMatchObject({
      state: 'unresolved',
      unresolved: [{ path: 'attachment_2', reason: 'missing_predecessor' }],
    });
    expect(annexRow?.evidence?.map((e) => e.act)).toEqual(['1233/2026']);
  }
});

it.each<[string, (size: number) => string]>([
  ['repeated Finnish opener', (n) => `${'L:lla 1/2026 lisätty '.repeat(Math.floor(n / 21))}x`],
  ['long act digits in Finnish note', (n) => `L:lla ${'1'.repeat(n)} lisätty 4 momentti`],
  ['long leading whitespace before Swedish note', (n) => `${' '.repeat(n)}4 mom. har tillfogats`],
  ['repeated Swedish prefix', (n) => `${'4 mom. har '.repeat(Math.floor(n / 11))}x`],
  ['single long line ending in LF', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
  ['repeated CRLF whitespace', (n) => '  \r\n'.repeat(n / 4)],
])(
  'scans authorial addition note linearly for %s (#88)',
  (_, make) => expectLinearScan(make, additionNoteTarget),
  0,
);

it('resolves amended elements after Finlex drops their prior wording in the latest snapshot (#91)', async () => {
  // 612/2021 2 § shape: @20240469 old item 5 -> @20251108 both para_5v20250765 + para_5 -> @20251424 only para_5v20250765.
  const pre2026 = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_2"><num>2 §</num>
      <subsection eId="chp_1__sec_2__subsec_1">
        <paragraph eId="chp_1__sec_2__subsec_1__para_5"><num>5)</num><content><p><i>valvontaviranomaisella</i> Valviraa.</p></content></paragraph>
      </subsection>
    </section></chapter></body>`;
  const dual = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_2"><num>2 §</num>
      <subsection eId="chp_1__sec_2__subsec_1">
        <paragraph eId="chp_1__sec_2__subsec_1__para_5v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>5)</num><content><p><i>valvontaviranomaisella</i> Lupa- ja valvontavirastoa.</p></content></paragraph>
        <hcontainer name="noteAuthorial"><content><p>L:lla 765/2025 muutettu 5 kohta tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
        <paragraph eId="chp_1__sec_2__subsec_1__para_5"><num>5)</num><content><p><i>valvontaviranomaisella</i> Valviraa.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_6v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>6)</num><content><p>Before drift.</p></content></paragraph>
        <hcontainer name="noteAuthorial"><content><p>L:lla 765/2025 muutettu 6 kohta tulee voimaan 1.1.2026. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
        <paragraph eId="chp_1__sec_2__subsec_1__para_6"><num>6)</num><content><p>Original 6.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_7v20250700" finlex:originalVersion="@20250700" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>7)</num><content><p>Wrong label.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_7"><num>7)</num><content><p>Original 7.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_8v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>8)</num><content><p>Dup A.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_8v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>8)</num><content><p>Dup B.</p></content></paragraph>
      </subsection>
    </section></chapter></body>`;
  const dropped = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="chp_1__sec_2"><num>2 §</num>
      <subsection eId="chp_1__sec_2__subsec_1">
        <paragraph eId="chp_1__sec_2__subsec_1__para_5v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>5)</num><content><p><i>valvontaviranomaisella</i> Lupa- ja valvontavirastoa.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_6v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>6)</num><content><p>After unmarked drift.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_7v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>7)</num><content><p>Wrong label.</p></content></paragraph>
        <paragraph eId="chp_1__sec_2__subsec_1__para_8v20250765" finlex:originalVersion="@20250765" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>8)</num><content><p>Dup A.</p></content></paragraph>
      </subsection>
    </section></chapter></body>`;
  const work91 = '/akn/fi/act/statute-consolidated/2021/886';
  const uri91 = (label: string) => `${work91}/fin@${label}`;
  const meta91 = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2021-07-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/469"/><finlex:inForce><finlex:dateEntryIntoForce date="2024-07-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/700"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-07-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/765"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1108"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1424"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-02-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy></proprietary>`;
  const docs91: Record<string, string> = {
    '20240469': pre2026,
    '20250700': pre2026,
    '20250765': dual,
    '20251108': dual,
    '20251424': dropped,
  };
  http = stubFinlex([
    {
      match: base + uri91('latest'),
      respond: new Response(expression(uri91('20251424'), dropped, { meta: meta91 })),
    },
    {
      match: (request) => request.url.startsWith(`${base}${work91}/swe@`),
      respond: new Response(null, { status: 404 }),
    },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(Object.keys(docs91).map((label) => ({ akn_uri: uri91(label) }))),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: (request) => request.url.startsWith(`${base}${work91}/fin@`),
      respond: (request) => {
        const label = request.url.split('@')[1] ?? '';
        const body = docs91[label];
        return body
          ? new Response(expression(uri91(label), body, { meta: meta91 }))
          : new Response(null, { status: 404 });
      },
    },
  ]);
  const statute = '886/2021';

  // Post-2026: item 5 resolves found; item 6 drift -> missing_commencement; items 7 & 8 -> missing_predecessor.
  const post = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: [
      '1:2 1 mom. 5 kohta',
      '1:2 1 mom. 6 kohta',
      '1:2 1 mom. 7 kohta',
      '1:2 1 mom. 8 kohta',
    ],
  });
  expectTextParity(post);
  const rows = filawGetProvision.output.parse(post.structuredContent).provisions ?? [];
  expect(rows[0]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('Lupa- ja valvontavirastoa'),
    evidence: [expect.objectContaining({ act: '765/2025', effective_from: '2026-01-01' })],
  });
  expect(rows[1]).toMatchObject({
    status: 'unresolved',
    unresolved: [
      { path: 'chp_1__sec_2__subsec_1__para_6/content[1]', reason: 'missing_commencement' },
    ],
  });
  expect(rows[2]).toMatchObject({
    status: 'unresolved',
    unresolved: expect.arrayContaining([
      expect.objectContaining({
        path: 'chp_1__sec_2__subsec_1__para_7/content[1]',
        reason: 'missing_predecessor',
      }),
    ]),
  });
  expect(rows[3]).toMatchObject({
    status: 'unresolved',
    unresolved: expect.arrayContaining([
      expect.objectContaining({
        path: 'chp_1__sec_2__subsec_1__para_8/content[1]',
        reason: 'missing_predecessor',
      }),
    ]),
  });

  // Pre-2026: item 5 resolves found with pre-2026 wording from @20240469.
  const pre = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-12-31',
    provisions: ['1:2 1 mom. 5 kohta'],
  });
  expectTextParity(pre);
  expect(filawGetProvision.output.parse(pre.structuredContent).provisions?.[0]).toMatchObject({
    status: 'not_yet_in_force',
    predecessor: 'established',
    in_force_wording: expect.stringContaining('Valviraa'),
  });
});

it('ignores inline Unicode whitespace edits in sameWording while preserving line breaks, structure, and substantive diffs (#92)', async () => {
  // 423/2022 6 § shape verbatim: (EU)2015/652 -> (EU) 2015/652 + NBSP/en-space/narrow-NBSP;
  // plus annex inline spacing, cross-<p> boundary shift, punctuation diff, and tag change.
  const olderBody = `<body>
    <chapter eId="chp_1"><num>1 luku</num>
      <section eId="chp_1__sec_6"><num>6 §</num>
        <subsection eId="chp_1__sec_6__subsec_1">
          <paragraph eId="chp_1__sec_6__subsec_1__para_5"><num>5)</num><content><p>direktiivien 2009/119/EY ja (EU)2015/652 muuttamisesta 2\u00a0artiklan\u200212\u202fkohdassa;</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_1__sec_7"><num>7 §</num><content><p>foo</p><p>bar</p></content></section>
      <section eId="chp_1__sec_8"><num>8 §</num><content><p>direktiivin (EU) 2015/652.</p></content></section>
      <section eId="chp_1__sec_9"><num>9 §</num><content><p><i>italic</i></p></content></section>
    </chapter>
    <hcontainer name="attachments">
      <hcontainer name="attachment" eId="attachment_1"><heading>Liite 1</heading><content><p>kohta (EU)2015/652\u00a0teksti</p></content></hcontainer>
    </hcontainer>
  </body>`;
  const latestBody = `<body>
    <chapter eId="chp_1"><num>1 luku</num>
      <section eId="chp_1__sec_6"><num>6 §</num>
        <subsection eId="chp_1__sec_6__subsec_1">
          <paragraph eId="chp_1__sec_6__subsec_1__para_5"><num>5)</num><content><p>direktiivien 2009/119/EY ja (EU) 2015/652 muuttamisesta 2 artiklan 12 kohdassa;</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_1__sec_7"><num>7 §</num><content><p>foob</p><p>ar</p></content></section>
      <section eId="chp_1__sec_8"><num>8 §</num><content><p>direktiivin (EU) 2015/653.</p></content></section>
      <section eId="chp_1__sec_9"><num>9 §</num><content><p><b>italic</b></p></content></section>
    </chapter>
    <hcontainer name="attachments">
      <hcontainer name="attachment" eId="attachment_1"><heading>Liite 1</heading><content><p>kohta (EU) 2015/652 teksti</p></content></hcontainer>
    </hcontainer>
  </body>`;
  const { statute } = scenario(
    887,
    { '20230108': olderBody, [latest]: latestBody },
    { '20230108': '2023-03-01', [latest]: '2025-01-01' },
  );

  const prov = await runToolContract(filawGetProvision, {
    statute,
    asof: '2026-12-25',
    provisions: ['6 §', '7 §', '8 §', '9 §'],
  });
  expectTextParity(prov);
  const rows = filawGetProvision.output.parse(prov.structuredContent).provisions ?? [];
  expect(rows[0]).toMatchObject({
    status: 'found',
    in_force_wording: expect.stringContaining('(EU) 2015/652'),
  });
  // Block-boundary shift, digit change, and tag structure change all fail closed with missing_commencement.
  for (const idx of [1, 2, 3]) {
    expect(rows[idx]).toMatchObject({
      status: 'unresolved',
      unresolved: [expect.objectContaining({ reason: 'missing_commencement' })],
    });
  }

  const annex = await runToolContract(filawGetStatute, {
    statute,
    asof: '2026-12-25',
    part: 'attachment_1',
  });
  expectTextParity(annex);
  expect(filawGetStatute.output.parse(annex.structuredContent).annexes?.[0]).toMatchObject({
    state: 'effective',
    in_force_wording: expect.stringContaining('(EU) 2015/652 teksti'),
  });
});

it.each<[string, (size: number) => string]>([
  ['long space and NBSP run', (n) => `${' \u00a0\u2002\u202f'.repeat(n / 4)}x`],
  ['single long line ending in LF', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
  ['repeated CRLF whitespace', (n) => '  \r\n'.repeat(n / 4)],
])(
  'normalizes inline whitespace linearly for %s (#92)',
  (_, make) => expectLinearScan(make, normalizeWording),
  0,
);

it('disambiguates distinct numbered siblings sharing an eId across all 6 lookup sites while failing closed on renumberings and unnumbered collisions (#93)', async () => {
  // Site 1-6 coverage: 1290/2002 2 a:9 (1 a) + 2) under para_2), futureOverlay, temporary expiry,
  // future-change predecessor + newly added sibling under colliding eId, competing amendment,
  // plus negative controls (prior-wording renumbering, repeal placeholder sibling, unnumbered wrap-up, cross-parent).
  const olderBody = `<body>
    <chapter eId="chp_2a"><num>2 a luku</num>
      <section eId="chp_2a__sec_9"><num>9 §</num>
        <subsection eId="chp_2a__sec_9__subsec_1">
          <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102" finlex:originalVersion="@20241102" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>Existing item 2.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_10"><num>10 §</num>
        <subsection eId="chp_2a__sec_10__subsec_1">
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20220744" finlex:originalVersion="@20220744" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Old 3a wording.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Old 4 wording.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_11"><num>11 §</num>
        <subsection eId="chp_2a__sec_11__subsec_1">
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20220744" finlex:originalVersion="@20220744" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Temp-base 3a.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Stable 4.</p></content></paragraph>
        </subsection>
      </section>
    </chapter>
  </body>`;
  const competingBody = `<body>
    <chapter eId="chp_2a"><num>2 a luku</num>
      <section eId="chp_2a__sec_9"><num>9 §</num>
        <subsection eId="chp_2a__sec_9__subsec_1">
          <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102" finlex:originalVersion="@20241102" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>Existing item 2.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_10"><num>10 §</num>
        <subsection eId="chp_2a__sec_10__subsec_1">
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20220744" finlex:originalVersion="@20220744" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Old 3a wording.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251400" finlex:originalVersion="@20251400" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Competing 4 wording.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_11"><num>11 §</num>
        <subsection eId="chp_2a__sec_11__subsec_1">
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20220744" finlex:originalVersion="@20220744" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Temp-base 3a.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Stable 4.</p></content></paragraph>
        </subsection>
      </section>
    </chapter>
  </body>`;
  const latestBody = `<body>
    <chapter eId="chp_2a"><num>2 a luku</num>
      <section eId="chp_2a__sec_9"><num>9 §</num>
        <subsection eId="chp_2a__sec_9__subsec_1">
          <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 a)</num><content><p>Added 1a wording.</p></content></paragraph>
          <hcontainer name="noteAuthorial"><content><p>L:lla 1416/2025 lisätty 1 a kohta tulee voimaan 1.3.2026.</p></content></hcontainer>
          <paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102" finlex:originalVersion="@20241102" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>Existing item 2.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_10v20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>10 §</num>
        <subsection eId="chp_2a__sec_10__subsec_1">
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Overlay 3a wording.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Overlay 4 wording.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_11"><num>11 §</num>
        <subsection eId="chp_2a__sec_11__subsec_1">
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20251420" finlex:originalVersion="@20251420" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Expired temp 3a.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_11__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Stable 4.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_12"><num>12 §</num>
        <subsection eId="chp_2a__sec_12__subsec_1">
          <paragraph eId="chp_2a__sec_12__subsec_1__para_4v20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Renumbered to 4.</p></content></paragraph>
          <hcontainer name="noteAuthorial"><content><p>L:lla 1233/2026 muutettu 4 kohta tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:</p></content></hcontainer>
          <paragraph eId="chp_2a__sec_12__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3)</num><content><p>Old item 3.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_13"><num>13 §</num>
        <subsection eId="chp_2a__sec_13__subsec_1">
          <paragraph eId="chp_2a__sec_13__subsec_1__para_11v20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>11)</num><content><p>Item 11.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_13__subsec_1__para_11v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><content><p>Unnumbered wrap-up.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_14"><num>14 §</num>
        <subsection eId="chp_2a__sec_14__subsec_1">
          <paragraph eId="chp_2a__sec_14__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>3 a kohta on kumottu L:lla 16.1.2026/49.</p></content></paragraph>
          <paragraph eId="chp_2a__sec_14__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Active 4.</p></content></paragraph>
        </subsection>
      </section>
      <section eId="chp_2a__sec_15"><num>15 §</num>
        <subsection eId="chp_2a__sec_15__subsec_1">
          <paragraph eId="chp_2a__sec_15__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>In subsec 1.</p></content></paragraph>
        </subsection>
        <subsection eId="chp_2a__sec_15__subsec_2">
          <paragraph eId="chp_2a__sec_15__subsec_1__para_4v20180377" finlex:originalVersion="@20180377" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Cross-parent collision.</p></content></paragraph>
        </subsection>
      </section>
    </chapter>
    <hcontainer name="entryIntoForce" eId="entryIntoForce_20251420"><content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2026 ja on voimassa 30 päivään kesäkuuta 2026.</p></content></hcontainer>
  </body>`;
  const work = '/akn/fi/act/statute-consolidated/2002/888';
  const uri = (label: string) => `${work}/fin@${label}`;
  const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2003-01-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2018/377"/><finlex:inForce><finlex:dateEntryIntoForce date="2018-06-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2022/744"/><finlex:inForce><finlex:dateEntryIntoForce date="2022-08-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/1102"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1400"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-06-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1416"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-03-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2025/1420"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-01-01"/><finlex:dateInForceEnd date="2026-06-30"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/1233"/><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy></proprietary>`;
  const snap20251416 = competingBody
    .replace(
      '<paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102" finlex:originalVersion="@20241102" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>Existing item 2.</p></content></paragraph>',
      '<paragraph eId="chp_2a__sec_9__subsec_1__para_2v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 a)</num><content><p>Added 1a wording.</p></content></paragraph><paragraph eId="chp_2a__sec_9__subsec_1__para_2v20241102" finlex:originalVersion="@20241102" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>2)</num><content><p>Existing item 2.</p></content></paragraph>',
    )
    .replace(
      '<paragraph eId="chp_2a__sec_10__subsec_1__para_4v20220744" finlex:originalVersion="@20220744" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Old 3a wording.</p></content></paragraph>',
      '<paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>3 a)</num><content><p>Overlay 3a wording.</p></content></paragraph>',
    )
    .replace(
      '<paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251400" finlex:originalVersion="@20251400" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Competing 4 wording.</p></content></paragraph>',
      '<paragraph eId="chp_2a__sec_10__subsec_1__para_4v20251416" finlex:originalVersion="@20251416" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>4)</num><content><p>Overlay 4 wording.</p></content></paragraph>',
    );
  const docs: Record<string, string> = {
    '20241102': olderBody,
    '20251400': competingBody,
    '20251416': snap20251416,
    '20261233': latestBody,
  };
  http = stubFinlex([
    {
      match: base + uri('latest'),
      respond: new Response(expression(uri('20261233'), latestBody, { meta })),
    },
    { match: `${base}${work}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(Object.keys(docs).map((label) => ({ akn_uri: uri(label) }))),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: (request) => request.url.startsWith(`${base}${work}/fin@`),
      respond: (request) => {
        const label = request.url.split('@')[1] ?? '';
        const body = docs[label];
        return body
          ? new Response(expression(uri(label), body, { meta }))
          : new Response(null, { status: 404 });
      },
    },
  ]);

  // 2 a:9 post-2026-03-01: found with both 1 a) and 2) and distinct evidence.
  const run2026 = await runToolContract(filawGetProvision, {
    statute: '888/2002',
    asof: '2026-12-25',
    provisions: ['2 a:9', '2 a:10', '2 a:11', '2 a:12', '2 a:13', '2 a:14', '2 a:15'],
  });
  expectTextParity(run2026);
  const rows = filawGetProvision.output.parse(run2026.structuredContent).provisions ?? [];
  expect(rows[0]).toMatchObject({ status: 'found' });
  expect(rows[0]?.in_force_wording).toContain('1 a)');
  expect(rows[0]?.in_force_wording).toContain('2\\)');
  expect(rows[0]?.evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ act: '1416/2025', effective_from: '2026-03-01' }),
      expect.objectContaining({ act: '1102/2024', effective_from: '2025-01-01' }),
    ]),
  );
  // 2 a:10: futureOverlay preserves BOTH 3 a) and 4) without overwriting; competing 1400/2025
  // conflicts ONLY on 4), not on 3 a) (so Overlay 3a wording is proven while 4) gets conflicting_effect).
  expect(rows[1]).toMatchObject({
    status: 'not_yet_in_force',
    predecessor: 'unresolved',
    unresolved: [{ path: 'chp_2a__sec_10__subsec_1__para_4', reason: 'conflicting_effect' }],
  });
  expect(rows[1]?.proven_wording).toContain('Overlay 3a wording.');
  expect(rows[1]?.proven_wording).not.toContain('Overlay 4 wording.');
  // 2 a:11: temporary expiry on 3 a) cites 3 a)'s own 744/2022 predecessor (not 4)'s 377/2018).
  expect(rows[2]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_2a__sec_11__subsec_1__para_4', reason: 'unconfirmed_restoration' }],
  });
  expect(rows[2]?.evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ act: '1420/2025', effective_to: '2026-06-30' }),
      expect.objectContaining({ act: '744/2022', effective_from: '2022-08-01' }),
    ]),
  );
  // Negative controls: prior-wording renumbering, unnumbered wrap-up, repeal placeholder sibling, cross-parent.
  for (const idx of [3, 4, 5, 6]) {
    expect(rows[idx]).toMatchObject({
      status: 'unresolved',
      unresolved: expect.arrayContaining([
        expect.objectContaining({ reason: 'ambiguous_element_identity' }),
      ]),
    });
  }

  // 2 a:9 before 1 a) takes effect (2026-01-15): 1 a) is a proven addition while older holds 2) under para_2!
  const runPre = await runToolContract(filawGetProvision, {
    statute: '888/2002',
    asof: '2026-01-15',
    provisions: ['2 a:9'],
  });
  expectTextParity(runPre);
  const [preRow] = filawGetProvision.output.parse(runPre.structuredContent).provisions ?? [];
  expect(preRow).toMatchObject({ status: 'found' });
  expect(preRow?.in_force_wording).toContain('Existing item 2.');
  expect(preRow?.in_force_wording).not.toContain('Added 1a wording.');
  expect(preRow?.snapshot_wording).toContain('Added 1a wording.');
});

it('unwraps sole-child <level><intro> and <level><wrapUp> version pairs while keeping unlinked and multi-child wrappers ambiguous (#94)', async () => {
  // 751/2023 42 § 3 mom. and 152 § 1 mom. (combined with #88 pending 12)/13) items) in FIN and SWE,
  // plus inherited version label inside <level><intro>, unlinked pair, and multi-child <level>.
  for (const language of ['fin', 'swe'] as const) {
    http?.restore();
    const isFin = language === 'fin';
    const num = isFin ? 889 : 890;
    const work = `/akn/fi/act/statute-consolidated/2023/${num}`;
    const uri = (label: string) => `${work}/${language}@${label}`;
    const olderBody = `<body>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_42"><num>42 §</num>
          <subsection eId="chp_5__sec_42__subsec_3v20240897" finlex:originalVersion="@20240897" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <intro eId="chp_5__sec_42__subsec_3v20240897__introv20240897"><p>${isFin ? 'Aiempi johdantokappale 897/2024:' : 'Tidigare inledning 897/2024:'}</p></intro>
            <paragraph eId="chp_5__sec_42__subsec_3v20240897__para_1"><num>1)</num><content><p>Kohta 1.</p></content></paragraph>
          </subsection>
        </section>
      </chapter>
      <chapter eId="chp_14"><num>${isFin ? '14 luku' : '14 kap.'}</num>
        <section eId="chp_14__sec_152"><num>152 §</num>
          <subsection eId="chp_14__sec_152__subsec_1">
            <intro eId="chp_14__sec_152__subsec_1__intro"><p>${isFin ? 'Joka tahallaan' : 'Den som uppsåtligen'}</p></intro>
            <paragraph eId="chp_14__sec_152__subsec_1__para_1"><num>1)</num><content><p>Item 1,</p></content></paragraph>
            <wrapUp eId="chp_14__sec_152__subsec_1__wrapUp"><p>${isFin ? 'Alkuperäinen loppukappale.' : 'Ursprungligt avslutande stycke.'}</p></wrapUp>
          </subsection>
        </section>
      </chapter>
    </body>`;
    const latestBody = `<body>
      <chapter eId="chp_5"><num>${isFin ? '5 luku' : '5 kap.'}</num>
        <section eId="chp_5__sec_42"><num>42 §</num>
          <subsection eId="chp_5__sec_42__subsec_3v20240897" finlex:originalVersion="@20240897" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <intro eId="chp_5__sec_42__subsec_3v20240897__introv20261233" finlex:originalVersion="@20261233"><p>${isFin ? 'Uusi johdantokappale 1233/2026:' : 'Ny inledning 1233/2026:'}</p></intro>
            <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1233/2026 muutettu johdantokappale tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:' : 'Det inledande stycket har ändrats genom L 1233/2026, som träder i kraft 1.1.2027. Den tidigare formen lyder:'}</p></content></hcontainer>
            <level><intro eId="chp_5__sec_42__subsec_3v20240897__introv20240897"><p>${isFin ? 'Aiempi johdantokappale 897/2024:' : 'Tidigare inledning 897/2024:'}</p></intro></level>
            <paragraph eId="chp_5__sec_42__subsec_3v20240897__para_1"><num>1)</num><content><p>Kohta 1.</p></content></paragraph>
          </subsection>
        </section>
        <section eId="chp_5__sec_43"><num>43 §</num>
          <subsection eId="chp_5__sec_43__subsec_1v20240897" finlex:originalVersion="@20240897" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <intro eId="chp_5__sec_43__subsec_1v20240897__introv20261233" finlex:originalVersion="@20261233"><p>No note new intro.</p></intro>
            <level><intro eId="chp_5__sec_43__subsec_1v20240897__introv20240897"><p>No note old intro.</p></intro></level>
          </subsection>
        </section>
        <section eId="chp_5__sec_44"><num>44 §</num>
          <subsection eId="chp_5__sec_44__subsec_1v20240897" finlex:originalVersion="@20240897" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <intro eId="chp_5__sec_44__subsec_1v20240897__introv20261233" finlex:originalVersion="@20261233"><p>Multi-child new intro.</p></intro>
            <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1233/2026 muutettu johdantokappale tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:' : 'Det inledande stycket har ändrats genom L 1233/2026, som träder i kraft 1.1.2027. Den tidigare formen lyder:'}</p></content></hcontainer>
            <level><intro eId="chp_5__sec_44__subsec_1v20240897__introv20240897"><p>Multi-child old intro.</p></intro><p>Extra sibling.</p></level>
          </subsection>
        </section>
      </chapter>
      <chapter eId="chp_14"><num>${isFin ? '14 luku' : '14 kap.'}</num>
        <section eId="chp_14__sec_152"><num>152 §</num>
          <subsection eId="chp_14__sec_152__subsec_1">
            <intro eId="chp_14__sec_152__subsec_1__intro"><p>${isFin ? 'Joka tahallaan' : 'Den som uppsåtligen'}</p></intro>
            <paragraph eId="chp_14__sec_152__subsec_1__para_1"><num>1)</num><content><p>Item 1,</p></content></paragraph>
            <paragraph eId="chp_14__sec_152__subsec_1__para_12v20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>12)</num><content><p>Pending item 12,</p></content></paragraph>
            <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1233/2026 lisätty 12 kohta tulee voimaan 1.1.2027.' : '12 punkten har tillfogats genom L 1233/2026, som träder i kraft 1.1.2027.'}</p></content></hcontainer>
            <level><wrapUp eId="chp_14__sec_152__subsec_1__wrapUpv20261233" finlex:originalVersion="@20261233" xmlns:finlex="http://data.finlex.fi/schema/finlex"><p>${isFin ? 'Uusi loppukappale 1233/2026.' : 'Nytt avslutande stycke 1233/2026.'}</p></wrapUp></level>
            <hcontainer name="noteAuthorial"><content><p>${isFin ? 'L:lla 1233/2026 muutettu loppukappale tulee voimaan 1.1.2027. Aiempi sanamuoto kuuluu:' : 'Det sista stycket har ändrats genom L 1233/2026, som träder i kraft 1.1.2027. Den tidigare formen lyder:'}</p></content></hcontainer>
            <wrapUp eId="chp_14__sec_152__subsec_1__wrapUp"><p>${isFin ? 'Alkuperäinen loppukappale.' : 'Ursprungligt avslutande stycke.'}</p></wrapUp>
          </subsection>
        </section>
      </chapter>
    </body>`;
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/897"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/787"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-07-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/1233"/><finlex:inForce><finlex:dateEntryIntoForce date="2027-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2026/1309"/><finlex:inForce><finlex:dateEntryIntoForce date="2026-12-20"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy></proprietary>`;
    const docs: Record<string, string> = {
      '20260787': olderBody,
      '20261233': latestBody,
      '20261309': latestBody,
    };
    http = stubFinlex([
      {
        match: base + uri('latest'),
        respond: new Response(expression(uri('20261309'), latestBody, { meta })),
      },
      {
        match: (request) => request.url.startsWith(`${base}${work}/${isFin ? 'swe' : 'fin'}@`),
        respond: new Response(null, { status: 404 }),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: Response.json(Object.keys(docs).map((label) => ({ akn_uri: uri(label) }))),
      },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
      {
        match: (request) => request.url.startsWith(`${base}${work}/${language}@`),
        respond: (request) => {
          const label = request.url.split('@')[1] ?? '';
          const body = docs[label];
          return body
            ? new Response(expression(uri(label), body, { meta }))
            : new Response(null, { status: 404 });
        },
      },
    ]);

    // 2026-12-25: 42 § 3 mom. selects 897/2024 intro; 152 § 1 mom. selects original wrapUp & hides pending 12);
    // 43 § 1 mom. (no prior-wording note) and 44 § 1 mom. (multi-child <level>) remain ambiguous_element_identity.
    const dec = await runToolContract(filawGetProvision, {
      statute: `${num}/2023`,
      language,
      asof: '2026-12-25',
      provisions: ['42 § 3 mom.', '152 § 1 mom.', '43 § 1 mom.', '44 § 1 mom.'],
    });
    expectTextParity(dec);
    const decRows = filawGetProvision.output.parse(dec.structuredContent).provisions ?? [];
    expect(decRows[0]).toMatchObject({ status: 'found' });
    expect(decRows[0]?.in_force_wording).toContain('897/2024');
    expect(decRows[0]?.in_force_wording).not.toContain('1233/2026');
    expect(decRows[0]?.snapshot_wording).toContain('1233/2026');

    expect(decRows[1]).toMatchObject({ status: 'found' });
    expect(decRows[1]?.in_force_wording).toContain(
      isFin ? 'Alkuperäinen loppukappale.' : 'Ursprungligt avslutande stycke.',
    );
    expect(decRows[1]?.in_force_wording).not.toContain('1233/2026');
    expect(decRows[1]?.in_force_wording).not.toContain('Pending item 12');
    expect(decRows[1]?.snapshot_wording).toContain('1233/2026');
    expect(decRows[1]?.snapshot_wording).toContain('Pending item 12');

    expect(decRows[2]).toMatchObject({
      status: 'unresolved',
      unresolved: [
        { path: 'chp_5__sec_43__subsec_1__intro', reason: 'ambiguous_element_identity' },
      ],
    });
    expect(decRows[3]).toMatchObject({
      status: 'unresolved',
      unresolved: [
        { path: 'chp_5__sec_44__subsec_1__intro', reason: 'ambiguous_element_identity' },
      ],
    });

    // 2027-01-01: selects 1233/2026 intro and wrapUp (+ item 12).
    const jan = await runToolContract(filawGetProvision, {
      statute: `${num}/2023`,
      language,
      asof: '2027-01-01',
      provisions: ['42 § 3 mom.', '152 § 1 mom.'],
    });
    expectTextParity(jan);
    const janRows = filawGetProvision.output.parse(jan.structuredContent).provisions ?? [];
    expect(janRows[0]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('1233/2026'),
    });
    expect(janRows[0]?.in_force_wording).not.toContain('897/2024');
    expect(janRows[1]).toMatchObject({
      status: 'found',
      in_force_wording: expect.stringContaining('1233/2026'),
    });
    expect(janRows[1]?.in_force_wording).toContain('Pending item 12');

    // Exact read (version: 20261309): preserves both clauses with zero unresolved issues.
    const exact = await runToolContract(filawGetProvision, {
      statute: `${num}/2023`,
      language,
      version: '20261309',
      provisions: ['42 § 3 mom.', '152 § 1 mom.'],
    });
    expectTextParity(exact);
    const exactRows = filawGetProvision.output.parse(exact.structuredContent).provisions ?? [];
    expect(exactRows[0]).toMatchObject({ status: 'found' });
    expect(exactRows[0]?.unresolved).toBeUndefined();
    expect(exactRows[0]?.markdown).toContain('1233/2026');
    expect(exactRows[0]?.markdown).toContain('897/2024');
    expect(exactRows[1]).toMatchObject({ status: 'found' });
    expect(exactRows[1]?.unresolved).toBeUndefined();
    expect(exactRows[1]?.markdown).toContain('1233/2026');
    expect(exactRows[1]?.markdown).toContain(
      isFin ? 'Alkuperäinen loppukappale.' : 'Ursprungligt avslutande stycke.',
    );
  }
});

it('reports conflict_not_checked with notice past the 6-lookup cap, reuses the 256-LRU on repeat, skips caching failures, and isolates cache keys by statute (#86)', async () => {
  // 1. 5-provision batch spanning 7 distinct unserved competing acts (modeled on RL 39-001/1889)
  const num = 8601;
  const work = `/akn/fi/act/statute-consolidated/2001/${num}`;
  const acts = [1, 2, 3, 4, 5, 6, 7].map((i) => ({
    label: `2022000${i}`,
    uri: `/akn/fi/act/statute/2022/${8600 + i}`,
    sec: 90 + i,
  }));
  const body = `<preface><p><docTitle>Rikoslakitesti</docTitle></p></preface><body>
    <chapter eId="chp_44"><num>44 luku</num><section eId="chp_44__sec_2v20230001"><num>2 §</num><content><p>44:2 teksti.</p></content></section></chapter>
    <chapter eId="chp_28"><num>28 luku</num><section eId="chp_28__sec_12av20230001"><num>12 a §</num><content><p>28:12a teksti.</p></content></section></chapter>
    <chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_12v20230001"><num>12 §</num><content><p>1:12 teksti.</p></content></section></chapter>
    <chapter eId="chp_25"><num>25 luku</num><section eId="chp_25__sec_4av20230001"><num>4 a §</num><content><p>25:4a teksti.</p></content></section></chapter>
    <chapter eId="chp_16"><num>16 luku</num><section eId="chp_16__sec_18v20230001"><num>18 §</num><content><p>16:18 teksti.</p></content></section></chapter>
  </body>`;
  // Every section is versioned @20230001 (commences 2023-01-01); the 7 earlier-adopted competing acts (20220001..7) commence 2025-06-01 (<= asof 2025-07-01).
  const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2001-01-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2023/1"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="2023-01-01"/></finlex:inForce>
      </finlex:statuteReference>
      ${acts
        .map(
          ({ uri }) => `<finlex:statuteReference>
        <finlex:ref href="${uri}"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="2025-06-01"/></finlex:inForce>
      </finlex:statuteReference>`,
        )
        .join('')}
    </finlex:amendedBy>
  </proprietary>`;

  const actFetches = new Map<string, number>();
  const makeUnrelatedAct = (actUri: string, sec: number) =>
    expression(
      `${actUri}/fin@`,
      `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2001/${num}">${num}/2001</affectedDocument>) 99 luvun ${sec} § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>99 luku</num><section><num>${sec} §</num><content><p>Muu pykälä.</p></content></section></chapter></hcontainer></body>`,
    );

  http = stubFinlex([
    {
      match: `${base}${work}/fin@latest`,
      respond: new Response(expression(`${work}/fin@20230001`, body, { meta })),
    },
    { match: `${base}${work}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: `${work}/fin@20230001` }]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2001/${num}/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    ...acts.map(({ uri, sec }) => ({
      match: `${base}${uri}/fin@`,
      respond: () => {
        actFetches.set(uri, (actFetches.get(uri) ?? 0) + 1);
        return new Response(makeUnrelatedAct(uri, sec));
      },
    })),
  ]);

  // Call 1: 6 acts fetched, 7th exceeds cap -> conflict_not_checked + notice naming 1 unchecked act
  const call1 = await runToolContract(filawGetProvision, {
    statute: `${num}/2001`,
    asof: '2025-07-01',
    provisions: ['44:2', '28:12a', '1:12', '25:4a', '16:18'],
  });
  expectTextParity(call1);
  const out1 = filawGetProvision.output.parse(call1.structuredContent);
  expect(actFetches.size).toBe(6);
  expect(out1.provisions?.every((p) => p.status === 'unresolved')).toBe(true);
  expect(out1.provisions?.every((p) => p.unresolved?.[0]?.reason === 'conflict_not_checked')).toBe(
    true,
  );
  expect(
    out1.notices?.some(
      (n) => /\b1 competing amending act\b/i.test(n) && /filaw_get_provision/i.test(n),
    ),
  ).toBe(true);

  // Call 2 (repeat): 6 cached acts hit LRU (no re-fetch), only the 7th is fetched -> all 5 resolve found!
  const call2 = await runToolContract(filawGetProvision, {
    statute: `${num}/2001`,
    asof: '2025-07-01',
    provisions: ['44:2', '28:12a', '1:12', '25:4a', '16:18'],
  });
  expectTextParity(call2);
  const out2 = filawGetProvision.output.parse(call2.structuredContent);
  expect(actFetches.size).toBe(7);
  expect([...actFetches.values()].every((count) => count === 1)).toBe(true);
  expect(out2.provisions?.every((p) => p.status === 'found')).toBe(true);
  expect(out2.notices).toBeUndefined();

  // 2. Failed fetch is NOT cached; unreadable valid XML IS cached as conflicting_effect; cache keys isolate statutes
  const failAct = '/akn/fi/act/statute/2022/8620';
  const unreadableAct = '/akn/fi/act/statute/2022/8621';
  const sharedAct = '/akn/fi/act/statute/2022/8622';
  let failUpstream = true;
  let failCalls = 0;
  let unreadableCalls = 0;
  let sharedCalls = 0;

  const setupStatute = (sNum: number, title: string, competingUri: string) => {
    const sWork = `/akn/fi/act/statute-consolidated/2001/${sNum}`;
    const sBody = `<preface><p><docTitle>${title}</docTitle></p></preface><body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1v20230001"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>`;
    const sMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2001-01-01"/></finlex:inForce>
      <finlex:amendedBy>
        <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2023/1"/><finlex:inForce><finlex:dateEntryIntoForce date="2023-01-01"/></finlex:inForce></finlex:statuteReference>
        <finlex:statuteReference><finlex:ref href="${competingUri}"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-06-01"/></finlex:inForce></finlex:statuteReference>
      </finlex:amendedBy>
    </proprietary>`;
    return [
      {
        match: `${base}${sWork}/fin@latest`,
        respond: new Response(expression(`${sWork}/fin@20230001`, sBody, { meta: sMeta })),
      },
      { match: `${base}${sWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
      {
        match: `${base}/akn/fi/act/statute/2001/${sNum}/fin@`,
        respond: new Response(null, { status: 404 }),
      },
    ];
  };

  http.restore();
  http = stubFinlex([
    ...setupStatute(8602, 'Virhelaki', failAct),
    ...setupStatute(8603, 'Lukematonlaki', unreadableAct),
    ...setupStatute(8604, 'Eristyslaki A', sharedAct),
    ...setupStatute(8605, 'Eristyslaki B', sharedAct),
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(
        [8602, 8603, 8604, 8605].map((id) => ({
          akn_uri: `/akn/fi/act/statute-consolidated/2001/${id}/fin@20230001`,
        })),
      ),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}${failAct}/fin@`,
      respond: () => {
        failCalls++;
        if (failUpstream) return new Response(null, { status: 403 });
        return new Response(
          expression(
            `${failAct}/fin@`,
            `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2001/8602">8602/2001</affectedDocument>) 9 luvun 5 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>9 luku</num><section><num>5 §</num><content><p>Muu.</p></content></section></chapter></hcontainer></body>`,
          ),
        );
      },
    },
    {
      match: `${base}${unreadableAct}/fin@`,
      respond: () => {
        unreadableCalls++;
        return new Response(
          expression(
            `${unreadableAct}/fin@`,
            `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2001/8603">8603/2001</affectedDocument>) voimaantulosäännöksen 1 momentti seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteTextWrapper"><content><p>Voimaantulo.</p></content></hcontainer></body>`,
          ),
        );
      },
    },
    {
      match: `${base}${sharedAct}/fin@`,
      respond: () => {
        sharedCalls++;
        return new Response(
          expression(
            `${sharedAct}/fin@`,
            `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2001/8604">8604/2001</affectedDocument>) 9 luvun 5 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>9 luku</num><section><num>5 §</num><content><p>Muu.</p></content></section></chapter></hcontainer></body>`,
          ),
        );
      },
    },
  ]);

  // Transient 500 -> conflict_not_checked + notice on filaw_get_statute; recovered call 2 re-fetches and resolves found
  const fail1 = await runToolContract(filawGetStatute, {
    statute: '8602/2001',
    asof: '2025-07-01',
  });
  expectTextParity(fail1);
  const fail1Out = filawGetStatute.output.parse(fail1.structuredContent);
  expect(fail1Out.chapters?.[0]?.sections?.[0]?.unresolved).toEqual([
    { path: 'chp_1__sec_1', reason: 'conflict_not_checked' },
  ]);
  expect(fail1Out.notices?.some((n) => /1 competing amending act/i.test(n))).toBe(true);

  failUpstream = false;
  const fail2 = await runToolContract(filawGetStatute, {
    statute: '8602/2001',
    asof: '2025-07-01',
  });
  expectTextParity(fail2);
  const fail2Out = filawGetStatute.output.parse(fail2.structuredContent);
  expect(fail2Out.chapters?.[0]?.sections?.[0]?.state).toBe('effective');
  expect(fail2Out.notices).toBeUndefined();
  expect(failCalls).toBe(2);

  // Unreadable valid XML -> conflicting_effect (NO unchecked notice), cached on repeat (1 fetch total)
  const unread1 = await runToolContract(filawGetProvision, {
    statute: '8603/2001',
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(unread1);
  expect(filawGetProvision.output.parse(unread1.structuredContent)).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: 'chp_1__sec_1', reason: 'conflicting_effect' }],
      },
    ],
  });
  expect(filawGetProvision.output.parse(unread1.structuredContent).notices).toBeUndefined();

  const unread2 = await runToolContract(filawGetProvision, {
    statute: '8603/2001',
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(unread2);
  expect(unreadableCalls).toBe(1);

  // Multi-statute cache isolation: sharedAct targets 8604/2001 (rules out 1:1 on 8604), NOT 8605/2001 (conflicting_effect on 8605)
  const isoA = await runToolContract(filawGetProvision, {
    statute: '8604/2001',
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(isoA);
  expect(filawGetProvision.output.parse(isoA.structuredContent).provisions?.[0]?.status).toBe(
    'found',
  );

  const isoB = await runToolContract(filawGetProvision, {
    statute: '8605/2001',
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(isoB);
  expect(filawGetProvision.output.parse(isoB.structuredContent).provisions?.[0]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_1__sec_1', reason: 'conflicting_effect' }],
  });
  expect(sharedCalls).toBe(1); // document cache still holds sharedAct XML; enactedScope ran separately for 8605!

  // 3. 256-entry LRU eviction & recency refresh, plus aborted fetch does not degrade or cache
  const lruWork = '/akn/fi/act/statute-consolidated/2001/8690';
  const lruFetches = new Map<number, number>();
  const lruBody = `<preface><p><docTitle>Lrulaki</docTitle></p></preface><body><chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_1v20230001"><num>1 §</num><content><p>Teksti.</p></content></section></chapter></body>`;
  const lruStatute = (actId: number) =>
    expression(`${lruWork}/fin@20230001`, lruBody, {
      meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <finlex:inForce><finlex:dateEntryIntoForce date="2001-01-01"/></finlex:inForce>
        <finlex:amendedBy>
          <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2023/1"/><finlex:inForce><finlex:dateEntryIntoForce date="2023-01-01"/></finlex:inForce></finlex:statuteReference>
          <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2022/${actId}"/><finlex:inForce><finlex:dateEntryIntoForce date="2025-06-01"/></finlex:inForce></finlex:statuteReference>
        </finlex:amendedBy>
      </proprietary>`,
    });
  const lruActXml = (actId: number) =>
    expression(
      `/akn/fi/act/statute/2022/${actId}/fin@`,
      `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2001/8690">8690/2001</affectedDocument>) 99 luvun 1 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>99 luku</num><section><num>1 §</num><content><p>Muu.</p></content></section></chapter></hcontainer></body>`,
    );

  // Use statuteHistory directly to exercise 256-entry eviction & LRU refresh without hitting the 64-entry document cache
  const { statuteHistory, statuteSnapshot } = await import('@/services/finlex/statute-history.js');
  http.restore();
  http = stubFinlex([
    {
      match: /\/akn\/fi\/act\/statute\/2022\/(\d+)\/fin@$/,
      respond: (req) => {
        const id = Number(/\/2022\/(\d+)\/fin@$/.exec(req.url)?.[1]);
        lruFetches.set(id, (lruFetches.get(id) ?? 0) + 1);
        return new Response(lruActXml(id));
      },
    },
  ]);

  const checkAct = async (actId: number, signal = new AbortController().signal) => {
    const doc = parseDocuments(lruStatute(actId))[0];
    if (!doc) throw new Error('Expected parsed statute');
    const snap = statuteSnapshot(doc);
    const hist = statuteHistory(snap, ['20230001'], '2025-07-01', signal, 'Lrulaki');
    const sec = snap.sections[0];
    if (!sec) throw new Error('Expected section');
    return hist.resolve(sec);
  };

  // Fill 256 distinct act entries (9001..9256); 9001 is oldest, 9002 is second-oldest
  for (let id = 9001; id <= 9256; id++) {
    const res = await checkAct(id);
    expect(res.issues).toEqual([]);
  }
  expect(lruFetches.get(9001)).toBe(1);
  expect(lruFetches.get(9002)).toBe(1);

  // Touch 9001 to refresh its LRU position (must be a cache hit, zero extra fetch)
  await checkAct(9001);
  expect(lruFetches.get(9001)).toBe(1);

  // Insert 257th entry (9257): evicts 9002 (now oldest), keeps 9001!
  await checkAct(9257);
  expect(lruFetches.get(9257)).toBe(1);

  // Re-check 9001 (still in LRU -> still 1 fetch) vs 9002 (evicted from LRU AND 64-entry doc cache -> re-fetches = 2!)
  await checkAct(9001);
  expect(lruFetches.get(9001)).toBe(1);
  await checkAct(9002);
  expect(lruFetches.get(9002)).toBe(2);

  // Caller AbortSignal cancellation during enactedScope lookup rethrows instead of degrading or caching
  const abortController = new AbortController();
  abortController.abort(new DOMException('Cancelled', 'AbortError'));
  await expect(checkAct(9999, abortController.signal)).rejects.toThrow();
  expect(lruFetches.get(9999)).toBeUndefined();
});

it('resolves chapterless section scopes, amending-act targets, unchaptered paths, and annex enacting-clause checks (#87)', async () => {
  // Exact captured Finlex enacting clauses from 57/2011, 283/2007, 1339/2011 (targeting 886/2011), and 896/2017
  const act57 = expression(
    '/akn/fi/act/statute/2011/57/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num><content><p>Oleskelulupa.</p></content></section></hcontainer></body>`,
  );
  const act283 = expression(
    '/akn/fi/act/statute/2007/283/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="insertions"><i>lisätään</i> 30 päivänä huhtikuuta 2004 annettuun ulkomaalaislakiin (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) uusi 152 a § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><chapter><num>9 luku</num><section><num>152 a §</num><content><p>Kauttakulku.</p></content></section></chapter></hcontainer></body>`,
  );
  const act1339 = expression(
    '/akn/fi/act/statute/2011/1339/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain muuttamisesta annetun lain (<affectedDocument href="/akn/fi/act/statute/2011/886">886/2011</affectedDocument>) 68 §:n 2 momentti seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><section><num>68 §</num><subsection><content><p>Peruuttaminen.</p></content></subsection></section></hcontainer></body>`,
  );
  const act896 = expression(
    '/akn/fi/act/statute/2017/896/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain muuttamisesta annetun lain (<affectedDocument href="/akn/fi/act/statute/2011/886">886/2011</affectedDocument>) voimaantulosäännöksen 1 momentti seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteTextWrapper"><content><p>Voimaantulo.</p></content></hcontainer></body>`,
  );
  const actAnnex = expression(
    '/akn/fi/act/statute/2011/58/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § ja liite 1 seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num><content><p>Oleskelulupa.</p></content></section></hcontainer><hcontainer name="attachments"><hcontainer name="attachment"><content><p>Liite 1</p></content></hcontainer></hcontainer></body>`,
  );

  const alienWork = '/akn/fi/act/statute-consolidated/2004/301';
  const alienBody = `<preface><p><docTitle>Ulkomaalaislaki</docTitle></p></preface>
    <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <chapter eId="chp_2"><num>2 luku</num>
        <section eId="chp_2__sec_17v20110266"><num>17 §</num><content><p>Viisumi 17.</p></content></section>
        <section eId="chp_2__sec_33v20130668"><num>33 §</num><content><p>Oleskelulupa 33.</p></content></section>
      </chapter>
      <chapter eId="chp_4"><num>4 luku</num>
        <section eId="chp_4__sec_48v20110266"><num>48 §</num><content><p>Neuvostoliitto 48.</p></content></section>
        <section eId="chp_4__sec_68v20130668"><num>68 §</num><content><p>Poliisi 68.</p></content></section>
      </chapter>
      <chapter eId="chp_9"><num>9 luku</num>
        <section eId="chp_9__sec_153v20070360"><num>153 §</num><content><p>Maasta poistaminen 153.</p></content></section>
      </chapter>
      <chapter eId="chp_10"><num>10 luku</num>
        <section eId="chp_10__sec_160v20180100"><num>160 §</num><content><p>Voimaantulo-konflikti 160.</p></content></section>
      </chapter>
      <part eId="part_4"><num>IV OSA</num>
        <section eId="part_4__sec_110v20110266"><num>110 §</num><content><p>Osan pykälä 110.</p></content></section>
      </part>
      <hcontainer name="attachments">
        <hcontainer eId="attachment_1" name="attachment">
          <heading finlex:originalVersion="@20110266">Liite 1 <ref href="#entryIntoForce_20110266">(1.4.2011/266)</ref></heading>
          <content><p>Liite 1 sisältö.</p></content>
        </hcontainer>
      </hcontainer>
    </body>`;
  const alienMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2004-05-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2007/283"/><finlex:inForce><finlex:dateEntryIntoForce date="2007-06-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2007/360"/><finlex:inForce><finlex:dateEntryIntoForce date="2007-05-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/57"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-05-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/266"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-04-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/886"/><finlex:inForce><finlex:dateEntryIntoForce date="2012-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/1339"/><finlex:inForce><finlex:dateEntryIntoForce date="2014-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2013/668"/><finlex:inForce><finlex:dateEntryIntoForce date="2013-10-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2017/896"/><finlex:inForce><finlex:dateEntryIntoForce date="2018-06-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2018/100"/><finlex:inForce><finlex:dateEntryIntoForce date="2018-02-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;

  // Separate unchaptered statute (sec_17 vs 57/2011-style act) and annex-conflict statute
  const unchpWork = '/akn/fi/act/statute-consolidated/2004/8702';
  const unchpAct = expression(
    '/akn/fi/act/statute/2010/8702/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2004/8702">8702/2004</affectedDocument>) 48 § seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num><content><p>Muutettu 48.</p></content></section></hcontainer></body>`,
  );
  const unchpBody = `<preface><p><docTitle>Luvuton laki</docTitle></p></preface>
    <body>
      <section eId="sec_17v20110266"><num>17 §</num><content><p>Luvuton 17.</p></content></section>
      <section eId="sec_48v20110266"><num>48 §</num><content><p>Luvuton 48.</p></content></section>
    </body>`;
  const unchpMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2004-05-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2010/8702"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-05-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/266"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-04-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;

  http = stubFinlex([
    {
      match: `${base}${alienWork}/fin@latest`,
      respond: new Response(
        expression(`${alienWork}/fin@20180100`, alienBody, { meta: alienMeta }),
      ),
    },
    { match: `${base}${alienWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: `${base}${unchpWork}/fin@latest`,
      respond: new Response(
        expression(`${unchpWork}/fin@20110266`, unchpBody, { meta: unchpMeta }),
      ),
    },
    { match: `${base}${unchpWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([
        { akn_uri: `${unchpWork}/fin@20110266` },
        { akn_uri: `${alienWork}/fin@20180100` },
      ]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2004/301/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    {
      match: `${base}/akn/fi/act/statute/2004/8702/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    { match: `${base}/akn/fi/act/statute/2011/57/fin@`, respond: new Response(act57) },
    { match: `${base}/akn/fi/act/statute/2011/58/fin@`, respond: new Response(actAnnex) },
    { match: `${base}/akn/fi/act/statute/2007/283/fin@`, respond: new Response(act283) },
    { match: `${base}/akn/fi/act/statute/2011/1339/fin@`, respond: new Response(act1339) },
    { match: `${base}/akn/fi/act/statute/2017/896/fin@`, respond: new Response(act896) },
    { match: `${base}/akn/fi/act/statute/2010/8702/fin@`, respond: new Response(unchpAct) },
  ]);

  // 1. 301/2004: 17 § (vs 57/2011), 153 § (vs 283/2007), 33 § (vs 1339/2011 -> 886/2011), and chapterless part_4__sec_110 all resolve found;
  //    48 § (named by 57/2011), 68 § (named by 1339/2011), and 160 § (vs 896/2017 commencement amendment) retain conflicting_effect!
  const provRun = await runToolContract(filawGetProvision, {
    statute: '301/2004',
    asof: '2025-07-01',
    provisions: ['17 §', '153 §', '33 §', '110 §', '48 §', '68 §', '160 §'],
  });
  expectTextParity(provRun);
  const rows = filawGetProvision.output.parse(provRun.structuredContent).provisions ?? [];
  expect(rows[0]?.status).toBe('found'); // 17 § rules out 57/2011
  expect(rows[1]?.status).toBe('found'); // 153 § rules out 283/2007
  expect(rows[2]?.status).toBe('found'); // 33 § rules out 1339/2011 via 886/2011 in amendedBy
  expect(rows[3]?.status).toBe('found'); // part_4__sec_110 (unchaptered part) rules out 57/2011
  expect(rows[4]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_4__sec_48', reason: 'conflicting_effect' }],
  });
  expect(rows[5]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_4__sec_68', reason: 'conflicting_effect' }],
  });
  expect(rows[6]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_10__sec_160', reason: 'conflicting_effect' }],
  });

  // 2. Unchaptered statute (sec_17 vs sec_48)
  const unchpRun = await runToolContract(filawGetProvision, {
    statute: '8702/2004',
    asof: '2025-07-01',
    provisions: ['17 §', '48 §'],
  });
  expectTextParity(unchpRun);
  const unchpRows = filawGetProvision.output.parse(unchpRun.structuredContent).provisions ?? [];
  expect(unchpRows[0]?.status).toBe('found');
  expect(unchpRows[1]).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'sec_48', reason: 'conflicting_effect' }],
  });

  // 3. resolveAnnex(): 57/2011 (section-only, no annex mention, no attachments) is ruled out -> annex resolves effective!
  const annexOk = await runToolContract(filawGetStatute, {
    statute: '301/2004',
    asof: '2025-07-01',
    part: 'liite 1',
  });
  expectTextParity(annexOk);
  expect(filawGetStatute.output.parse(annexOk.structuredContent).annexes?.[0]).toMatchObject({
    selector: 'attachment_1',
    state: 'effective',
  });

  // 4. resolveAnnex() negative control: act mentioning liite retains conflicting_effect on annex!
  const annexConflictStatute = '/akn/fi/act/statute-consolidated/2004/8703';
  const actAnnex8703 = expression(
    '/akn/fi/act/statute/2010/8703/fin@',
    `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p><blockContainer><block name="substitutions"><i>muutetaan</i> lain (<affectedDocument href="/akn/fi/act/statute/2004/8703">8703/2004</affectedDocument>) 48 § ja liite 1 seuraavasti:</block></blockContainer></formula></preamble><body><hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num><content><p>Oleskelulupa.</p></content></section></hcontainer><hcontainer name="attachments"><hcontainer name="attachment"><content><p>Liite 1</p></content></hcontainer></hcontainer></body>`,
  );
  const annexBody8703 = `<preface><p><docTitle>Liitekonfliktilaki</docTitle></p></preface>
    <body xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <section eId="sec_1"><num>1 §</num><content><p>A.</p></content></section>
      <hcontainer name="attachments">
        <hcontainer eId="attachment_1" name="attachment">
          <heading finlex:originalVersion="@20110266">Liite 1 <ref href="#entryIntoForce_20110266">(1.4.2011/266)</ref></heading>
          <content><p>Liite 1 sisältö.</p></content>
        </hcontainer>
      </hcontainer>
    </body>`;
  const annexMeta8703 = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2004-05-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2010/8703"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-05-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/266"/><finlex:inForce><finlex:dateEntryIntoForce date="2011-04-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;
  const annexFailStatute = '/akn/fi/act/statute-consolidated/2004/8704';
  const annexMeta8704 = annexMeta8703.replace(
    '/akn/fi/act/statute/2010/8703',
    '/akn/fi/act/statute/2010/8704',
  );

  http.restore();
  http = stubFinlex([
    {
      match: `${base}${annexConflictStatute}/fin@latest`,
      respond: new Response(
        expression(`${annexConflictStatute}/fin@20110266`, annexBody8703, { meta: annexMeta8703 }),
      ),
    },
    {
      match: `${base}${annexConflictStatute}/swe@latest`,
      respond: new Response(null, { status: 404 }),
    },
    {
      match: `${base}${annexFailStatute}/fin@latest`,
      respond: new Response(
        expression(`${annexFailStatute}/fin@20110266`, annexBody8703, { meta: annexMeta8704 }),
      ),
    },
    {
      match: `${base}${annexFailStatute}/swe@latest`,
      respond: new Response(null, { status: 404 }),
    },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([
        { akn_uri: `${annexConflictStatute}/fin@20110266` },
        { akn_uri: `${annexFailStatute}/fin@20110266` },
      ]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: /\/akn\/fi\/act\/statute\/2004\/870[34]\/fin@/,
      respond: new Response(null, { status: 404 }),
    },
    { match: `${base}/akn/fi/act/statute/2010/8703/fin@`, respond: new Response(actAnnex8703) },
    {
      match: `${base}/akn/fi/act/statute/2010/8704/fin@`,
      respond: new Response(null, { status: 500 }),
    },
  ]);

  const annexConflict = await runToolContract(filawGetStatute, {
    statute: '8703/2004',
    asof: '2025-07-01',
    part: 'liite 1',
  });
  expectTextParity(annexConflict);
  expect(filawGetStatute.output.parse(annexConflict.structuredContent).annexes?.[0]).toMatchObject({
    state: 'unresolved',
    unresolved: [{ path: 'attachment_1', reason: 'conflicting_effect' }],
  });

  // 5. resolveAnnex() shares #86 conflict_not_checked + notice on fetch failure
  const annexUnchecked = await runToolContract(filawGetStatute, {
    statute: '8704/2004',
    asof: '2025-07-01',
    part: 'liite 1',
  });
  expectTextParity(annexUnchecked);
  const annexUncheckedOut = filawGetStatute.output.parse(annexUnchecked.structuredContent);
  expect(annexUncheckedOut.annexes?.[0]).toMatchObject({
    state: 'unresolved',
    unresolved: [{ path: 'attachment_1', reason: 'conflict_not_checked' }],
  });
  expect(annexUncheckedOut.notices?.some((n) => /1 competing amending act/i.test(n))).toBe(true);

  // 6. Negative control: 1339/2011 targeting 886/2011 stays conflicting_effect when 886/2011 is NOT in the statute's amendedBy
  const unlinkedWork = '/akn/fi/act/statute-consolidated/2004/8705';
  const unlinkedBody = `<preface><p><docTitle>Muu laki</docTitle></p></preface><body><chapter eId="chp_2"><num>2 luku</num><section eId="chp_2__sec_33v20130668"><num>33 §</num><content><p>Teksti.</p></content></section></chapter></body>`;
  const unlinkedMeta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
    <finlex:inForce><finlex:dateEntryIntoForce date="2004-05-01"/></finlex:inForce>
    <finlex:amendedBy>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2011/1339"/><finlex:inForce><finlex:dateEntryIntoForce date="2014-01-01"/></finlex:inForce></finlex:statuteReference>
      <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2013/668"/><finlex:inForce><finlex:dateEntryIntoForce date="2013-10-01"/></finlex:inForce></finlex:statuteReference>
    </finlex:amendedBy>
  </proprietary>`;
  http.restore();
  http = stubFinlex([
    {
      match: `${base}${unlinkedWork}/fin@latest`,
      respond: new Response(
        expression(`${unlinkedWork}/fin@20130668`, unlinkedBody, { meta: unlinkedMeta }),
      ),
    },
    { match: `${base}${unlinkedWork}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: `${unlinkedWork}/fin@20130668` }]),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2004/8705/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    { match: `${base}/akn/fi/act/statute/2011/1339/fin@`, respond: new Response(act1339) },
  ]);
  const unlinkedRun = await runToolContract(filawGetProvision, {
    statute: '8705/2004',
    asof: '2025-07-01',
    provisions: ['33 §'],
  });
  expectTextParity(unlinkedRun);
  expect(
    filawGetProvision.output.parse(unlinkedRun.structuredContent).provisions?.[0],
  ).toMatchObject({
    status: 'unresolved',
    unresolved: [{ path: 'chp_2__sec_33', reason: 'conflicting_effect' }],
  });
});
