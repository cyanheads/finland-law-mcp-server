/**
 * @fileoverview Tool-level filaw_list_amendments tests for #89, #95, and #96 notice forwarding.
 * @module tests/integration/finlex-amendment-dates
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex> | undefined;

afterEach(() => {
  http?.restore();
  http = undefined;
});

function refNode(
  year: number,
  num: number,
  starts: readonly string[] = [],
  ends: readonly string[] = [],
  note?: string,
) {
  const inForce =
    starts.length || ends.length
      ? `<finlex:inForce>${starts.map((d) => `<finlex:dateEntryIntoForce date="${d}"/>`).join('')}${ends.map((d) => `<finlex:dateInForceEnd date="${d}"/>`).join('')}</finlex:inForce>`
      : '';
  const editorial = note ? `<finlex:noteEditorial>${note}</finlex:noteEditorial>` : '';
  return `<finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/${year}/${num}">${num}/${year}</finlex:ref>${inForce}${editorial}</finlex:statuteReference>`;
}

function eifBlock(label: string, paragraphs: readonly string[], notes: readonly string[] = []) {
  return `<hcontainer eId="entryIntoForce_${label}" name="entryIntoForce"><heading>${label}:</heading><content>${paragraphs.map((p) => `<p>${p}</p>`).join('')}${notes.map((n, i) => `<block eId="note_${label}_${i}" name="noteAuthorial">${n}</block>`).join('')}</content></hcontainer>`;
}

function setupStatute({
  year,
  num,
  language = 'fin',
  latest = '20261422',
  amendedBy,
  blocks,
  sections = '<chapter eId="chp_1"><num>1 luku</num><section eId="chp_1__sec_2"><num>2 §</num><content><p>Text.</p></content></section><section eId="chp_1__sec_97"><num>97 §</num><content><p>Text.</p></content></section></chapter>',
}: {
  year: number;
  num: number;
  language?: 'fin' | 'swe';
  latest?: string;
  amendedBy: string;
  blocks: string;
  sections?: string;
}) {
  const work = `/akn/fi/act/statute-consolidated/${year}/${num}`;
  const latestUri = `${work}/${language}@${latest}`;
  const xml = expression(
    latestUri,
    `<body>${sections}<hcontainer name="amendments">${blocks}</hcontainer></body>`,
    {
      meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <finlex:inForce><finlex:dateEntryIntoForce date="${year}-01-01"/></finlex:inForce>
        <finlex:amendedBy>${amendedBy}</finlex:amendedBy>
      </proprietary>`,
    },
  );
  http = stubFinlex([
    { match: `${base}${work}/${language}@latest`, respond: new Response(xml) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json([{ akn_uri: latestUri }]),
    },
  ]);
  return `${num}/${year}`;
}

describe('filaw_list_amendments (#89, #95, #96)', () => {
  it('matches postponed, earlier, and recorded start dates, emits other_starts and undated_rows in FIN and SWE, and excludes non-start dates', async () => {
    for (const language of ['fin', 'swe'] as const) {
      http?.restore();
      const isFin = language === 'fin';
      const statute = setupStatute({
        year: 1992,
        num: 1535,
        language,
        amendedBy:
          refNode(2026, 1422, [], [], isFin ? 'Muutt. 97 §' : 'Ändrar 97 §') +
          refNode(2026, 1206, ['2027-01-01'], [], isFin ? 'Muutt. 33 b §' : 'Ändrar 33 b §') +
          refNode(2024, 702, ['2025-01-01'], [], isFin ? 'Muutt. 64 a §' : 'Ändrar 64 a §') +
          refNode(2022, 1300, ['2023-01-01'], [], isFin ? 'Muutt. 97 §' : 'Ändrar 97 §') +
          refNode(2021, 1264, ['2023-01-01'], [], isFin ? 'Muutt. 124 b §' : 'Ändrar 124 b §') +
          refNode(2021, 619, ['2021-07-01'], [], isFin ? 'Muutt. 97 §' : 'Ändrar 97 §') +
          refNode(2009, 1248, [], [], isFin ? 'Muutt. 48 §' : 'Ändrar 48 §') +
          refNode(2007, 545, [], [], isFin ? 'Muutt. 2 §' : 'Ändrar 2 §'),
        blocks:
          eifBlock('20261206', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2027. Sen 33 b § tulee kuitenkin voimaan vasta 1 päivänä tammikuuta 2028.'
              : 'Denna lag träder i kraft den 1 januari 2027. Lagens 33 b § träder dock i kraft först den 1 januari 2028.',
          ]) +
          eifBlock('20240702', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025. Lain 64 a § tulee voimaan 1 päivänä tammikuuta 2026 ja on voimassa 31 päivään joulukuuta 2029. (8.11.2024/602)'
              : 'Denna lag träder i kraft den 1 januari 2025. Lagens 64 a § träder i kraft den 1 januari 2026 och gäller till och med den 31 december 2029. (8.11.2024/602)',
          ]) +
          eifBlock('20221300', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2023.'
              : 'Denna lag träder i kraft den 1 januari 2023.',
          ]) +
          eifBlock('20211264', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2023. Tämän lain 124 b §:n 3 kohta tulee kuitenkin voimaan jo 1 päivänä tammikuuta 2022.'
              : 'Denna lag träder i kraft den 1 januari 2023. Bestämmelsen i 124 b § 3 punkten träder dock i kraft redan den 1 januari 2022.',
          ]) +
          eifBlock('20210619', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä heinäkuuta 2021. Sen 97 ja 100 § sekä 100 §:n edellä olevan väliotsikon kumoaminen tulevat kuitenkin voimaan vasta 1 päivänä tammikuuta 2023 ja niitä sovelletaan ensimmäisen kerran vuodelta 2023.'
              : 'Denna lag träder i kraft den 1 juli 2021. Bestämmelserna i 97 §, upphävandet av mellanrubriken före 100 § och 100 § träder dock i kraft först den 1 januari 2023 och de tillämpas första gången vid beskattningen för 2023.',
          ]) +
          eifBlock('20091248', [
            isFin
              ? 'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana. Lain 48 §:n 8 momentti on voimassa 31 päivään joulukuuta 2010.'
              : 'Denna lag träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet. Lagens 48 § 8 mom. är i kraft till och med den 31 december 2010.',
          ]) +
          eifBlock(
            '20070545',
            [
              isFin
                ? 'Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'
                : 'Om ikraftträdandet av denna lag föreskrivs genom förordning av statsrådet.',
            ],
            [
              isFin
                ? 'Tämä laki on kumottu L:n 1520/2011 mukaisesti 1.1.2012 alkaen.'
                : 'Denna lag har upphävts genom L 29.12.2011/1520, som gäller fr.o.m. 1.1.2012.',
            ],
          ),
      });

      // 1) 2023-01-01..2023-01-01 includes 619/2021 via other_starts alongside recorded 1300/2022 and 1264/2021, and reports undated_rows: 3.
      const on2023 = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '2023-01-01',
        effective_to: '2023-01-01',
        limit: 100,
      });
      expectTextParity(on2023);
      const data2023 = filawListAmendments.output.parse(on2023.structuredContent);
      expect(data2023.rows?.map((r) => r.act)).toEqual(['1300/2022', '1264/2021', '619/2021']);
      expect(data2023.rows?.find((r) => r.act === '619/2021')).toMatchObject({
        effective_from: ['2021-07-01'],
        other_starts: ['2023-01-01'],
      });
      expect(data2023.undated_rows).toBe(3);
      expect(data2023.notices).toBeUndefined();

      // 2) >= 2028-01-01 includes 1206/2026 via other_starts.
      const on2028 = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '2028-01-01',
        limit: 100,
      });
      expectTextParity(on2028);
      const data2028 = filawListAmendments.output.parse(on2028.structuredContent);
      expect(data2028.rows?.map((r) => r.act)).toEqual(['1206/2026']);
      expect(data2028.rows?.[0]).toMatchObject({
        effective_from: ['2027-01-01'],
        other_starts: ['2028-01-01'],
      });
      expect(data2028.undated_rows).toBe(3);

      // 3) 2022-01-01..2022-01-01 matches earlier provision start on 1264/2021.
      const on2022 = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '2022-01-01',
        effective_to: '2022-01-01',
      });
      expectTextParity(on2022);
      const data2022 = filawListAmendments.output.parse(on2022.structuredContent);
      expect(data2022.rows?.map((r) => r.act)).toEqual(['1264/2021']);
      expect(data2022.rows?.[0]).toMatchObject({
        effective_from: ['2023-01-01'],
        other_starts: ['2022-01-01'],
      });

      // 4) Non-start validity-end date (2029-12-31) and repeal date (2012-01-01) do not match.
      const on2029 = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '2029-12-31',
        effective_to: '2029-12-31',
      });
      expectTextParity(on2029);
      const data2029 = filawListAmendments.output.parse(on2029.structuredContent);
      expect(data2029.rows).toEqual([]);
      expect(data2029.total).toBe(0);
      expect(data2029.undated_rows).toBe(3);

      // 5) Unfiltered call omits undated_rows; status filter runs before undated_rows; provision + offset run after.
      const unfiltered = await runToolContract(filawListAmendments, { statute, language });
      expectTextParity(unfiltered);
      expect(
        filawListAmendments.output.parse(unfiltered.structuredContent).undated_rows,
      ).toBeUndefined();

      const statusThenDate = await runToolContract(filawListAmendments, {
        statute,
        language,
        status: 'in_force',
        effective_from: '2023-01-01',
        effective_to: '2023-01-01',
        provision: '1:97',
        offset: 5,
      });
      expectTextParity(statusThenDate);
      const statusData = filawListAmendments.output.parse(statusThenDate.structuredContent);
      expect(statusData.undated_rows).toBe(0);
      expect(statusData.total).toBe(2);
      expect(statusData.rows).toEqual([]);
    }
  });

  it('matches standalone other_starts when recorded effective_from is empty (1206/2022) and surfaces whole-act deferral status (#89)', async () => {
    for (const language of ['fin', 'swe'] as const) {
      http?.restore();
      const isFin = language === 'fin';
      const statute = setupStatute({
        year: 2004,
        num: 301,
        language,
        latest: '20260577',
        amendedBy:
          refNode(2022, 1206, []) + refNode(2014, 1331, ['2015-01-01']) + refNode(2007, 545, []),
        blocks:
          eifBlock('20221206', [
            isFin
              ? 'Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'
              : 'Bestämmelser om ikraftträdandet av denna lag utfärdas genom förordning av statsrådet.',
            isFin
              ? 'Lain 3 §:n 21 kohta sekä 183 § tulevat voimaan 1 päivänä tammikuuta 2023.'
              : 'Bestämmelserna i 3 § 21 punkten och 183 § träder i kraft den 1 januari 2023.',
          ]) +
          eifBlock(
            '20141331',
            [
              isFin
                ? 'Tämän lain voimaantulosta säädetään erikseen lailla.'
                : 'Om ikraftträdandet av denna lag bestäms särskilt genom lag.',
            ],
            [
              isFin
                ? 'Tämä laki on voimassa L:n 1347/2014 mukaisesti 1.1.2015 alkaen.'
                : 'L 1331/2014 trädde i kraft 1.1.2015 enligt L 1347/2014.',
            ],
          ) +
          eifBlock('20070545', [
            isFin
              ? 'Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'
              : 'Om ikraftträdandet av denna lag föreskrivs genom förordning av statsrådet.',
          ]),
      });

      const on2023 = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '2023-01-01',
        effective_to: '2023-01-01',
      });
      expectTextParity(on2023);
      const data2023 = filawListAmendments.output.parse(on2023.structuredContent);
      expect(data2023.rows).toHaveLength(1);
      expect(data2023.rows?.[0]).toMatchObject({
        act: '1206/2022',
        effective_from: [],
        other_starts: ['2023-01-01'],
        status: 'unknown',
      });
      // Only 545/2007 is undated; 1206/2022 carries a stated start date so it is not counted in undated_rows.
      expect(data2023.undated_rows).toBe(1);

      const all = await runToolContract(filawListAmendments, { statute, language, limit: 150 });
      expectTextParity(all);
      const allData = filawListAmendments.output.parse(all.structuredContent);
      expect(allData.rows?.find((r) => r.act === '1331/2014')?.status).toBe('in_force');
      expect(allData.rows?.find((r) => r.act === '545/2007')?.status).toBe('unknown');
      expect(allData.limit).toBe(100);
      expect(allData.limit_clamp).toBeDefined();
    }
  });

  it('rejects inverted date ranges with invalid_effective_date_range', async () => {
    const run = await runToolContract(filawListAmendments, {
      statute: '1535/1992',
      effective_from: '2024-01-01',
      effective_to: '2023-01-01',
    });
    expect(run).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          data: { reason: 'invalid_effective_date_range' },
        },
      },
    });
  });

  it('excludes repealed-act enactment dates from other_starts and date filtering in filaw_list_amendments (#95, V1-F3)', async () => {
    for (const language of ['fin', 'swe'] as const) {
      http?.restore();
      const isFin = language === 'fin';
      const statute = setupStatute({
        year: 1734,
        num: 4,
        language,
        latest: '19700459',
        amendedBy: refNode(1970, 459, ['1971-01-01']) + refNode(1960, 362, ['1961-01-01']),
        blocks:
          eifBlock('19700459', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 1971 ja sillä kumotaan oikeasta vaarinottamisesta ja noudattamisesta 27 päivänä toukokuuta 1801 annettu kuninkaallinen kirje sekä 5 päivänä joulukuuta 1765 annettu kuninkaallinen kirje.'
              : 'Denna lag träder i kraft den 1 januari 1971 och genom densamma upphävas kungliga brevet av den 27 maj 1801, 68 § av kungliga resolutionen, givna den 16 mars 1739, samt kungliga brevet av den 5 december 1765.',
          ]) +
          eifBlock('19600362', [
            isFin
              ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 1961, ja sillä kumotaan 2 päivänä maaliskuuta 1854 annettu keisarillinen selitys ja 7 päivänä syyskuuta 1901 annettu julistus (36/01).'
              : 'Denna lag träder i kraft den 1 januari 1961, och genom densamma upphäves kungliga brevet av den 15 maj 1778, kejserliga förklaringen av den 2 mars 1854 och kungörelsen av den 7 september 1901 (36/01).',
          ]),
      });

      const all = await runToolContract(filawListAmendments, { statute, language });
      expectTextParity(all);
      const data = filawListAmendments.output.parse(all.structuredContent);
      expect(data.rows?.find((r) => r.act === '459/1970')?.other_starts).toBeUndefined();
      expect(data.rows?.find((r) => r.act === '362/1960')?.other_starts).toBeUndefined();

      const oldFilter = await runToolContract(filawListAmendments, {
        statute,
        language,
        effective_from: '1700-01-01',
        effective_to: '1910-12-31',
      });
      expectTextParity(oldFilter);
      expect(filawListAmendments.output.parse(oldFilter.structuredContent).rows).toEqual([]);
    }
  });

  it('forwards #96 renamed-act identity notice in both structuredContent.notices and content[] for FIN and SWE', async () => {
    for (const [language, oldTitle, currentTitle, noteText] of [
      [
        'fin',
        'Tietoyhteiskuntakaari',
        'Laki sähköisen viestinnän palveluista',
        'Nimike muutettu L:lla 1003/2018.',
      ],
      [
        'swe',
        'Informationssamhällsbalk',
        'Lag om tjänster inom elektronisk kommunikation',
        'Rubrik ändrats genom L 1003/2018.',
      ],
    ] as const) {
      http?.restore();
      const work = '/akn/fi/act/statute-consolidated/2014/917';
      const oldUri = `${work}/${language}@20171115`;
      const latestUri = `${work}/${language}@20260527`;
      const oldXml = expression(
        oldUri,
        `<preface><p><docTitle>${oldTitle}</docTitle></p></preface><body><section eId="sec_1"><num>1 §</num><content><p>Text.</p></content></section></body>`,
        {
          meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <finlex:inForce><finlex:dateEntryIntoForce date="2015-01-01"/></finlex:inForce>
            <finlex:noteEditorial>${noteText}</finlex:noteEditorial>
          </proprietary>`,
        },
      );
      const latestXml = expression(
        latestUri,
        `<preface><p><docTitle>${currentTitle}</docTitle></p></preface><body><section eId="sec_1"><num>1 §</num><content><p>Text.</p></content></section><hcontainer name="amendments">${eifBlock('20181003', [language === 'fin' ? 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2019.' : 'Denna lag träder i kraft den 1 januari 2019.'])}</hcontainer></body>`,
        {
          meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <finlex:inForce><finlex:dateEntryIntoForce date="2015-01-01"/></finlex:inForce>
            <finlex:noteEditorial>${noteText}</finlex:noteEditorial>
            <finlex:amendedBy>${refNode(2018, 1003, ['2019-01-01'])}</finlex:amendedBy>
          </proprietary>`,
        },
      );
      http = stubFinlex([
        {
          match: (req) =>
            req.url.includes('/statute-consolidated/list?') &&
            req.url.includes(`titleContains=${encodeURIComponent(oldTitle)}`),
          respond: Response.json([{ akn_uri: `${base}${oldUri}` }]),
        },
        {
          match: (req) =>
            req.url.includes('/statute-consolidated?') &&
            req.url.includes(`titleContains=${encodeURIComponent(oldTitle)}`),
          respond: new Response(`<AknXmlList><Results>${oldXml}</Results></AknXmlList>`),
        },
        { match: `${base}${work}/${language}@latest`, respond: new Response(latestXml) },
        {
          match: /\/statute-consolidated\/list\?/,
          respond: Response.json([{ akn_uri: `${base}${latestUri}` }]),
        },
      ]);

      const expectedNotice = `Matched former title "${oldTitle}". Current title of 917/2014 is "${currentTitle}".`;
      const byFormerTitle = await runToolContract(filawListAmendments, {
        statute: oldTitle,
        language,
      });
      expectTextParity(byFormerTitle);
      const out = filawListAmendments.output.parse(byFormerTitle.structuredContent);
      expect(out.status).toBe('found');
      expect(out.statute).toBe('917/2014');
      expect(out.notices).toEqual([expectedNotice]);
      expect(out.rows?.map((r) => r.act)).toEqual(['1003/2018']);

      // Negative control: lookup by canonical statute number emits no renamed-act notice.
      const byNumber = await runToolContract(filawListAmendments, {
        statute: '917/2014',
        language,
      });
      expectTextParity(byNumber);
      expect(filawListAmendments.output.parse(byNumber.structuredContent).notices).toBeUndefined();
    }
  });
});
