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

  it('resolves whole-act Finnish decree deferral when recorded starts has one date and stays scoped when unstarted (#89)', () => {
    const startedDoc = statuteDoc({
      amendedBy: refNode(2024, 1121, ['2025-10-31']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks: eifBlock('20241121', [
        'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ]),
    });
    const startedRow = amendmentRows(startedDoc).get('20241121');
    expect(startedRow?.scoped).toBe(false);
    expect(startedRow?.scoped_dates).toBeUndefined();
    const startedBlock = desc(startedDoc, 'hcontainer').find(
      (node) => node.getAttribute('eId') === 'entryIntoForce_20241121',
    );
    expect(startedBlock && hasScopedCommencement(startedBlock)).toBe(true);

    const unstartedDoc = statuteDoc({
      amendedBy: refNode(2024, 1121, []),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks: eifBlock('20241121', [
        'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ]),
    });
    const unstartedRow = amendmentRows(unstartedDoc).get('20241121');
    expect(unstartedRow?.scoped).toBe(true);
    expect(unstartedRow?.scoped_dates).toBeUndefined();
    expect(unstartedRow?.settled_from).toBeUndefined();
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
    // 20181018 has a single recorded start date so whole-act deferral resolves (#89); unstarted deferrals stay scoped.
    expect(rows.get('20181018')?.scoped).toBe(false);
    expect(rows.get('20181018')?.settled_from).toBeUndefined();
    const block2018 = desc(doc, 'hcontainer').find(
      (node) => node.getAttribute('eId') === 'entryIntoForce_20181018',
    );
    expect(block2018 && hasScopedCommencement(block2018)).toBe(true);
    for (const label of ['20070545', '19690742']) {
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
    // end < generalDate (`2019-12-31` < `2020-01-01`) scopes only 81 § as unresolved (#83)
    expect(rows.get('20190732')?.scoped).toBe(true);
    expect(rows.get('20190732')?.scoped_dates).toBeUndefined();
    expect(rows.get('20190732')?.unresolved_scopes).toEqual([
      { kind: 'section', section: '81', path: 'part_6__chp_1__sec_81' },
    ]);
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

describe('#83, #89, #90, #95: unresolved scopes, whole-act deferrals, Swedish abbreviations, and extracted start dates', () => {
  const eifBlockWithNote = (
    label: string,
    paragraphs: readonly string[],
    notes: readonly string[] = [],
  ) =>
    `<hcontainer eId="entryIntoForce_${label}" name="entryIntoForce"><heading>${label}:</heading><content>${paragraphs.map((p) => `<p>${p}</p>`).join('')}${notes.map((n, i) => `<block eId="note_${label}_${i}" name="noteAuthorial">${n}</block>`).join('')}</content></hcontainer>`;

  it('#83: scopes absent temporary sections, bare section + subsectioned lists (1123/2022), and temporary-addition openers (1085/2008) in FIN and SWE, while keeping absent sections unresolved on older snapshots', async () => {
    const sections = `
      <part eId="part_2"><chapter eId="part_2__chp_1">
        <section eId="part_2__chp_1__sec_4v20191557"><num>4 §</num><content><p>4 § text.</p></content></section>
        <section eId="part_2__chp_1__sec_9av20221123"><num>9 a §</num><content><p>9 a § text.</p></content></section>
      </chapter></part>
      <part eId="part_3"><chapter eId="part_3__chp_4">
        <section eId="part_3__chp_4__sec_35v20190732"><num>35 §</num><content><p>35 § text.</p></content></section>
        <section eId="part_3__chp_4__sec_46v20081085"><num>46 §</num><content><p>46 § text.</p></content></section>
        <section eId="part_3__chp_4__sec_81v20190732"><num>81 §</num><content><p><i>81 § on kumottu L:lla 7.6.2019/732.</i></p></content></section>
        <section eId="part_3__chp_4__sec_82v20221123"><num>82 §</num><content><p>82 § text.</p></content></section>
      </chapter><chapter eId="part_3__chp_5">
        <section eId="part_3__chp_5__sec_93v20221123"><num>93 §</num><content><p>93 § text.</p></content></section>
        <section eId="part_3__chp_5__sec_98av20151546"><num>98 a §</num><content><p>98 a § text.</p></content></section>
      </chapter></part>`;

    const fin = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/fin@20261422',
      amendedBy:
        refNode(2019, 1557, ['2020-01-01']) +
        refNode(2015, 1546, ['2016-01-01']) +
        refNode(2019, 732, ['2020-01-01']) +
        refNode(2022, 1123, ['2023-01-01']) +
        refNode(2008, 1085, ['2009-01-01']) +
        refNode(2020, 99, ['2020-01-01']),
      sections,
      blocks:
        eifBlock('20191557', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Lain 58 b § on voimassa 31 päivään joulukuuta 2022.',
        ]) +
        eifBlock('20151546', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2016. Lain 58 b § on voimassa 31 päivään joulukuuta 2018.',
        ]) +
        eifBlock('20190732', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Lain 81 § on kuitenkin voimassa 31 päivään joulukuuta 2019.',
        ]) +
        eifBlock('20221123', [
          'Tämä laki tulee voimaan\u00a01\u00a0päivänä\u00a0tammikuuta\u00a02023. Lain 9\u00a0a sekä 93 §:n 1 ja 2 momentti ovat voimassa 31 päivään joulukuuta 2023.',
        ]) +
        eifBlock('20081085', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2009.',
          'Lakiin väliaikaisesti lisätty 43 a § on voimassa 31 päivään joulukuuta 2009. Lakiin väliaikaisesti lisätyt 43 b §:n 1 momentti ja 43 c § ovat voimassa 31 päivään joulukuuta 2011 sekä 43 b §:n 2 ja 3 momentti 31 päivään joulukuuta 2013.',
        ]) +
        eifBlock('20200099', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2020. Eräät säännökset ovat voimassa 31 päivään joulukuuta 2021.',
        ]),
    });

    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/swe@20261422',
      amendedBy:
        refNode(2019, 1557, ['2020-01-01']) +
        refNode(2015, 1546, ['2016-01-01']) +
        refNode(2019, 732, ['2020-01-01']) +
        refNode(2022, 1123, ['2023-01-01']) +
        refNode(2008, 1085, ['2009-01-01']) +
        refNode(2020, 99, ['2020-01-01']),
      sections,
      blocks:
        eifBlock('20191557', [
          'Denna lag träder i kraft den 1 januari 2020. Lagens 58 b § gäller till och med den 31 december 2022.',
        ]) +
        eifBlock('20151546', [
          'Denna lag träder i kraft den 1 januari 2016. Lagens 58 b § gäller till och med den 31 december 2018.',
        ]) +
        eifBlock('20190732', [
          'Denna lag träder i kraft den 1 januari 2020. Lagens 81 § är dock i kraft till den 31 december 2019.',
        ]) +
        eifBlock('20221123', [
          'Denna lag träder i kraft den 1 januari 2023. Lagens 9 a § samt 93 § 1 och 2 mom. gäller till och med den 31 december 2023.',
        ]) +
        eifBlock('20081085', [
          'Denna lag träder i kraft den 1 januari 2009.',
          'Den till lagen temporärt fogade 43 a § gäller till och med den 31 december 2009. De till lagen temporärt fogade 43 b § 1 mom. och 43 c § gäller till och med den 31 december 2011 samt 43 b § 2 och 3 mom. till och med den 31 december 2013.',
        ]) +
        eifBlock('20200099', [
          'Denna lag träder i kraft den 1 januari 2020. Vissa bestämmelser gäller till och med den 31 december 2021.',
        ]),
    });

    for (const doc of [fin, swe]) {
      const rows = amendmentRows(doc);
      expect(rows.get('20191557')?.unresolved_scopes).toEqual([
        { kind: 'section', section: '58b' },
      ]);
      expect(rows.get('20151546')?.unresolved_scopes).toEqual([
        { kind: 'section', section: '58b' },
      ]);
      expect(rows.get('20190732')?.unresolved_scopes).toEqual([
        { kind: 'section', section: '81', path: 'part_3__chp_4__sec_81' },
      ]);
      expect(rows.get('20221123')?.scoped_dates).toEqual([
        { path: 'part_2__chp_1__sec_9a', date: '2023-01-01', end: '2023-12-31' },
        { path: 'part_3__chp_5__sec_93__subsec_1', date: '2023-01-01', end: '2023-12-31' },
        { path: 'part_3__chp_5__sec_93__subsec_2', date: '2023-01-01', end: '2023-12-31' },
      ]);
      expect(rows.get('20081085')?.unresolved_scopes).toEqual([
        { kind: 'section', section: '43a' },
        { kind: 'section', section: '43b', subsection: 1 },
        { kind: 'section', section: '43c' },
        { kind: 'section', section: '43b', subsection: 2 },
        { kind: 'section', section: '43b', subsection: 3 },
      ]);
      // Unparsed validity-end sentence with no closed provision list fails closed for the whole act.
      expect(rows.get('20200099')?.scoped).toBe(true);
      expect(rows.get('20200099')?.scoped_dates).toBeUndefined();
      expect(rows.get('20200099')?.unresolved_scopes).toBeUndefined();
    }

    // Absent temporary section 58 b § encountered in an older predecessor snapshot still matches unresolved_scopes.
    const olderDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/1992/1535/fin@20200101',
      sections:
        '<part eId="part_3"><chapter eId="part_3__chp_3"><section eId="part_3__chp_3__sec_58bv20191557"><num>58 b §</num><content><p>Temporary 58 b § wording.</p></content></section></chapter></part>',
    });
    const latestSnap = statuteSnapshot(fin);
    const olderSnap = statuteSnapshot(olderDoc);
    const hist = statuteHistory(
      latestSnap,
      ['20200101', '20261422'],
      '2024-01-01',
      new AbortController().signal,
    );
    const old58b = olderSnap.sections[0];
    expect(old58b).toBeDefined();
    if (old58b) {
      const res = await hist.resolve(old58b, olderSnap);
      expect(res.issues).toEqual([
        { path: 'part_3__chp_3__sec_58b', reason: 'staggered_or_conditional_commencement' },
      ]);
    }
  });

  it('#89: resolves whole-act decree/law deferrals with single recorded start across FIN/SWE editorial note forms and fails closed on mismatches/negatives', () => {
    const finDoc = statuteDoc({
      amendedBy:
        refNode(2014, 1331, ['2015-01-01']) +
        refNode(2026, 577, ['2026-07-14']) +
        refNode(2007, 283, ['2007-06-17']) +
        refNode(1994, 1486, ['1995-01-01']) +
        refNode(1994, 1223, ['1995-01-01']) +
        refNode(2009, 6, ['2009-04-01']) +
        refNode(2007, 162, ['2007-12-28']) +
        refNode(2023, 328, ['2023-04-23']) +
        refNode(2018, 761, []) +
        refNode(2007, 545, []) +
        refNode(2022, 1206, ['2023-01-01']) +
        refNode(2009, 1248, ['2010-01-01']) +
        refNode(2020, 777, ['2020-05-01']) +
        refNode(2020, 778, ['2020-05-01']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks:
        eifBlockWithNote(
          '20141331',
          ['Tämän lain voimaantulosta säädetään erikseen lailla.'],
          ['Tämä laki on voimassa L:n 1347/2014 mukaisesti 1.1.2015 alkaen.'],
        ) +
        eifBlockWithNote(
          '20260577',
          ['Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'],
          ['L 577/2026 tulee voimaan A:n 671/2026 mukaisesti 14.7.2026.'],
        ) +
        eifBlockWithNote(
          '20070283',
          ['Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.'],
          ['L 283/2007 tuli voimaan A:n 670/2007 mukaisesti 17.6.2007.'],
        ) +
        eifBlockWithNote(
          '19941486',
          ['1. Tämä laki tulee voimaan asetuksella säädettävänä ajankohtana.'],
          ['L 1486/1994 tuli A:n 1542/1994 mukaisesti voimaan 1.1.1995.'],
        ) +
        eifBlock('19941223', [
          'Tämä laki tulee voimaan asetuksella säädettävänä ajankohtana. Lakia sovelletaan ensimmäisen kerran vuodelta 1995 toimitettavassa verotuksessa. (L 1223/1994 tuli A:n 1542/1994 mukaisesti voimaan 1.1.1995.)',
        ]) +
        eifBlockWithNote(
          '20090006',
          ['Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.'],
          ['L 6/2009 tulee A:n 60/2009 mukaisesti voimaan 1.4.2009.'],
        ) +
        eifBlockWithNote(
          '20070162',
          ['Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.'],
          ['L 162/2007 tuli voimaan A:n 1288/2007 mukaisesti 28.12.2007'],
        ) +
        eifBlock('20230328', ['Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.']) +
        eifBlock('20180761', [
          'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ]) +
        eifBlockWithNote(
          '20070545',
          ['Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'],
          ['Tämä laki on kumottu L:n 1520/2011 mukaisesti 1.1.2012 alkaen.'],
        ) +
        eifBlock('20221206', [
          'Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.',
          'Lain 1 § tulee voimaan 1 päivänä tammikuuta 2023.',
        ]) +
        eifBlock('20091248', [
          'Tämä laki tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana. Lain 1 § on voimassa 31 päivään joulukuuta 2010.',
        ]) +
        eifBlockWithNote(
          '20200777',
          ['Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'],
          ['L 777/2020 tuli voimaan A:n 800/2020 mukaisesti 1.6.2020.'],
        ) +
        eifBlock('20200778', [
          'Tämä laki tulee voimaan asetuksella säädettävänä ajankohtana. (L 778/2020 tuli A:n 801/2020 mukaisesti voimaan 1.6.2020.)',
        ]),
    });

    const finRows = amendmentRows(finDoc);
    for (const label of [
      '20141331',
      '20260577',
      '20070283',
      '19941486',
      '19941223',
      '20090006',
      '20070162',
      '20230328',
    ]) {
      expect(finRows.get(label)?.scoped, `FIN ${label}`).toBe(false);
    }
    for (const label of ['20180761', '20070545', '20221206', '20091248', '20200777', '20200778']) {
      expect(finRows.get(label)?.scoped, `FIN neg ${label}`).toBe(true);
    }
    // Standalone hasScopedCommencement still returns true for decree-deferred blocks.
    const block1331 = desc(finDoc, 'hcontainer').find(
      (node) => node.getAttribute('eId') === 'entryIntoForce_20141331',
    );
    expect(block1331 && hasScopedCommencement(block1331)).toBe(true);

    const sweDoc = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2001/55/swe@20260001',
      amendedBy:
        refNode(2014, 1331, ['2015-01-01']) +
        refNode(2026, 577, ['2026-07-14']) +
        refNode(2007, 283, ['2007-06-17']) +
        refNode(2022, 96, ['2026-10-01']) +
        refNode(2023, 328, ['2023-04-23']) +
        refNode(2020, 779, ['2020-05-01']),
      sections:
        '<chapter eId="chp_1"><section eId="chp_1__sec_1"><num>1 §</num></section></chapter>',
      blocks:
        eifBlockWithNote(
          '20141331',
          ['Om ikraftträdandet av denna lag bestäms särskilt genom lag.'],
          ['L 1331/2014 trädde i kraft 1.1.2015 enligt L 1347/2014.'],
        ) +
        eifBlockWithNote(
          '20260577',
          ['Bestämmelser om ikraftträdandet av denna lag utfärdas genom förordning av statsrådet.'],
          ['L 577/2026 träder i kraft 14.7.2026 enligt F 671/2026.'],
        ) +
        eifBlockWithNote(
          '20070283',
          ['Denna lag träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.'],
          ['L 283/2007 trädde i kraft enligt F 670/2007 17.6.2007.'],
        ) +
        eifBlockWithNote(
          '20220096',
          ['Bestämmelser om ikraftträdandet av denna lag utfärdas särskilt genom lag.'],
          ['L 96/2022 träder i kraft 1.10.2026 enligt L 686/2026.'],
        ) +
        eifBlock('20230328', [
          'Bestämmelser om ikraftträdandet av denna lag utfärdas genom förordning av statsrådet.',
        ]) +
        eifBlockWithNote(
          '20200779',
          ['Bestämmelser om ikraftträdandet av denna lag utfärdas genom förordning av statsrådet.'],
          ['L 779/2020 trädde i kraft 1.6.2020 enligt F 802/2020.'],
        ),
    });
    const sweRows = amendmentRows(sweDoc);
    for (const label of ['20141331', '20260577', '20070283', '20220096', '20230328']) {
      expect(sweRows.get(label)?.scoped, `SWE ${label}`).toBe(false);
    }
    expect(sweRows.get('20200779')?.scoped).toBe(true);
  });

  it('#90 + F1/F2: handles item deferrals, obligation subjects, 1päivänä, samt i, ranges, Muilta osin, annexes, and fails closed on part-qualified numbering (301/2018)', () => {
    const sections = `
      <part eId="part_2">
        <chapter eId="part_2__chp_1"><section eId="part_2__chp_1__sec_11"><num>11 §</num></section></chapter>
        <chapter eId="part_2__chp_2">
          <section eId="part_2__chp_2__sec_3"><num>3 §</num></section>
          <section eId="part_2__chp_2__sec_13"><num>13 §</num></section>
          <section eId="part_2__chp_2__sec_14"><num>14 §</num></section>
          <section eId="part_2__chp_2__sec_14a"><num>14 a §</num></section>
          <section eId="part_2__chp_2__sec_15"><num>15 §</num></section>
          <section eId="part_2__chp_2__sec_17"><num>17 §</num></section>
        </chapter>
        <chapter eId="part_2__chp_6a">
          <section eId="part_2__chp_6a__sec_6"><num>6 §</num></section>
          <section eId="part_2__chp_6a__sec_7"><num>7 §</num></section>
          <section eId="part_2__chp_6a__sec_8"><num>8 §</num></section>
        </chapter>
      </part>
      <part eId="part_4">
        <chapter eId="part_4__chp_11"><section eId="part_4__chp_11__sec_19"><num>19 §</num></section></chapter>
        <chapter eId="part_4__chp_15"><section eId="part_4__chp_15__sec_2"><num>2 §</num></section></chapter>
      </part>
      <part eId="part_7">
        <chapter eId="part_7__chp_22"><section eId="part_7__chp_22__sec_181"><num>181 §</num></section></chapter>
        <chapter eId="part_7__chp_32">
          <section eId="part_7__chp_32__sec_185a"><num>185 a §</num></section>
          <section eId="part_7__chp_32__sec_262a"><num>262 a §</num></section>
        </chapter>
      </part>`;

    const fin = statuteDoc({
      amendedBy:
        refNode(2004, 650, ['2004-08-01']) +
        refNode(2024, 163, ['2024-04-19']) +
        refNode(2024, 698, ['2025-01-17']) +
        refNode(2022, 60, ['2022-02-01']) +
        refNode(2013, 1214, ['2014-01-01']) +
        refNode(2026, 398, ['2026-09-01']) +
        refNode(2023, 556, ['2023-09-01']) +
        refNode(2025, 978, ['2025-11-15']) +
        refNode(2018, 301, ['2018-07-01']),
      sections,
      blocks:
        eifBlock('20040650', [
          'Tämä laki tulee voimaan 1 päivänä elokuuta 2004. Lain 1 luvun 11 §:n 2 momentin 1 kohta tulee kuitenkin voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ]) +
        eifBlock('20240163', [
          'Tämä laki tulee voimaan 19 päivänä huhtikuuta 2024.',
          'Tämän lain 11 luvun 19 §:ssä säädetty osakkeenomistajan velvollisuus tehdä julkinen ostotarjous tulee voimaan kolmen kuukauden kuluttua tämän lain voimaantulosta, siltä osin kuin se koskee liikkeeseenlaskijoita.',
        ]) +
        eifBlock('20240698', [
          'Tämä laki tulee voimaan 17 päivänä tammikuuta 2025.',
          'Tämän lain 15 luvun 2 §:n 5 momentin 6 kohta tulee voimaan kuitenkin vasta 1 päivänä tammikuuta 2030.',
        ]) +
        eifBlock('20220060', [
          'Tämä laki tulee voimaan 1päivänä helmikuuta 2022.',
          'Lain 3 §:n 1 momentti sekä 17 ja 262 a § tulevat kuitenkin voimaan 21 päivänä toukokuuta 2022 ja lain 181 § tulee voimaan 1 päivänä heinäkuuta 2022.',
        ]) +
        eifBlock('20131214', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2014.',
          'Sen 13–15 § tulevat kuitenkin voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ]) +
        eifBlock('20260398', [
          'Tämän lain 6 a luvun 6–8 §:n voimaantulosta säädetään erikseen lailla.',
          'Muilta osin tämä laki tulee voimaan 1 päivänä syyskuuta 2026.',
        ]) +
        eifBlock('20230556', [
          'Tämä laki tulee voimaan 1 päivänä syyskuuta 2023.',
          'Liitteen 3.8 kohtien H14 ja H15 kumoaminen tulee kuitenkin voimaan vasta 18 kuukauden kuluttua lain voimaantulosta.',
        ]) +
        eifBlock('20250978', [
          'Tämä laki tulee voimaan 15 päivänä marraskuuta 2025. Sen 185 a §:n 1 momentin 3 ja 4 kohta tulevat kuitenkin voimaan samanaikaisesti kuin kansainvälistä taksiliikennettä tiellä koskevasta Norjan kanssa tehdystä sopimuksesta annettu laki (976/2025).',
        ]) +
        eifBlock('20180301', [
          'Tämä laki tulee voimaan 1 päivänä heinäkuuta 2018.',
          'Lain II osan 12 luvun 9 §:n ja 13 luvun 1 §:n 2 momentin voimaantulosta säädetään valtioneuvoston asetuksella.',
        ]),
    });

    const swe = statuteDoc({
      uri: '/akn/fi/act/statute-consolidated/2017/320/swe@20260001',
      amendedBy:
        refNode(2004, 650, ['2004-08-01']) +
        refNode(2024, 163, ['2024-04-19']) +
        refNode(2024, 698, ['2025-01-17']) +
        refNode(2022, 60, ['2022-02-01']) +
        refNode(2013, 1214, ['2014-01-01']) +
        refNode(2026, 398, ['2026-09-01']) +
        refNode(2023, 556, ['2023-09-01']) +
        refNode(2025, 978, ['2025-11-15']) +
        refNode(2018, 301, ['2018-07-01']),
      sections,
      blocks:
        eifBlock('20040650', [
          'Denna lag träder i kraft den 1 augusti 2004. Bestämmelsen i 1 kap. 11 § 2 mom. 1 punkten träder dock i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ]) +
        eifBlock('20240163', [
          'Denna lag träder i kraft den 19 april 2024.',
          'Den skyldighet att lämna offentligt uppköpserbjudande som aktieägarna har enligt 11 kap. 19 § träder i kraft tre månader efter denna lags ikraftträdande, till den del skyldigheten gäller emittenter.',
        ]) +
        eifBlock('20240698', [
          'Denna lag träder i kraft den 17 januari 2025.',
          'Lagens 15 kap. 2 § 5 mom. 6 punkt träder dock i kraft först den 1 januari 2030.',
        ]) +
        eifBlock('20220060', [
          'Denna lag träder i kraft den 1 februari 2022.',
          'Bestämmelserna i 3 § 1 mom. samt i 17 och 262 a § träder dock i kraft den 21 maj 2022 och bestämmelserna i 181 § träder i kraft den 1 juli 2022.',
        ]) +
        eifBlock('20131214', [
          'Denna lag träder i kraft den 1 januari 2014.',
          'Lagens 13–15 § träder dock i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ]) +
        eifBlock('20260398', [
          'Bestämmelser om ikraftträdandet av 6 a kap. 6–8 § i denna lag utfärdas särskilt genom lag.',
          'Till övriga delar träder denna lag i kraft den 1 september 2026.',
        ]) +
        eifBlock('20230556', [
          'Denna lag träder i kraft den 1 september 2023.',
          'Upphävandet av punkterna H14 och H15 i bilaga 3.8 träder dock i kraft först 18 månader från lagens ikraftträdande.',
        ]) +
        eifBlock('20250978', [
          'Denna lag träder i kraft den 15 november 2025. Lagens 185 a § 1 mom. 3 och 4 punkten träder dock i kraft samtidigt som lagen om överenskommelsen med Norge om internationell taxitrafik på väg (976/2025).',
        ]) +
        eifBlock('20180301', [
          'Denna lag träder i kraft den 1 juli 2018.',
          'Bestämmelser om ikraftträdandet av II avd. 12 kap. 9 § och 13 kap. 1 § 2 mom. utfärdas genom förordning av statsrådet.',
        ]),
    });

    for (const doc of [fin, swe]) {
      const rows = amendmentRows(doc);
      expect(rows.get('20040650')?.unresolved_scopes).toEqual([
        {
          kind: 'section',
          chapter: '1',
          section: '11',
          subsection: 2,
          path: 'part_2__chp_1__sec_11__subsec_2',
        },
      ]);
      expect(rows.get('20040650')?.settled_from).toBeUndefined();
      expect(rows.get('20240163')?.unresolved_scopes).toEqual([
        { kind: 'section', chapter: '11', section: '19', path: 'part_4__chp_11__sec_19' },
      ]);
      expect(rows.get('20240163')?.settled_from).toBeUndefined();
      expect(rows.get('20240698')?.unresolved_scopes).toEqual([
        {
          kind: 'section',
          chapter: '15',
          section: '2',
          subsection: 5,
          path: 'part_4__chp_15__sec_2__subsec_5',
        },
      ]);
      expect(rows.get('20240698')?.settled_from).toBe('2030-01-01');
      expect(rows.get('20220060')?.scoped_dates).toEqual([
        { path: 'part_2__chp_2__sec_3__subsec_1', date: '2022-05-21' },
        { path: 'part_2__chp_2__sec_17', date: '2022-05-21' },
        { path: 'part_7__chp_32__sec_262a', date: '2022-05-21' },
        { path: 'part_7__chp_22__sec_181', date: '2022-07-01' },
      ]);
      expect(rows.get('20131214')?.unresolved_scopes).toEqual([
        { kind: 'section', section: '13', path: 'part_2__chp_2__sec_13' },
        { kind: 'section', section: '14', path: 'part_2__chp_2__sec_14' },
        { kind: 'section', section: '14a', path: 'part_2__chp_2__sec_14a' },
        { kind: 'section', section: '15', path: 'part_2__chp_2__sec_15' },
      ]);
      expect(rows.get('20260398')?.scoped).toBe(true);
      expect(rows.get('20260398')?.unresolved_scopes).toEqual([
        { kind: 'section', chapter: '6a', section: '6', path: 'part_2__chp_6a__sec_6' },
        { kind: 'section', chapter: '6a', section: '7', path: 'part_2__chp_6a__sec_7' },
        { kind: 'section', chapter: '6a', section: '8', path: 'part_2__chp_6a__sec_8' },
      ]);
      expect(rows.get('20260398')?.settled_from).toBeUndefined();
      expect(rows.get('20230556')?.unresolved_scopes).toEqual([{ kind: 'annex', number: '3.8' }]);
      expect(rows.get('20250978')?.unresolved_scopes).toEqual([
        {
          kind: 'section',
          section: '185a',
          subsection: 1,
          path: 'part_7__chp_32__sec_185a__subsec_1',
        },
      ]);
      // Negative control: part-qualified 301/2018 fails closed in both FIN and SWE.
      expect(rows.get('20180301')?.scoped).toBe(true);
      expect(rows.get('20180301')?.scoped_dates).toBeUndefined();
      expect(rows.get('20180301')?.unresolved_scopes).toBeUndefined();
      expect(rows.get('20180301')?.settled_from).toBeUndefined();
    }
  });

  it('#95: extracts real calendar other_starts while excluding validity-end spans, citations, repeal notes, and application clauses', () => {
    const doc = statuteDoc({
      amendedBy:
        refNode(2021, 619, ['2021-07-01']) +
        refNode(2026, 1206, ['2027-01-01']) +
        refNode(2021, 1264, ['2023-01-01']) +
        refNode(2022, 1206, []) +
        refNode(2024, 702, ['2025-01-01']) +
        refNode(2005, 1113, ['2006-01-01']) +
        refNode(2007, 545, []),
      sections:
        '<chapter eId="chp_8"><section eId="chp_8__sec_10"><num>10 §</num></section></chapter>',
      blocks:
        eifBlock('20210619', [
          'Tämä laki tulee voimaan 1 päivänä heinäkuuta 2021. Sen 97 ja 100 § sekä 100 §:n edellä olevan väliotsikon kumoaminen tulevat kuitenkin voimaan vasta 1 päivänä tammikuuta 2023 ja niitä sovelletaan ensimmäisen kerran vuodelta 2023.',
        ]) +
        eifBlock('20261206', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2027. Sen 33 b § tulee kuitenkin voimaan vasta 1 päivänä tammikuuta 2028.',
        ]) +
        eifBlock('20211264', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2023. Tämän lain 124 b §:n 3 kohta tulee kuitenkin voimaan jo 1 päivänä tammikuuta 2022.',
        ]) +
        eifBlock('20221206', [
          'Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.',
          'Lain 3 §:n 21 kohta sekä 183 § tulevat voimaan 1 päivänä tammikuuta 2023.',
        ]) +
        eifBlock('20240702', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025. Lain 64 a § tulee voimaan 1 päivänä tammikuuta 2026 ja on voimassa 31 päivään joulukuuta 2029. (8.11.2024/602)',
        ]) +
        eifBlock('20051113', [
          'Denna lag träder i kraft den 1 januari 2006. Bestämmelserna i 8 kap. 10 § träder dock i kraft den 1 april 2006 och tillämpas retroaktivt på arbetsförmåga som inträder den 1 januari 2006 eller därefter.',
        ]) +
        eifBlockWithNote(
          '20070545',
          ['Tämän lain voimaantulosta säädetään valtioneuvoston asetuksella.'],
          ['Tämä laki on kumottu L:n 1520/2011 mukaisesti 1.1.2012 alkaen.'],
        ),
    });

    const rows = amendmentRows(doc);
    expect(rows.get('20210619')?.other_starts).toEqual(['2023-01-01']);
    expect(rows.get('20261206')?.other_starts).toEqual(['2028-01-01']);
    expect(rows.get('20211264')?.other_starts).toEqual(['2022-01-01']);
    expect(rows.get('20221206')?.other_starts).toEqual(['2023-01-01']);
    expect(rows.get('20240702')?.other_starts).toEqual(['2026-01-01']);
    expect(rows.get('20051113')?.other_starts).toEqual(['2006-04-01']);
    expect(rows.get('20070545')?.other_starts).toBeUndefined();
  });

  it('#90 (V1-F2): parses plural/list/range annex exceptions without dropping annexes, fails closed on unbounded forms, and protects Liite 2/3 in resolveAnnex', async () => {
    // 1. Positive plural/list/range cases (FIN & SWE): every listed/ranged annex is emitted.
    const listCases: readonly [string, readonly string[]][] = [
      [
        'Lain liitteet 1 ja 2 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2'],
      ],
      [
        'Lain liitteet 1–3 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2', '3'],
      ],
      [
        'Lain liitteet 1-3 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2', '3'],
      ],
      [
        'Liitteiden 1, 2 ja 3 voimaantulosta säädetään valtioneuvoston asetuksella.',
        ['1', '2', '3'],
      ],
      [
        'Liite 1 ja 2 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2'],
      ],
      [
        'Liitteet 1–2 ja 4 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2', '4'],
      ],
      [
        'Liitteet 3.1 ja 3.2 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['3.1', '3.2'],
      ],
      [
        'Liite 1 ja liite 2 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
        ['1', '2'],
      ],
      [
        'Bilagorna 1 och 2 träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ['1', '2'],
      ],
      [
        'Bilagorna 1–3 träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ['1', '2', '3'],
      ],
      [
        'Bilagorna 1, 2 och 3 träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ['1', '2', '3'],
      ],
      [
        'Bilaga 1 och 2 träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
        ['1', '2'],
      ],
    ];
    for (const [clause, expectedNumbers] of listCases) {
      const isSwe = clause.startsWith('Bilag');
      const general = isSwe
        ? 'Denna lag träder i kraft den 1 januari 2025.'
        : 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025.';
      const res = analyzeCommencementParagraphs([general, clause], ['2025-01-01']);
      expect(res.scoped, clause).toBe(true);
      expect(res.unresolved_scopes, clause).toEqual(
        expectedNumbers.map((number) => ({ kind: 'annex', number })),
      );
    }

    // 2. Negative fail-closed cases: unbounded, ambiguous, non-integer range, oversized range, or plural with <2 numbers.
    const failClosedCases = [
      'Lain liitteet 1 ja sitä seuraavat tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Lain liitteet 1–3 ym. tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Bilagorna 1 och 2 m.fl. träder i kraft vid en tidpunkt som bestäms genom förordning av statsrådet.',
      'Lain liitteet 3.1–3.8 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Lain liitteet 1–100 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Lain liitteet 1 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Lain liite 1 ja muut säännökset tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      'Lain liitteet A–C tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
    ];
    for (const clause of failClosedCases) {
      const isSwe = clause.startsWith('Bilag');
      const general = isSwe
        ? 'Denna lag träder i kraft den 1 januari 2025.'
        : 'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025.';
      const res = analyzeCommencementParagraphs([general, clause], ['2025-01-01']);
      expect(res.scoped, clause).toBe(true);
      expect(res.unresolved_scopes, clause).toBeUndefined();
    }

    // 3. End-to-end statuteHistory.resolveAnnex check: singular Liite 1 leaves Liite 2 effective; plural Liitteet 1 ja 2 keeps BOTH unresolved while Liite 3 stays effective; generic wrapper heading Säädösliite + <p>Liite 1</p> also matches annex 1.
    const buildAnnexDoc = (clause: string) =>
      statuteDoc({
        uri: '/akn/fi/act/statute-consolidated/2024/500/fin@20250010',
        amendedBy: refNode(2025, 10, ['2025-01-01']),
        sections: `
          <section eId="sec_1"><num>1 §</num><content><p>Teksti.</p></content></section>
          <hcontainer name="attachments" xmlns:finlex="http://data.finlex.fi/schema/finlex">
            <hcontainer eId="attachment_1" name="attachment" finlex:originalVersion="@20250010"><heading>Säädösliite</heading><content><p>Liite 1</p><p>Sisältö 1.</p></content></hcontainer>
            <hcontainer eId="attachment_2" name="attachment" finlex:originalVersion="@20250010"><heading>Liite 2</heading><content><p>Sisältö 2.</p></content></hcontainer>
            <hcontainer eId="attachment_3" name="attachment" finlex:originalVersion="@20250010"><heading>Liite 3</heading><content><p>Sisältö 3.</p></content></hcontainer>
          </hcontainer>`,
        blocks: eifBlock('20250010', [
          'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025.',
          clause,
        ]),
      });

    // Singular: only Liite 1 deferred -> Liite 1 unresolved, Liite 2 & Liite 3 effective.
    const singularSnap = statuteSnapshot(
      buildAnnexDoc(
        'Lain liite 1 tulee voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ),
    );
    const singularHist = statuteHistory(
      singularSnap,
      ['20250010'],
      '2025-06-01',
      new AbortController().signal,
    );
    expect((await singularHist.resolveAnnex(singularSnap.annexes[0]!)).issues[0]?.reason).toBe(
      'staggered_or_conditional_commencement',
    );
    expect((await singularHist.resolveAnnex(singularSnap.annexes[1]!)).state).toBe('effective');
    expect((await singularHist.resolveAnnex(singularSnap.annexes[2]!)).state).toBe('effective');

    // Plural: Liitteet 1 ja 2 deferred -> BOTH Liite 1 and Liite 2 unresolved, Liite 3 effective.
    const pluralSnap = statuteSnapshot(
      buildAnnexDoc(
        'Lain liitteet 1 ja 2 tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ),
    );
    const pluralHist = statuteHistory(
      pluralSnap,
      ['20250010'],
      '2025-06-01',
      new AbortController().signal,
    );
    expect((await pluralHist.resolveAnnex(pluralSnap.annexes[0]!)).issues[0]?.reason).toBe(
      'staggered_or_conditional_commencement',
    );
    expect((await pluralHist.resolveAnnex(pluralSnap.annexes[1]!)).issues[0]?.reason).toBe(
      'staggered_or_conditional_commencement',
    );
    expect((await pluralHist.resolveAnnex(pluralSnap.annexes[2]!)).state).toBe('effective');

    // Unbounded: Liitteet 1–3 ym. -> fails closed so ALL annexes stay unresolved.
    const unboundedSnap = statuteSnapshot(
      buildAnnexDoc(
        'Lain liitteet 1–3 ym. tulevat voimaan valtioneuvoston asetuksella säädettävänä ajankohtana.',
      ),
    );
    const unboundedHist = statuteHistory(
      unboundedSnap,
      ['20250010'],
      '2025-06-01',
      new AbortController().signal,
    );
    for (const annex of unboundedSnap.annexes) {
      expect((await unboundedHist.resolveAnnex(annex)).issues[0]?.reason).toBe(
        'staggered_or_conditional_commencement',
      );
    }
  });

  it('#95 (V1-F3): stops startDatesForStatement at repeal and transitional deadline clauses while keeping staggered siten/så att starts and inside-predicate dates', () => {
    // 1. Real captured 4-000/1734 (Oikeudenkäymiskaari / Rättegångsbalk) 459/1970 and 362/1960 FIN & SWE + 1930 SWE pre-predicate repeal.
    const ok459Fin = analyzeCommencementParagraphs(
      [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 1971 ja sillä kumotaan oikeasta vaarinottamisesta ja noudattamisesta 27 päivänä toukokuuta 1801 annettu kuninkaallinen kirje vielä voimassa olevalta, kihlakunnanoikeuden istunnon aloittamista ja lopettamista koskevalta osalta, yhteisen kansan valituksiin maaliskuun 16 päivänä 1739 annetun kuninkaallisen päätöksen ja selityksen 68 § sekä 5 päivänä joulukuuta 1765 annettu kuninkaallinen kirje siitä, että välikäräjiä ei saa kruunun kustannuksella pitää.',
      ],
      ['1971-01-01'],
    );
    expect(ok459Fin.other_starts).toBeUndefined();
    expect(ok459Fin.settled_from).toBe('1971-01-01');

    const ok459Swe = analyzeCommencementParagraphs(
      [
        'Denna lag träder i kraft den 1 januari 1971 och genom densamma upphävas kungliga brevet av den 27 maj 1801 angående lagarnas behöriga iakttagande och efterlevnad, till den del det ännu är i kraft beträffande begynnande och avslutande av häradsrätts sammanträde, 68 § av kungliga resolutionen och förklaringen på allmogens besvär, givna den 16 mars 1739, samt kungliga brevet av den 5 december 1765 därom att urtima ting ej må på kronans bekostnad hållas.',
      ],
      ['1971-01-01'],
    );
    expect(ok459Swe.other_starts).toBeUndefined();
    expect(ok459Swe.settled_from).toBe('1971-01-01');

    const ok362Fin = analyzeCommencementParagraphs(
      [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 1961, ja sillä kumotaan kuninkaallinen kirje 15 päivältä toukokuuta 1778 sisältävä selityksen oikeudenkäymiskaaren 10 luvun 25 §:ään, 2 päivänä maaliskuuta 1854 annettu keisarillinen selitys siitä, miten on meneteltävä, kun valtio on haastettava vastaamaan riita-asiassa, ja eräitä määräyksiä siitä, miten on hankittava kirjallinen haaste alioikeuteen, sisältävä 7 päivänä syyskuuta 1901 annettu julistus (36/01) sekä muut tämän lain kanssa ristiriidassa olevat säännökset.',
      ],
      ['1961-01-01'],
    );
    expect(ok362Fin.other_starts).toBeUndefined();
    expect(ok362Fin.settled_from).toBe('1961-01-01');

    const ok362Swe = analyzeCommencementParagraphs(
      [
        'Denna lag träder i kraft den 1 januari 1961, och genom densamma upphäves kungliga brevet av den 15 maj 1778 med förklaring över 10 kap. 25 § rättegångsbalken, kejserliga förklaringen av den 2 mars 1854 om huru förfaras skall, då Kronan skall kallas till domstol i tvistemål, och kungörelsen av den 7 september 1901, innefattande särskilda bestämningar rörande ordningen för utverkande av skriftlig stämning till underrätt (36/01) samt övriga stadganden, vilka stå i strid med denna lag.',
      ],
      ['1961-01-01'],
    );
    expect(ok362Swe.other_starts).toBeUndefined();
    expect(ok362Swe.settled_from).toBe('1961-01-01');

    // Repeal clause BEFORE commencement predicate preserves the real start date after träder i kraft.
    const ok1930Swe = analyzeCommencementParagraphs(
      [
        'Denna lag, varigenom upphävas kgl. brevet den 28 januari 1753 och 39 punkten i kgl. förklaringen den 23 mars 1807, träder i kraft den 1 juli 1930.',
      ],
      ['1930-07-01'],
    );
    expect(ok1930Swe.other_starts).toBeUndefined();
    expect(ok1930Swe.settled_from).toBe('1930-07-01');

    // 2. Transitional deadlines (with and without siten, että / så att; with and without viimeistään / senast).
    const deadlineCases = [
      'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025, kuitenkin siten, että 5 §:ssä tarkoitettu ilmoitus on tehtävä viimeistään 30 päivänä kesäkuuta 2025.',
      'Denna lag träder i kraft den 1 januari 2025, dock så att anmälan som avses i 5 § ska göras senast den 30 juni 2025.',
      'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025 ja ilmoitus on tehtävä viimeistään 30 päivänä kesäkuuta 2025.',
      'Denna lag träder i kraft den 1 januari 2025 och anmälan ska göras senast den 30 juni 2025.',
      'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025, kuitenkin siten, että ilmoitus on tehtävä 30 päivänä kesäkuuta 2025 mennessä.',
      'Denna lag träder i kraft den 1 januari 2025, dock så att anmälan ska göras före den 30 juni 2025.',
    ];
    for (const sentence of deadlineCases) {
      const res = analyzeCommencementParagraphs([sentence], ['2025-01-01']);
      expect(res.other_starts, sentence).toBeUndefined();
      expect(res.settled_from, sentence).toBe('2025-01-01');
    }

    // 3. OTHER SIDE: staggered commencement predicates AFTER siten, että / så att (real captured 1501/1993 + SWE).
    const staggeredFin = analyzeCommencementParagraphs(
      [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2010, kuitenkin siten, että 69 c § ja sen edellä oleva väliotsikko tulevat voimaan 1 päivänä tammikuuta 2013 ja 69 d § ja sen edellä oleva väliotsikko tulevat voimaan 1 päivänä tammikuuta 2011.',
      ],
      ['2010-01-01'],
    );
    expect(staggeredFin.other_starts).toEqual(['2011-01-01', '2013-01-01']);
    expect(staggeredFin.settled_from).toBe('2013-01-01');

    const staggeredSwe = analyzeCommencementParagraphs(
      [
        'Denna lag träder i kraft den 1 januari 2025, dock så att 5 § träder i kraft den 1 juli 2025.',
      ],
      ['2025-01-01'],
    );
    expect(staggeredSwe.other_starts).toEqual(['2025-07-01']);
    expect(staggeredSwe.settled_from).toBe('2025-07-01');

    // 4. Inside-predicate start dates (FIN & SWE) + negative control (enactment date inside predicate span).
    const insideFin = analyzeCommencementParagraphs(
      [
        'Tämä laki tulee voimaan 1 päivänä tammikuuta 2025. Sen 5 § tulee kuitenkin 1 päivänä heinäkuuta 2026 voimaan.',
      ],
      ['2025-01-01'],
    );
    expect(insideFin.other_starts).toEqual(['2026-07-01']);
    expect(insideFin.settled_from).toBe('2026-07-01');

    const insideSwe = analyzeCommencementParagraphs(
      [
        'Denna lag träder i kraft den 1 januari 2025. Lagens 5 § träder dock den 1 juli 2026 i kraft.',
      ],
      ['2025-01-01'],
    );
    expect(insideSwe.other_starts).toEqual(['2026-07-01']);
    expect(insideSwe.settled_from).toBe('2026-07-01');

    const enactmentInsidePred = analyzeCommencementParagraphs(
      ['Tämä laki tulee 1 helmikuuta 2020 annetun lain nojalla voimaan 1 päivänä heinäkuuta 2026.'],
      ['2026-07-01'],
    );
    expect(enactmentInsidePred.other_starts).toBeUndefined();
    expect(enactmentInsidePred.settled_from).toBe('2026-07-01');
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
    [
      'repeated Swedish abbreviations and unclosed deferral clauses',
      (size: number) =>
        'Bestämmelser om ikraftträdandet av II avd. 12 kap. 9 § 2 mom. 1 st. i kraft '
          .repeat(Math.ceil(size / 76))
          .slice(0, size),
    ],
    [
      'repeated editorial confirmation, obligation, annex, and instrument-savings prefixes',
      (size: number) =>
        '(L 1223/1994 tuli A:n 1542/1994 nojalla annettu määräys Liitteen 3.8 bilaga 3.8 1päivänä '
          .repeat(Math.ceil(size / 89))
          .slice(0, size),
    ],
    [
      'long multi-predicate sentence with alternating dates, validity ends, and application words',
      (size: number) => {
        const count = Math.max(1, Math.floor((size - 60) / 78));
        return `Tämä laki tulee voimaan 1.1.2020.${' Lain 1 § tulee voimaan 1.2.2021 ja on voimassa 31.12.2021 ja sovelletaan 1.1.2022'.repeat(count)}.`;
      },
    ],
    [
      'repeated repeal, deadline, and siten/så att clause boundaries',
      (size: number) => {
        const count = Math.max(1, Math.floor((size - 40) / 96));
        return `Tämä laki tulee voimaan 1.1.2020.${' siten,   så   kumotaan upphävas viimeistään senast 1.2.2021 siten, että 5 § tulee voimaan 1.3.2021'.repeat(count)}`;
      },
    ],
    [
      'repeated unclosed siten/så clause-boundary prefixes before a date',
      (size: number) =>
        `Tämä laki tulee voimaan 1.1.2020 ${'siten, så, '.repeat(Math.ceil(size / 11)).slice(0, size)} 1.2.2021`,
    ],
    [
      'repeated plural annex lists and ranges with newlines',
      (size: number) =>
        `${'Liitteet 1, 2 ja 3–5 Bilagorna 1 och 2–4 '.repeat(Math.ceil(size / 41)).slice(0, size)}\ny`,
    ],
    [
      'repeated annex words with CRLF breaks',
      (size: number) =>
        'Liitteiden 1 \r\nBilagorna 1–2 \r\n'.repeat(Math.ceil(size / 31)).slice(0, size),
    ],
  ] as const)(
    'stays linear on %s',
    (_label, make) => {
      expectLinearScan(make, (text) =>
        analyzeCommencementParagraphs([text], ['2020-01-01'], [], [text]),
      );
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
