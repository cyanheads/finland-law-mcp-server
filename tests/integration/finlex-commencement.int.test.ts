/**
 * @fileoverview Commencement parsing, scoped dates, settled dates, and scanner linearity tests.
 * @module tests/integration/finlex-commencement
 */

import { describe, expect, it } from 'vitest';
import { statuteHistory, statuteSnapshot } from '@/services/finlex/statute-history.js';
import {
  amendmentRows,
  analyzeCommencementParagraphs,
  hasScopedCommencement,
  scopedDates,
  settledDate,
  textDates,
} from '@/services/finlex/statute-metadata.js';
import { desc, parseDocuments } from '@/services/finlex/xml.js';
import { expression } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

function statuteDoc({
  uri = '/akn/fi/act/statute-consolidated/2004/1224/fin@20260001',
  amendedBy = '',
  sections = '',
  blocks = '',
}: {
  uri?: string;
  amendedBy?: string;
  sections?: string;
  blocks?: string;
}) {
  const xml = expression(
    uri,
    `<body>${sections}<hcontainer name="amendments">${blocks}</hcontainer></body>`,
    {
      meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <finlex:inForce><finlex:dateEntryIntoForce date="2005-01-01"/></finlex:inForce>
        <finlex:amendedBy>${amendedBy}</finlex:amendedBy>
      </proprietary>`,
    },
  );
  const doc = parseDocuments(xml)[0];
  if (!doc) throw new Error('Expected parsed statute document.');
  return doc;
}

function refNode(
  year: number,
  num: number,
  starts: readonly string[] = [],
  ends: readonly string[] = [],
) {
  const inForce =
    starts.length || ends.length
      ? `<finlex:inForce>${starts.map((d) => `<finlex:dateEntryIntoForce date="${d}"/>`).join('')}${ends.map((d) => `<finlex:dateInForceEnd date="${d}"/>`).join('')}</finlex:inForce>`
      : '';
  return `<finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/${year}/${num}">${num}/${year}</finlex:ref>${inForce}</finlex:statuteReference>`;
}

function eifBlock(label: string, paragraphs: readonly string[]) {
  return `<hcontainer eId="entryIntoForce_${label}" name="entryIntoForce"><heading>${label}:</heading><content>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</content></hcontainer>`;
}

describe('characterization: baseline amendmentRows behavior', () => {
  it('parses an unscoped single-date amendment with recorded starts and ends', () => {
    const doc = statuteDoc({
      amendedBy: refNode(2020, 10, ['2020-05-01'], ['2020-12-31']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks: eifBlock('20200010', [
        'Tämä laki tulee voimaan 1 päivänä toukokuuta 2020 ja on voimassa 31 päivään joulukuuta 2020.',
      ]),
    });
    const row = amendmentRows(doc).get('20200010');
    expect(row).toMatchObject({
      act: '10/2020',
      starts: ['2020-05-01'],
      ends: ['2020-12-31'],
      scoped: false,
      scoped_dates: undefined,
    });
  });

  it('resolves a simple chapter-qualified exception in a flat chaptered statute', () => {
    const doc = statuteDoc({
      amendedBy: refNode(2020, 11, ['2020-01-01']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section><section eId="chp_1__sec_2"><num>2 §</num></section></chapter>',
      blocks: eifBlock('20200011', [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Lain 1 luvun 2 § tulee voimaan 1 päivänä kesäkuuta 2020.',
      ]),
    });
    const row = amendmentRows(doc).get('20200011');
    expect(row?.scoped).toBe(true);
    expect(row?.scoped_dates).toEqual([{ path: 'chp_1__sec_2', date: '2020-06-01' }]);
  });

  it('marks Finnish decree-deferred commencement as scoped with no scoped_dates', () => {
    const doc = statuteDoc({
      amendedBy: refNode(2024, 1121, ['2025-10-31']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks: eifBlock('20241121', [
        'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ]),
    });
    const row = amendmentRows(doc).get('20241121');
    expect(row?.scoped).toBe(true);
    expect(row?.scoped_dates).toBeUndefined();
  });
});

describe('#62: scopedDates resolution for part-prefixed, chapterless, multi-provision, multi-date, and decree clauses', () => {
  const tuloverolakiSections = `
    <part eId="part_3">
      <chapter eId="part_3__chp_2">
        <section eId="part_3__chp_2__sec_53c"><num>53 c §</num></section>
      </chapter>
      <chapter eId="part_3__chp_3">
        <section eId="part_3__chp_3__sec_58"><num>58 §</num></section>
      </chapter>
      <chapter eId="part_3__chp_4">
        <section eId="part_3__chp_4__sec_64av20240702"><num>64 a §</num></section>
        <section eId="part_3__chp_4__sec_64a"><num>64 a §</num></section>
      </chapter>
    </part>
    <part eId="part_4">
      <section eId="part_4__sec_110"><num>110 §</num></section>
    </part>
    <part eId="part_6">
      <chapter eId="part_6__chp_3">
        <section eId="part_6__chp_3__sec_131"><num>131 §</num></section>
      </chapter>
    </part>`;

  it('resolves 1535/1992 702/2024 (FIN) with NBSP, part-prefixed paths, duplicate version-group section nodes, and scoped temporary end', () => {
    const doc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/fin@20240702',
      amendedBy: refNode(2024, 702, ['2025-01-01']),
      sections: tuloverolakiSections,
      blocks: eifBlock('20240702', [
        'Tämä laki tulee voimaan\u00a01\u00a0päivänä\u00a0tammikuuta\u00a02025. Lain 53\u00a0c § tulee voimaan 1 päivänä tammikuuta 2026. Lain 64 a § tulee voimaan 1 päivänä tammikuuta 2026 ja on voimassa 31 päivään joulukuuta 2029.',
        'Lakia sovelletaan ensimmäisen kerran vuodelta 2025 toimitettavassa verotuksessa.',
      ]),
    });
    const row = amendmentRows(doc).get('20240702');
    expect(row?.scoped).toBe(true);
    expect(row?.scoped_dates).toEqual([
      { path: 'part_3__chp_2__sec_53c', date: '2026-01-01' },
      { path: 'part_3__chp_4__sec_64a', date: '2026-01-01', end: '2029-12-31' },
    ]);
    expect(row?.settled_from).toBeUndefined();
  });

  it('resolves 1535/1992 702/2024 (SWE) identically to FIN', () => {
    const doc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/swe@20240702',
      amendedBy: refNode(2024, 702, ['2025-01-01']),
      sections: tuloverolakiSections,
      blocks: eifBlock('20240702', [
        'Denna lag träder i kraft den 1\u00a0januari\u00a02025. Lagens 53 c § träder i kraft den 1 januari 2026. Lagens 64 a § träder i kraft den 1 januari 2026 och gäller till och med den 31 december 2029.',
      ]),
    });
    const row = amendmentRows(doc).get('20240702');
    expect(row?.scoped).toBe(true);
    expect(row?.scoped_dates).toEqual([
      { path: 'part_3__chp_2__sec_53c', date: '2026-01-01' },
      { path: 'part_3__chp_4__sec_64a', date: '2026-01-01', end: '2029-12-31' },
    ]);
    expect(row?.settled_from).toBeUndefined();
  });

  const sairausvakuutusSections = `
    <part eId="part_2">
      <chapter eId="part_2__chp_2">
        <section eId="part_2__chp_2__sec_3"><num>3 §</num></section>
      </chapter>
      <chapter eId="part_2__chp_4">
        <section eId="part_2__chp_4__sec_8"><num>8 §</num></section>
      </chapter>
    </part>
    <part eId="part_3">
      <chapter eId="part_3__chp_9">
        <section eId="part_3__chp_9__sec_7"><num>7 §</num></section>
        <section eId="part_3__chp_9__sec_10"><num>10 §</num></section>
        <section eId="part_3__chp_9__sec_11"><num>11 §</num></section>
      </chapter>
    </part>
    <part eId="part_7">
      <chapter eId="part_7__chp_19">
        <section eId="part_7__chp_19__sec_1"><num>1 §</num></section>
        <section eId="part_7__chp_19__sec_10"><num>10 §</num></section>
      </chapter>
      <chapter eId="part_7__chp_20">
        <section eId="part_7__chp_20__sec_5"><num>5 §</num></section>
      </chapter>
    </part>`;

  it('resolves 1224/2004 943/2016 (FIN and SWE) with Sen/Lagens openers and part prefix', () => {
    const fin = statuteDoc({
      amendedBy: refNode(2016, 943, ['2018-01-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20160943', [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2018. Sen 19 luvun 10 § tulee kuitenkin voimaan jo 1 päivänä tammikuuta 2017.',
      ]),
    });
    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy: refNode(2016, 943, ['2018-01-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20160943', [
        'Denna lag träder i kraft den 1 januari 2018. Lagens 19 kap. 10 § träder dock i kraft redan den 1 januari 2017.',
      ]),
    });
    for (const doc of [fin, swe]) {
      const row = amendmentRows(doc).get('20160943');
      expect(row?.scoped).toBe(true);
      expect(row?.scoped_dates).toEqual([{ path: 'part_7__chp_19__sec_10', date: '2017-01-01' }]);
      expect(row?.settled_from).toBe('2018-01-01');
    }
  });

  it('resolves 1224/2004 1319/2018 (FIN and SWE) multi-provision list, subsection narrowing, historical chapter sections, and standalone end sentence', () => {
    const fin = statuteDoc({
      amendedBy: refNode(2018, 1319, ['2019-01-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20181319', [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2019. Lain 9 luvun 7 §, 10 §:n 5 momentti, 11 §, 12 §:n 1 momentti ja 14 § tulevat kuitenkin voimaan 1 päivänä huhtikuuta 2019. Lain 2\u00a0luvun 3 § on voimassa 31 päivään joulukuuta 2022.',
      ]),
    });
    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy: refNode(2018, 1319, ['2019-01-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20181319', [
        'Denna lag träder i kraft den 1 januari 2019. Bestämmelserna i 9 kap. 7 §, 10 § 5 mom., 11 §, 12 § 1 mom. och 14 § träder dock i kraft den 1 april 2019. Bestämmelserna i 2 kap. 3 § gäller till och med den 31 december 2022.',
      ]),
    });
    for (const doc of [fin, swe]) {
      const row = amendmentRows(doc).get('20181319');
      expect(row?.scoped).toBe(true);
      expect(row?.scoped_dates).toEqual([
        { path: 'part_3__chp_9__sec_7', date: '2019-04-01' },
        { path: 'part_3__chp_9__sec_10__subsec_5', date: '2019-04-01' },
        { path: 'part_3__chp_9__sec_11', date: '2019-04-01' },
        { path: 'part_3__chp_9__sec_12__subsec_1', date: '2019-04-01' },
        { path: 'part_3__chp_9__sec_14', date: '2019-04-01' },
        { path: 'part_2__chp_2__sec_3', date: '2019-01-01', end: '2022-12-31' },
      ]);
      expect(row?.settled_from).toBeUndefined();
    }
  });

  it('resolves 1224/2004 1145/2017 (FIN and SWE) multi-date sentence and ignores trailing (8.11.2024/602) act citation', () => {
    const fin = statuteDoc({
      amendedBy: refNode(2017, 1145, ['2018-07-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20171145', [
        'Tämä laki tulee voimaan 1 päivänä heinäkuuta 2018. Sen 19 luvun 1 §:n 5 momentti ja 20 luvun 5 § tulevat kuitenkin voimaan jo 1 päivänä tammikuuta 2018 ja 4 luvun 8 §:n 2 momentti vasta 1 päivänä tammikuuta 2027. (8.11.2024/602)',
      ]),
    });
    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy: refNode(2017, 1145, ['2018-07-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20171145', [
        'Denna lag träder i kraft den 1 juli 2018. Bestämmelserna i 19 kap. 1 § 5 mom. och 20 kap. 5 § träder dock i kraft redan den 1 januari 2018, och bestämmelserna i 4 kap. 8 § 2 mom. träder i kraft först den 1 januari 2027. (8.11.2024/602)',
      ]),
    });
    for (const doc of [fin, swe]) {
      const row = amendmentRows(doc).get('20171145');
      expect(row?.scoped).toBe(true);
      expect(row?.scoped_dates).toEqual([
        { path: 'part_7__chp_19__sec_1__subsec_5', date: '2018-01-01' },
        { path: 'part_7__chp_20__sec_5', date: '2018-01-01' },
        { path: 'part_2__chp_4__sec_8__subsec_2', date: '2027-01-01' },
      ]);
      expect(row?.settled_from).toBe('2027-01-01');
    }
  });

  it('resolves inverted Swedish Dock träder <provision> i kraft (1224/2004 1203/2013)', () => {
    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy: refNode(2013, 1203, ['2014-01-01']),
      sections: sairausvakuutusSections,
      blocks: eifBlock('20131203', [
        'Denna lag träder i kraft den 1 januari 2014. Dock träder 2 kap. 3 § 1 mom. i kraft den 1 maj 2015.',
      ]),
    });
    const row = amendmentRows(swe).get('20131203');
    expect(row?.scoped).toBe(true);
    expect(row?.scoped_dates).toEqual([
      { path: 'part_2__chp_2__sec_3__subsec_1', date: '2015-05-01' },
    ]);
    expect(row?.settled_from).toBe('2015-05-01');
  });

  it('resolves section exceptions in decrees (Tämä asetus / Denna förordning) while leaving annex exceptions (1308/2015) unmapped', () => {
    const unchapteredSections =
      '<section eId="sec_1"><num>1 §</num></section><section eId="sec_5"><num>5 §</num></section>';
    const finDecree = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2006/1022/fin@20260001',
      amendedBy: refNode(2020, 50, ['2020-01-01']) + refNode(2015, 1308, ['2015-12-22']),
      sections: unchapteredSections,
      blocks:
        eifBlock('20200050', [
          'Tämä asetus tulee voimaan 1 päivänä tammikuuta 2020. Asetuksen 5 § tulee kuitenkin voimaan 1 päivänä heinäkuuta 2020.',
        ]) +
        eifBlock('20151308', [
          'Tämä asetus tulee voimaan 22 päivänä joulukuuta 2015.',
          'Liitteen 1 kohdan C2 aineiden 34–45 ympäristönlaatunormit tulevat kuitenkin voimaan 22 päivänä joulukuuta 2018.',
        ]),
    });
    const sweDecree = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2006/1022/swe@20260001',
      amendedBy: refNode(2020, 50, ['2020-01-01']) + refNode(2015, 1308, ['2015-12-22']),
      sections: unchapteredSections,
      blocks:
        eifBlock('20200050', [
          'Denna förordning träder i kraft den 1 januari 2020. Förordningens 5 § träder dock i kraft den 1 juli 2020.',
        ]) +
        eifBlock('20151308', [
          'Denna förordning träder i kraft den 22 december 2015.',
          'Miljökvalitetsnormerna för ämnena 34–45 i punkt C2 i bilaga 1 träder dock i kraft den 22 december 2018.',
        ]),
    });
    for (const doc of [finDecree, sweDecree]) {
      const rows = amendmentRows(doc);
      expect(rows.get('20200050')?.scoped_dates).toEqual([{ path: 'sec_5', date: '2020-07-01' }]);
      expect(rows.get('20151308')?.scoped).toBe(true);
      expect(rows.get('20151308')?.scoped_dates).toBeUndefined();
      expect(rows.get('20151308')?.settled_from).toBe('2018-12-22');
    }
  });

  it('fails closed on ambiguous or missing chapterless sections and restarted chapter+section paths', () => {
    const ambiguousDoc = statuteDoc({
      amendedBy:
        refNode(2021, 1, ['2021-01-01']) +
        refNode(2021, 2, ['2021-01-01']) +
        refNode(2021, 3, ['2021-01-01']),
      sections: `
        <part eId="part_1"><chapter eId="part_1__chp_1"><section eId="part_1__chp_1__sec_5"><num>5 §</num></section></chapter></part>
        <part eId="part_2"><chapter eId="part_2__chp_1"><section eId="part_2__chp_1__sec_5"><num>5 §</num></section></chapter></part>`,
      blocks:
        eifBlock('20210001', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2021. Lain 5 § tulee voimaan 1 päivänä kesäkuuta 2021.',
        ]) +
        eifBlock('20210002', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2021. Lain 99 § tulee voimaan 1 päivänä kesäkuuta 2021.',
        ]) +
        eifBlock('20210003', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2021. Lain 1 luvun 5 § tulee voimaan 1 päivänä kesäkuuta 2021.',
        ]),
    });
    const rows = amendmentRows(ambiguousDoc);
    expect(rows.get('20210001')?.scoped_dates).toBeUndefined();
    expect(rows.get('20210002')?.scoped_dates).toBeUndefined();
    expect(rows.get('20210003')?.scoped_dates).toBeUndefined();
  });
});

