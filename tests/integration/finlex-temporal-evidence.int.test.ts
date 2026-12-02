/** @fileoverview Temporal evidence regressions through the provision tool contract. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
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
) {
  const work = `/akn/fi/act/statute-consolidated/2001/${number}`;
  const uri = (label: string) => `${work}/fin@${label}`;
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
    { match: `${base}${work}/fin@latest`, respond: expressionAt(latest, adopted) },
    { match: `${base}${work}/swe@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(Object.keys(versions).map((label) => ({ akn_uri: uri(label) }))),
    },
    ...Object.entries(versions).map(([label, body]) => ({
      match: base + uri(label),
      respond: body ? expressionAt(label, body) : new Response(null, { status: 404 }),
    })),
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
    in_force_wording: expect.stringMatching(/Earlier heading\.[\s\S]*Effective item\./),
    evidence: expect.arrayContaining([
      expect.objectContaining({ path: item, expression_uri: uri(latest), label: latest }),
    ]),
  });
  expect(results?.[0]?.in_force_wording).not.toContain('Older item.');
  expect(results?.[1]).toEqual(results?.[0]);
  expect(http?.calls.filter(({ request }) => request.url === base + uri(earliest))).toHaveLength(1);
});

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