describe('#70: settled_from, subordinate clause exclusions, and Swedish decree deferrals', () => {
  it('excludes Swedish and Finnish subordinate transition clauses from hasScopedCommencement while keeping real relative-clause starts', () => {
    const sweDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2006/1022/swe@20260001',
      amendedBy:
        refNode(2009, 342, ['2009-06-01']) +
        refNode(2025, 1349, ['2026-01-01']) +
        refNode(2007, 1364, ['2008-01-01']) +
        refNode(2014, 527, ['2014-09-01']),
      sections: '<section eId="sec_1"><num>1 §</num></section>',
      blocks:
        eifBlock('20090342', [
          'Denna förordning träder i kraft den 1 juni 2009. Åtgärder som verkställigheten av förordningen förutsätter får vidtas innan förordningen träder i kraft.',
        ]) +
        eifBlock('20251349', [
          'Denna lag träder i kraft den 1 januari 2026.',
          'Om en i 20 § 2 mom. avsedd gåva som givits före ikraftträdandet av denna lag ska beaktas när gåvoskatten bestäms, ska beloppet beräknas enligt 19 a §. Lagen tillämpas den dag lagen träder i kraft och när denna lag träder i kraft.',
        ]) +
        eifBlock('20071364', [
          'Denna lag träder i kraft den 1 januari 2008.',
          'Förskottsinnehållningen verkställs på basis av den premie som gäller vid denna lags ikraftträdande tills förskottsinnehållningsgrunderna för 2008 träder i kraft.',
        ]) +
        eifBlock('20140527', [
          'Denna lag träder i kraft den 1 september 2014. Upphävandet av 22 § 4 mom. i den lag som upphävs träder dock i kraft först den 1 januari 2015.',
        ]),
    });
    const sweRows = amendmentRows(sweDoc);
    expect(sweRows.get('20090342')?.scoped).toBe(false);
    expect(sweRows.get('20251349')?.scoped).toBe(false);
    expect(sweRows.get('20071364')?.scoped).toBe(false);
    // Relative clause inside the subject must not hide a real staggered start!
    expect(sweRows.get('20140527')?.scoped).toBe(true);
    expect(sweRows.get('20140527')?.settled_from).toBe('2015-01-01');

    const finDoc = statuteDoc({
      amendedBy: refNode(2015, 1554, ['2016-01-01']) + refNode(2007, 1364, ['2008-01-01']),
      sections: '<section eId="sec_1"><num>1 §</num></section>',
      blocks:
        eifBlock('20151554', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2016.',
          'Työttömyysturva-asiamiehen ja tämän sijaisen tilalle tulee tämän lain voimaan tullessa Uudenmaan elinkeino-, liikenne- ja ympäristökeskus.',
        ]) +
        eifBlock('20071364', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2008.',
          'Ennakonpidätys toimitetaan kuitenkin tämän lain voimaan tullessa voimassa olevan maksun perusteella, kunnes vuoden 2008 ennakonpidätysperusteet tulevat voimaan.',
        ]),
    });
    const finRows = amendmentRows(finDoc);
    expect(finRows.get('20151554')?.scoped).toBe(false);
    expect(finRows.get('20071364')?.scoped).toBe(false);
  });

  it('broadens decreeCommencement for Swedish separate-act/decree deferrals without false-triggering on vid/före ikraftträdandet', () => {
    const doc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2014/527/swe@20260001',
      amendedBy:
        refNode(2018, 1018, ['2019-01-01']) +
        refNode(2007, 545, []) +
        refNode(1969, 742, []) +
        refNode(2017, 1063, ['2018-01-01']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_217"><num>217 §</num></section></chapter>',
      blocks:
        eifBlock('20181018', [
          'Bestämmelser om ikraftträdandet av denna lag utfärdas genom en särskild lag.',
        ]) +
        eifBlock('20070545', [
          'Om ikraftträdandet av denna lag föreskrivs genom förordning av statsrådet.',
        ]) +
        eifBlock('19690742', ['Om denna lags ikraftträdande stadgas särskilt.']) +
        eifBlock('20171063', [
          'Denna lag träder i kraft den 1 januari 2018. Lagens 217 § 2 mom. träder dock i kraft först den 1 januari 2021.',
          'På typgodkännanden som avses i 217 § 2 mom., sådant det lyder vid ikraftträdandet av denna lag, tillämpas till och med den 31 december 2020 det som i 26 § 2–4 mom., sådana de lyder vid ikraftträdandet av denna lag, föreskrivs om inrättningar.',
        ]),
    });
    const rows = amendmentRows(doc);
    for (const label of ['20181018', '20070545', '19690742']) {
      expect(rows.get(label)?.scoped, label).toBe(true);
      expect(rows.get(label)?.settled_from, label).toBeUndefined();
    }
    expect(rows.get('20171063')?.scoped).toBe(true);
    expect(rows.get('20171063')?.settled_from).toBe('2021-01-01');
  });

  it('records no settled_from for decree-deferred, undated, or temporary-validity acts in FIN and SWE', () => {
    const finDoc = statuteDoc({
      amendedBy:
        refNode(2024, 1121, ['2025-10-31']) +
        refNode(2010, 1401, ['2011-01-01']) +
        refNode(2018, 1018, ['2019-01-01']) +
        refNode(2018, 1075, ['2020-01-01']) +
        refNode(2012, 622, ['2013-01-01']) +
        refNode(2011, 102, ['2011-03-01'], ['2016-12-31']) +
        refNode(2013, 1049, ['2014-01-01']) +
        refNode(2009, 1248, []),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks:
        eifBlock('20241121', [
          'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ]) +
        eifBlock('20101401', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2011, kuitenkin siten, että 11 §:n 1 momentin 2 kohta tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ]) +
        eifBlock('20181018', ['Tämän lain voimaantulosta säädetään erikseen lailla.']) +
        eifBlock('20181075', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Sen 13 luvun 6 §:n 3 momentti tulee kuitenkin voimaan 10 päivänä joulukuuta 2018 ja on voimassa 31 päivään joulukuuta 2021.',
        ]) +
        eifBlock('20120622', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2013. Sen 5 luvun 4 § tulee kuitenkin voimaan vasta 1 päivänä helmikuuta 2013. (21.12.2012/953)',
          'Lain 18 luvun 9 ja 10 § ovat voimassa 31 päivään joulukuuta 2014.',
        ]) +
        eifBlock('20110102', [
          'Tämä laki tulee voimaan 1 päivänä maaliskuuta 2011 ja on voimassa 31 päivään joulukuuta 2016. (19.12.2014/1257)',
        ]) +
        eifBlock('20131049', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2014. Sen 5 luvun 6 § tulee kuitenkin voimaan vasta 1 päivänä tammikuuta 2015. Lain 6 luvun 4 §:n 3 momentti on voimassa vuoden 2015 loppuun. (12.12.2014/1050)',
        ]) +
        eifBlock('20091248', [
          'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana. Lain 48 §:n 8 momentti on voimassa 31 päivään joulukuuta 2010.',
        ]),
    });
    const finRows = amendmentRows(finDoc);
    for (const label of [
      '20241121',
      '20101401',
      '20181018',
      '20181075',
      '20120622',
      '20110102',
      '20131049',
      '20091248',
    ]) {
      expect(finRows.get(label)?.settled_from, `FIN ${label}`).toBeUndefined();
    }

    const sweDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy:
        refNode(2024, 1121, ['2025-10-31']) +
        refNode(2010, 1401, ['2011-01-01']) +
        refNode(2018, 1018, ['2019-01-01']) +
        refNode(2018, 1075, ['2020-01-01']) +
        refNode(2012, 622, ['2013-01-01']) +
        refNode(2011, 102, ['2011-03-01'], ['2016-12-31']) +
        refNode(2013, 1049, ['2014-01-01']) +
        refNode(2009, 1248, []),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks:
        eifBlock('20241121', [
          'Denna lag träder i kraft vid en tidpunkt som föreskrivs genom förordning av statsrådet.',
        ]) +
        eifBlock('20101401', [
          'Denna lag träder i kraft den 1 januari 2011, dock så att 11 § 1 mom. 2 punkten träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ]) +
        eifBlock('20181018', [
          'Bestämmelser om ikraftträdandet av denna lag utfärdas genom en särskild lag.',
        ]) +
        eifBlock('20181075', [
          'Denna lag träder i kraft den 1 januari 2020. Lagens 13 kap. 6 § 3 mom. träder dock i kraft den 10 december 2018 och gäller till och med den 31 december 2021.',
        ]) +
        eifBlock('20120622', [
          'Denna lag träder i kraft den 1 januari 2013. Lagens 5 kap. 4 § träder dock i kraft först den 1 februari 2013. (21.12.2012/953)',
          'Bestämmelserna i 18 kap. 9 och 10 § gäller till och med den 31 december 2014.',
        ]) +
        eifBlock('20110102', [
          'Denna lag träder i kraft den 1 mars 2011 och gäller till och med den 31 december 2016. (19.12.2014/1257)',
        ]) +
        eifBlock('20131049', [
          'Denna lag träder i kraft den 1 januari 2014. Lagens 5 kap. 6 § träder dock i kraft först den 1 januari 2015. Lagens 6 kap. 4 § 3 mom. gäller till utgången av 2015. (12.12.2014/1050)',
        ]) +
        eifBlock('20091248', [
          'Denna lag träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet. Lagens 48 § 8 mom. är i kraft till och med den 31 december 2010.',
        ]),
    });
    const sweRows = amendmentRows(sweDoc);
    for (const label of [
      '20241121',
      '20101401',
      '20181018',
      '20181075',
      '20120622',
      '20110102',
      '20131049',
      '20091248',
    ]) {
      expect(sweRows.get(label)?.settled_from, `SWE ${label}`).toBeUndefined();
    }
  });

  it('computes settled_from for 378/1940 1320/2016 (FIN and SWE) with NBSP date', () => {
    const fin = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1940/378/fin@20251349',
      amendedBy: refNode(2016, 1320, ['2017-01-01']),
      sections:
        '<chapter eId="chp_5"><section eId="chp_5__sec_52"><num>52 §</num></section></chapter>',
      blocks: eifBlock('20161320', [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2017. Lain 52 §:n 3 momentti tulee kuitenkin voimaan 1 päivänä marraskuuta 2017.',
      ]),
    });
    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1940/378/swe@20251349',
      amendedBy: refNode(2016, 1320, ['2017-01-01']),
      sections:
        '<chapter eId="chp_5"><section eId="chp_5__sec_52"><num>52 §</num></section></chapter>',
      blocks: eifBlock('20161320', [
        'Denna lag träder i kraft den 1 januari 2017. Lagens 52 § 3 mom. träder dock i kraft den 1\u00a0november 2017.',
      ]),
    });
    for (const doc of [fin, swe]) {
      const row = amendmentRows(doc).get('20161320');
      expect(row?.scoped).toBe(true);
      expect(row?.scoped_dates).toEqual([{ path: 'chp_5__sec_52__subsec_3', date: '2017-11-01' }]);
      expect(row?.settled_from).toBe('2017-11-01');
    }
  });

  it('handles Unicode word boundaries (är i kraft, då lagen), end-before-start fail-closed, shorthand lists, trailing application clauses, and direct helpers', () => {
    // textDates ignores act citations and invalid calendar dates, normalizes NBSP, preserves order
    expect(
      textDates(
        'Sen 19 luvun 1 § tulee voimaan\u00a01\u00a0päivänä\u00a0tammikuuta\u00a02018 ja 4 luvun 8 § 1.1.2027, ei 30.2.2025 tai 29.12.2011/1520. (8.11.2024/602)',
      ),
    ).toEqual(['2018-01-01', '2027-01-01']);

    const doc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/swe@20260001',
      amendedBy:
        refNode(1995, 1565, ['1996-01-01']) +
        refNode(2012, 990, ['2013-01-01']) +
        refNode(2019, 732, ['2020-01-01']) +
        refNode(2008, 242, ['2008-05-01']) +
        refNode(2005, 1113, ['2006-01-01']) +
        refNode(2020, 90, ['2020-01-01'], ['2021-12-31']) +
        refNode(2020, 91, ['2020-01-01']) +
        refNode(2020, 92, ['2025-06-01']),
      sections: `
        <part eId="part_4">
          <section eId="part_4__sec_110"><num>110 §</num></section>
        </part>
        <part eId="part_6">
          <chapter eId="part_6__chp_1">
            <section eId="part_6__chp_1__sec_81"><num>81 §</num></section>
            <section eId="part_6__chp_1__sec_124a"><num>124 a §</num></section>
          </chapter>
          <chapter eId="part_6__chp_8">
            <section eId="part_6__chp_8__sec_10"><num>10 §</num></section>
            <section eId="part_6__chp_8__sec_45"><num>45 §</num></section>
            <section eId="part_6__chp_8__sec_46"><num>46 §</num></section>
          </chapter>
        </part>`,
      blocks:
        eifBlock('19951565', [
          'Denna lag träder i kraft den 1 januari 1996.',
          'Lagens 122 § 2 mom. tillämpas på ansökningar som är anhängiga då lagen träder i kraft.',
        ]) +
        eifBlock('20120990', [
          'Denna lag träder i kraft den 1 januari 2013.',
          'Lagens 124 a § är i kraft till och med den 31 december 2015.',
        ]) +
        eifBlock('20190732', [
          'Denna lag träder i kraft den 1 januari 2020. Lagens 81 § är dock i kraft till den 31 december 2019.',
        ]) +
        eifBlock('20080242', [
          'Denna lag träder i kraft den 1 maj 2008. Lagens 45 § 1 och 2 mom. samt 46 § och 110 § i denna lag träder i kraft den 1 januari 2009.',
        ]) +
        eifBlock('20051113', [
          'Denna lag träder i kraft den 1 januari 2006. Bestämmelserna i 8 kap. 10 § träder dock i kraft den 1 april 2006 och tillämpas retroaktivt på arbetsförmåga som inträder den 1 januari 2006 eller därefter.',
        ]) +
        eifBlock('20200090', ['Denna lag träder i kraft den 1 januari 2020.']) +
        eifBlock('20200091', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020, kuitenkin siten, että 81 § tulee voimaan erikseen määrättävänä ajankohtana.',
        ]) +
        eifBlock('20200092', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Sen 110 § tulee kuitenkin voimaan 1 päivänä maaliskuuta 2020.',
        ]),
    });

    const rows = amendmentRows(doc);
    // då lagen träder i kraft is subordinate, not a second start
    expect(rows.get('19951565')?.scoped).toBe(false);
    // Standalone SWE `är i kraft till och med` without decree deferral
    expect(rows.get('20120990')?.scoped).toBe(true);
    expect(rows.get('20120990')?.scoped_dates).toEqual([
      { path: 'part_6__chp_1__sec_124a', date: '2013-01-01', end: '2015-12-31' },
    ]);
    expect(rows.get('20120990')?.settled_from).toBeUndefined();
    // end < generalDate (`2019-12-31` < `2020-01-01`) fails closed
    expect(rows.get('20190732')?.scoped).toBe(true);
    expect(rows.get('20190732')?.scoped_dates).toBeUndefined();
    expect(rows.get('20190732')?.settled_from).toBeUndefined();
    // Shorthand subsections + part-only section + trailing `i denna lag`
    expect(rows.get('20080242')?.scoped_dates).toEqual([
      { path: 'part_6__chp_8__sec_45__subsec_1', date: '2009-01-01' },
      { path: 'part_6__chp_8__sec_45__subsec_2', date: '2009-01-01' },
      { path: 'part_6__chp_8__sec_46', date: '2009-01-01' },
      { path: 'part_4__sec_110', date: '2009-01-01' },
    ]);
    // Trailing application clause ignored in scoped_dates
    expect(rows.get('20051113')?.scoped_dates).toEqual([
      { path: 'part_6__chp_8__sec_10', date: '2006-04-01' },
    ]);
    // row.ends.length > 0 blocks settled_from even without end wording in text
    expect(rows.get('20200090')?.settled_from).toBeUndefined();
    // Undated second commencement predicate blocks settled_from even without decree wording
    expect(rows.get('20200091')?.settled_from).toBeUndefined();
    // row.starts later than text dates is respected as the upper bound of settled_from
    expect(rows.get('20200092')?.settled_from).toBe('2025-06-01');

    // Direct exported helpers match amendmentRows
    const block2012 = desc(doc, 'hcontainer').find(
      (node) => node.getAttribute('eId') === 'entryIntoForce_20120990',
    );
    expect(block2012).toBeDefined();
    if (block2012) {
      expect(hasScopedCommencement(block2012)).toBe(true);
      expect(scopedDates(block2012, doc)).toEqual([
        { path: 'part_6__chp_1__sec_124a', date: '2013-01-01', end: '2015-12-31' },
      ]);
      expect(settledDate(block2012, ['2013-01-01'], [])).toBeUndefined();
    }
  });

  it('resolves elided validity-end clauses in FIN and SWE and keeps multi-start rows fail-closed alongside settled_from', async () => {
    const finDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/fin@20260001',
      amendedBy:
        refNode(2020, 101, ['2020-01-01']) + refNode(2020, 102, ['2020-01-01', '2021-06-01']),
      sections: `
        <part eId="part_2">
          <chapter eId="part_2__chp_2">
            <section eId="part_2__chp_2__sec_3" xmlns:finlex="http://data.finlex.fi/schema/finlex" finlex:originalVersion="@20200102"><num>3 §</num><content><p>Teksti.</p></content></section>
          </chapter>
          <chapter eId="part_2__chp_4">
            <section eId="part_2__chp_4__sec_8"><num>8 §</num><content><p>Teksti.</p></content></section>
          </chapter>
        </part>`,
      blocks:
        eifBlock('20200101', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Lain 2 luvun 3 § on voimassa 31 päivään joulukuuta 2021 ja 4 luvun 8 § 31 päivään joulukuuta 2022.',
        ]) +
        eifBlock('20200102', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Liitteen 1 määräykset tulevat kuitenkin voimaan 1 päivänä maaliskuuta 2021.',
        ]),
    });
    const finRows = amendmentRows(finDoc);
    expect(finRows.get('20200101')?.scoped_dates).toEqual([
      { path: 'part_2__chp_2__sec_3', date: '2020-01-01', end: '2021-12-31' },
      { path: 'part_2__chp_4__sec_8', date: '2020-01-01', end: '2022-12-31' },
    ]);
    // Multi-start row.starts produces the max settled_from, while statuteHistory still fails closed on starts.length > 1.
    const multiStartRow = finRows.get('20200102');
    expect(multiStartRow?.starts).toEqual(['2020-01-01', '2021-06-01']);
    expect(multiStartRow?.settled_from).toBe('2021-06-01');
    const snap = statuteSnapshot(finDoc);
    const sec3 = snap.sections[0];
    expect(sec3).toBeDefined();
    if (sec3) {
      const history = statuteHistory(
        snap,
        ['20200102'],
        '2025-01-01',
        new AbortController().signal,
      );
      const resolved = await history.resolve(sec3);
      expect(resolved.issues).toEqual([
        { path: 'part_2__chp_2__sec_3', reason: 'staggered_or_conditional_commencement' },
      ]);
    }

    const sweDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2004/1224/swe@20260001',
      amendedBy: refNode(2020, 103, ['2020-01-01']),
      sections: `
        <part eId="part_2">
          <chapter eId="part_2__chp_2">
            <section eId="part_2__chp_2__sec_3"><num>3 §</num></section>
          </chapter>
          <chapter eId="part_2__chp_4">
            <section eId="part_2__chp_4__sec_8"><num>8 §</num></section>
          </chapter>
        </part>`,
      blocks: eifBlock('20200103', [
        'Denna lag träder i kraft den 1 januari 2020. Lagens 2 kap. 3 § gäller till och med den 31 december 2021 och 4 kap. 8 § till utgången av 2022.',
      ]),
    });
    expect(amendmentRows(sweDoc).get('20200103')?.scoped_dates).toEqual([
      { path: 'part_2__chp_2__sec_3', date: '2020-01-01', end: '2021-12-31' },
      { path: 'part_2__chp_4__sec_8', date: '2020-01-01', end: '2022-12-31' },
    ]);
  });
});

describe('commencement scanner linear-time guarantees', () => {
  it.each([
    [
      'long line ending in a newline',
      (size: number) => `${'§1 x'.repeat(Math.ceil(size / 4)).slice(0, size)}\ny`,
    ],
    [
      'repeated CRLF breaks throughout',
      (size: number) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
    ],
    [
      'repeated unclosed commencement and provision openers',
      (size: number) =>
        'Tämä laki tulee Bestämmelserna i 1 kap. 2 §, '.repeat(Math.ceil(size / 45)).slice(0, size),
    ],
    [
      'repeated subordinate and deferral keywords',
      (size: number) =>
        'innan denna lag träder ikraftträdandet av denna on kuitenkin väliaikaisesti '
          .repeat(Math.ceil(size / 76))
          .slice(0, size),
    ],
    [
      'repeated dates and parenthetical act citations',
      (size: number) =>
        '1 päivänä 1.1.2020/1 (8.11.2024/602) 31 päivään '
          .repeat(Math.ceil(size / 48))
          .slice(0, size),
    ],
    [
      'long multi-provision list in a scoped start sentence',
      (size: number) => {
        const count = Math.max(1, Math.floor((size - 90) / 5));
        return `Tämä laki tulee voimaan 1.1.2020. Lain 1 kap. 1 §${', 2 §'.repeat(count)} tulevat voimaan 1.1.2021.`;
      },
    ],
    [
      'long chained multi-date sentence',
      (size: number) => {
        const count = Math.max(1, Math.floor((size - 90) / 23));
        return `Tämä laki tulee voimaan 1.1.2020. Lain 1 kap. 1 § tulee voimaan 1.1.2021${' ja 1 kap. 2 § 1.2.2021'.repeat(count)}.`;
      },
    ],
  ] as const)(
    'stays linear on %s',
    (_label, make) => {
      expectLinearScan(make, (text) => analyzeCommencementParagraphs([text]));
    },
    0,
  );

  it('keeps textDates linear on repeated date prefixes and act citations', () => {
    expectLinearScan(
      (size) =>
        '1 päivänä 1.1.2020/1 (8.11.2024/602) 1 päivänä tammikuuta 2025 '
          .repeat(Math.ceil(size / 63))
          .slice(0, size),
      (text) => textDates(text),
    );
  }, 0);
});
