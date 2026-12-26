/**
 * @fileoverview Enacted amendment scope extraction, chapter-only fallback, and linear scan timing.
 * @module tests/integration/finlex-enacted-scope
 */

import { describe, expect, it } from 'vitest';
import { enactedScope, enactedScopeCovers } from '@/services/finlex/enacted-chapter-scope.js';
import { first, parseDocuments } from '@/services/finlex/xml.js';
import { expression } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

const criminalCodeWork = '/akn/fi/act/statute-consolidated/1889/39-001';
const aliensActWork = '/akn/fi/act/statute-consolidated/2004/301';
const vatActWork = '/akn/fi/act/statute-consolidated/1993/1501';
const fairwayDuesWork = '/akn/fi/act/statute-consolidated/2005/1122';
const roadTrafficWork = '/akn/fi/act/statute-consolidated/2018/729';
const sampleWork = '/akn/fi/act/statute-consolidated/2001/213';

function parseAct(uri: string, body: string) {
  const [doc] = parseDocuments(expression(uri, body));
  if (!doc) throw new Error(`Expected parsed document for ${uri}`);
  return doc;
}

/** Captured verbatim preamble + body skeletons from Finlex Statute Book acts for Criminal Code 39-001/1889. */
const capturedActs = {
  // 496/1995 — strict section-level scope with thin spaces in <num> and historic <affectedDocument>.
  '496/1995': parseAct(
    '/akn/fi/act/statute/1995/496/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="repeals"><i>kumotaan</i> rikoslain 3 luvun 8 §:n 5 momentti ja 16 luvun 6 §, sellaisina kuin ne ovat 29 päivänä joulukuuta 1967 annetussa laissa (<affectedDocument href="/akn/fi/act/statute/1967/621">621/67</affectedDocument>),</block></blockContainer>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 8 §:n 1 ja 4 momentti ja 9 §:n 2 momentti, sellaisina kuin ne ovat, 8 §:n 1 momentti mainitussa 29 päivänä joulukuuta 1967 annetussa laissa ja 4 momentti 30 päivänä huhtikuuta 1987 annetussa laissa (451/87) sekä 9 §:n 2 momentti 25 päivänä maaliskuuta 1983 annetussa laissa (321/83), sekä</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> 17 luvun 4 §:ään, sellaisena kuin se on mainitussa 30 päivänä huhtikuuta 1987 annetussa laissa, uusi 2 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>3 luku</num><section><num>8\u2009 §</num></section><section><num>9\u2009 §</num></section></chapter>
      <chapter><num>17 luku</num><section><num>4\u2009 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 480/2001 (fin) — `38 luvun 9 §:n 1 kohta` without intermediate `momentti`.
  '480/2001': parseAct(
    '/akn/fi/act/statute/2001/480/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 38 luvun 9 §:n 1 kohta, sellaisena kuin se on laissa 525/1999, seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>38 luku </num><section><num>9 § </num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 480/2001 (swe) — Swedish `38 kap. 9 § 1 punkten`, `<num>38 kap.</num>`.
  '480/2001-swe': parseAct(
    '/akn/fi/act/statute/2001/480/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="substitutions"><i>ändras </i> i strafflagen av den 19 december 1889 (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 38 kap. 9 § 1 punkten, sådant detta lagrum lyder i lag 525/1999, som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>38 kap. </num><section><num>9 § </num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1285/2000 — `15 lukuun uusi 12 a §, 16 lukuun uusi 19 a §` + inline `viimeksi mainitussa laissa`.
  '1285/2000': parseAct(
    '/akn/fi/act/statute/2000/1285/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 1 luvun 11 §:n 2 momentti ja 40 luvun 9 §:n 3 momentti, sellaisena kuin ne ovat 1 luvun 11 §:n 2 momentti laissa 563/1998 ja 40 luvun 9 §:n 3 momentti laissa 815/1998, sekä</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> 15 lukuun uusi 12 a §, 16 lukuun uusi 19 a § sekä 16 luvun 20 §:ään, sellaisena kuin se on viimeksi mainitussa laissa, uusi 4 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>1 luku</num><section><num>11 §</num></section></chapter>
      <chapter><num>15 luku</num><section><num>12 a §</num></section></chapter>
      <chapter><num>16 luku</num><section><num>19 a §</num></section><section><num>20 §</num></section></chapter>
      <chapter><num>40 luku</num><section><num>9 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 297/2003 — `8 luku siihen myöhemmin tehtyine muutoksineen`.
  '297/2003': parseAct(
    '/akn/fi/act/statute/2003/297/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="repeals"><i>kumotaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 9 luvun 9 § ja 48 luvun 8 §, sellaisina kuin ne ovat 9 luvun 9 § laissa 743/1995 ja 48 luvun 8 § laissa 578/1995, sekä</block></blockContainer>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 8 luku siihen myöhemmin tehtyine muutoksineen seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>8 luku</num><section><num>1 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1718/2015 — undated `rikoslain (39/1889)`, `2 c luvun`, `11 lukuun uusi ...`, NBSP in section nums.
  '1718/2015': parseAct(
    '/akn/fi/act/statute/2015/1718/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 2 c luvun 11 §:n 1 momentin 1 kohta, 8 luvun 10 §:n 1 momentti, 11 luvun 12 ja 13 § sekä 15 luvun 10 §:n 1 momentti, sellaisina kuin ne ovat, 2 c luvun 11 §:n 1 momentin 1 kohta ja 15 luvun 10 §:n 1 momentti laissa 990/2009 sekä 8 luvun 10 §:n 1 momentti ja 11 luvun 12 ja 13 § laissa 212/2008, ja</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> 11 lukuun uusi 4 a, 4 b, 14 a ja 14 b § seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>2 c luku</num><section><num>11 §</num></section></chapter>
      <chapter><num>8 luku</num><section><num>10 §</num></section></chapter>
      <chapter><num>11 luku</num><section><num>4\u00A0a §</num></section><section><num>12 §</num></section></chapter>
      <chapter><num>15 luku </num><section><num>10 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1718/2015 (swe) — real Swedish comma after `sådana de lyder,` + `2 c kap.` + NBSP in section nums.
  '1718/2015-swe': parseAct(
    '/akn/fi/act/statute/2015/1718/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="substitutions"><i>ändras</i> i strafflagen (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 2 c kap. 11 § 1 mom. 1 punkten, 8 kap. 10 § 1 mom., 11 kap. 12 och 13 § samt 15 kap. 10 § 1 mom., sådana de lyder, 2 c kap. 11 § 1 mom. 1 punkten och 15 kap. 10 § 1 mom. i lag 990/2009 samt 8 kap. 10 § 1 mom. och 11 kap. 12 och 13 § i lag 212/2008, och</block></blockContainer>
      <blockContainer><block name="insertions"><i>fogas</i> till 11 kap. nya 4 a, 4 b, 14 a och 14 b § som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>2 c kap.</num><section><num>11 §</num></section></chapter>
      <chapter><num>8 kap.</num><section><num>10 §</num></section></chapter>
      <chapter><num>11 kap.</num><section><num>4\u00A0a §</num></section><section><num>12 §</num></section></chapter>
      <chapter><num>15 kap.</num><section><num>10 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 27/2016 — undated `rikoslain (39/1889)` + trailing `ja`.
  '27/2016': parseAct(
    '/akn/fi/act/statute/2016/27/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 15 luvun 12 §, sellaisena kuin se on laissa 563/1998, ja</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> 49 luvun 2 §:ään, sellaisena kuin se on laissa 1281/2009, uusi 2 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>15 luku</num><section><num>12 §</num></section></chapter>
      <chapter><num>49 luku</num><section><num>2 §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1087/2015 — undated `rikoslain (39/1889)` + plural `laeissa` in `substitutions-originals` + thin space.
  '1087/2015': parseAct(
    '/akn/fi/act/statute/2015/1087/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer>
        <block name="substitutions"><i>muutetaan</i> rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 17 luvun 6 §:n 2 momentti ja 6 a §,</block>
        <block name="substitutions-originals">sellaisina kuin ne ovat, 17 luvun 6 §:n 2 momentti laeissa 563/1998, 536/1999, 284/2002 ja 449/2006 sekä 6 a § laissa 284/2002, seuraavasti:</block>
      </blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>17 luku</num><section><num>6\u2009§</num></section><section><num>6 a\u2009§</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 284/2002 — `17 lukuun, sellaisena kuin se on siihen myöhemmin tehtyine muutoksineen, uusi 6 a §`.
  '284/2002': parseAct(
    '/akn/fi/act/statute/2002/284/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 1889 annetun rikoslain (<affectedDocument href="/akn/fi/act/statute/1889/39">39/1889</affectedDocument>) 17 luvun 6 §:n 2 momentin 3 kohta, sellaisena kuin se on laissa 563/1998, sekä</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> 17 lukuun, sellaisena kuin se on siihen myöhemmin tehtyine muutoksineen, uusi 6 a § seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>17 luku</num><section><num>6 §</num></section><section><num>6 a §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
};

describe('characterization: strict section-level enactedScope', () => {
  it('preserves strict section-level scope on 496/1995 (same-chapter exclusions)', () => {
    const scope = enactedScope(capturedActs['496/1995'], criminalCodeWork, 'Rikoslaki');
    expect(scope).toEqual([
      { chapter: '3', section: '8' },
      { chapter: '16', section: '6' },
      { chapter: '3', section: '8' },
      { chapter: '3', section: '9' },
      { chapter: '17', section: '4' },
    ]);
    expect(enactedScopeCovers(scope!, { chapter: '3', section: '8' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '3', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '16', section: '6' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '17', section: '1' })).toBe(false);
  });

  it('preserves strict same-chapter exclusion (case 211) and historic link handling (case 215)', () => {
    const doc = parseAct(
      '/akn/fi/act/statute/2022/215/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 1 luvun 2 §, sellaisena kuin se on laissa (<affectedDocument href="/akn/fi/act/statute/1967/621">621/67</affectedDocument>), sekä</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const scope = enactedScope(doc, sampleWork);
    expect(scope).toEqual([
      { chapter: '1', section: '2' },
      { chapter: '3', section: '1' },
    ]);
    expect(enactedScopeCovers(scope!, { chapter: '1', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '1', section: '2' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '1' })).toBe(true);
  });

  it('accepts undated target statute for non-Criminal-Code acts', () => {
    const doc = parseAct(
      '/akn/fi/act/statute/2022/301/fin@',
      `<preamble><formula name="enactingClause">
        <p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer><block name="substitutions"><i>muutetaan</i> työsopimuslain (<affectedDocument href="/akn/fi/act/statute/2001/213">213/2001</affectedDocument>) 4 luvun 2 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>4 luku</num><section><num>2 §</num></section></chapter></hcontainer></body>`,
    );
    expect(enactedScope(doc, sampleWork)).toEqual([{ chapter: '4', section: '2' }]);
  });
});

describe('#71: captured Criminal Code acts and chapter-only fallback', () => {
  it('resolves 480/2001 (fin and swe), 1285/2000, 297/2003, 1718/2015, 27/2016, 1087/2015, and 284/2002', () => {
    const scope480 = enactedScope(capturedActs['480/2001'], criminalCodeWork, 'Rikoslaki');
    expect(scope480).toEqual([{ chapter: '38', section: '9' }]);
    expect(enactedScopeCovers(scope480!, { chapter: '21', section: '6' })).toBe(false);
    expect(enactedScopeCovers(scope480!, { chapter: '38', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope480!, { chapter: '38', section: '9' })).toBe(true);

    const scope480Swe = enactedScope(capturedActs['480/2001-swe'], criminalCodeWork, 'Rikoslaki');
    expect(scope480Swe).toEqual([{ chapter: '38' }]);
    expect(enactedScopeCovers(scope480Swe!, { chapter: '21', section: '6' })).toBe(false);
    expect(enactedScopeCovers(scope480Swe!, { chapter: '38', section: '9' })).toBe(true);

    const scope1285 = enactedScope(capturedActs['1285/2000'], criminalCodeWork, 'Rikoslaki');
    expect(scope1285).toEqual([
      { chapter: '1' },
      { chapter: '40' },
      { chapter: '15' },
      { chapter: '16' },
    ]);
    expect(enactedScopeCovers(scope1285!, { chapter: '21', section: '6' })).toBe(false);
    expect(enactedScopeCovers(scope1285!, { chapter: '10', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope1285!, { chapter: '15', section: '12a' })).toBe(true);

    const scope297 = enactedScope(capturedActs['297/2003'], criminalCodeWork, 'Rikoslaki');
    expect(scope297).toEqual([{ chapter: '9' }, { chapter: '48' }, { chapter: '8' }]);
    expect(enactedScopeCovers(scope297!, { chapter: '24', section: '3' })).toBe(false);
    expect(enactedScopeCovers(scope297!, { chapter: '8', section: '1' })).toBe(true);

    const scope1718 = enactedScope(capturedActs['1718/2015'], criminalCodeWork, 'Rikoslaki');
    expect(scope1718).toEqual([
      { chapter: '2c' },
      { chapter: '8' },
      { chapter: '11' },
      { chapter: '15' },
    ]);
    // 1718/2015 must retain conflicting_effect on 8:1 while excluding untouched chapters.
    expect(enactedScopeCovers(scope1718!, { chapter: '8', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope1718!, { chapter: '2 c', section: '11' })).toBe(true);
    expect(enactedScopeCovers(scope1718!, { chapter: '21', section: '6' })).toBe(false);

    const scope1718Swe = enactedScope(capturedActs['1718/2015-swe'], criminalCodeWork, 'Rikoslaki');
    expect(scope1718Swe).toEqual([
      { chapter: '2c' },
      { chapter: '8' },
      { chapter: '11' },
      { chapter: '15' },
    ]);
    expect(enactedScopeCovers(scope1718Swe!, { chapter: '8', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope1718Swe!, { chapter: '2 c', section: '11' })).toBe(true);
    expect(enactedScopeCovers(scope1718Swe!, { chapter: '21', section: '6' })).toBe(false);

    const scope27 = enactedScope(capturedActs['27/2016'], criminalCodeWork, 'Rikoslaki');
    expect(scope27).toEqual([
      { chapter: '15', section: '12' },
      { chapter: '49', section: '2' },
    ]);
    expect(enactedScopeCovers(scope27!, { chapter: '8', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope27!, { chapter: '15', section: '12' })).toBe(true);

    const scope1087 = enactedScope(capturedActs['1087/2015'], criminalCodeWork, 'Rikoslaki');
    expect(scope1087).toEqual([
      { chapter: '17', section: '6' },
      { chapter: '17', section: '6a' },
    ]);
    expect(enactedScopeCovers(scope1087!, { chapter: '8', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope1087!, { chapter: '17', section: '6a' })).toBe(true);

    const scope284 = enactedScope(capturedActs['284/2002'], criminalCodeWork, 'Rikoslaki');
    expect(scope284).toEqual([{ chapter: '17' }]);
    expect(enactedScopeCovers(scope284!, { chapter: '21', section: '6' })).toBe(false);
    expect(enactedScopeCovers(scope284!, { chapter: '17', section: '1' })).toBe(true);
  });

  it('handles chapter inflections, lists, NBSP, Swedish forms, and chapter-order ranges (2 c in 2–4)', () => {
    const finRange = parseAct(
      '/akn/fi/act/statute/2022/401/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 2\u00A0–\u00A04 luvun määräykset, sekä</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 7, 8\u00A0a ja 10—12 lukujen otsikot seuraavasti:</block></blockContainer>
        <blockContainer><block name="insertions"><i>lisätään</i> 15 luvussa mainittuun 16 luvusta johdettuun 17 lukuun uusi 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper">
        <chapter><num>7 luku</num><section><num>1 §</num></section></chapter>
        <chapter><num>8\u00A0a luku</num><section><num>1 §</num></section></chapter>
        <chapter><num>11 luku</num><section><num>1 §</num></section></chapter>
        <chapter><num>17 luku</num><section><num>1 §</num></section></chapter>
      </hcontainer></body>`,
    );
    const scope = enactedScope(finRange, sampleWork);
    expect(scope).toEqual([
      { chapter: '2', through: '4' },
      { chapter: '7' },
      { chapter: '8a' },
      { chapter: '10', through: '12' },
      { chapter: '15' },
      { chapter: '16' },
      { chapter: '17' },
    ]);
    // Chapter-order range: 2 <= 2c <= 4, while 1, 1a, 4a, 5, 9, 13 are excluded.
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '2c', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '2 c', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '3', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '4', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '1', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '1a', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '4a', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '5', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '9', section: '1' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '10a', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '13', section: '1' })).toBe(false);

    // Body replacement chapter inside range (2 c inside 2–4) is accepted.
    const rangeBody = parseAct(
      '/akn/fi/act/statute/2022/402/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> 2–4 luvut seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper">
        <chapter><num>2 c luku</num><section><num>1 §</num></section></chapter>
      </hcontainer></body>`,
    );
    expect(enactedScope(rangeBody, sampleWork)).toEqual([{ chapter: '2', through: '4' }]);

    // Swedish kap., kapitel, kapitlet, lists, and ranges.
    const sweRange = parseAct(
      '/akn/fi/act/statute/2022/403/swe@',
      `<preamble><formula name="enactingClause">
        <p>I enlighet med riksdagens beslut</p>
        <blockContainer><block name="repeals"><i>upphävs</i> 2–4 kap. 1 § och</block></blockContainer>
        <blockContainer><block name="substitutions"><i>ändras</i> 6 kapitel och 8 kapitlet som följer:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper">
        <chapter><num>6 kap.</num><section><num>1 §</num></section></chapter>
        <chapter><num>8 kap.</num><section><num>1 §</num></section></chapter>
      </hcontainer></body>`,
    );
    const sweScope = enactedScope(sweRange, sampleWork);
    expect(sweScope).toEqual([{ chapter: '2', through: '4' }, { chapter: '6' }, { chapter: '8' }]);
    expect(enactedScopeCovers(sweScope!, { chapter: '2c', section: '1' })).toBe(true);
    expect(enactedScopeCovers(sweScope!, { chapter: '1', section: '1' })).toBe(false);
  });
});

describe('#71: negative guards return undefined (preserve conflicting_effect)', () => {
  it('rejects missing, empty, or duplicate enacting clauses', () => {
    const missing = parseAct(
      '/akn/fi/act/statute/2022/501/fin@',
      `<body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const empty = parseAct(
      '/akn/fi/act/statute/2022/502/fin@',
      `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p></formula></preamble><body></body>`,
    );
    const duplicate = parseAct(
      '/akn/fi/act/statute/2022/503/fin@',
      `<preamble>
        <formula name="enactingClause"><blockContainer><block name="repeals"><i>kumotaan</i> 2 luvun 1 §</block></blockContainer></formula>
        <formula name="enactingClause"><blockContainer><block name="repeals"><i>kumotaan</i> 3 luvun 1 §</block></blockContainer></formula>
      </preamble><body></body>`,
    );
    expect(enactedScope(missing, sampleWork)).toBeUndefined();
    expect(enactedScope(empty, sampleWork)).toBeUndefined();
    expect(enactedScope(duplicate, sampleWork)).toBeUndefined();
  });

  it('rejects unnumbered chapter words and inverted chapter ranges while resolving chapterless section scopes (504–506)', () => {
    const chapterless = parseAct(
      '/akn/fi/act/statute/2022/504/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 1 §</block></blockContainer>
      </formula></preamble><body></body>`,
    );
    const leadingSection = parseAct(
      '/akn/fi/act/statute/2022/505/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 1 § ja 2 luvun 3 §</block></blockContainer>
      </formula></preamble><body></body>`,
    );
    const secondBlockChapterless = parseAct(
      '/akn/fi/act/statute/2022/506/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 2 luvun 1 §, sekä</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const unnumberedChapter = parseAct(
      '/akn/fi/act/statute/2022/507/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="insertions"><i>lisätään</i> 2 luvun 1 § ja uusi luku seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const invertedRange = parseAct(
      '/akn/fi/act/statute/2022/508/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 4–2 luvun määräykset</block></blockContainer>
      </formula></preamble><body></body>`,
    );
    const scope504 = enactedScope(chapterless, sampleWork);
    expect(scope504).toEqual([{ section: '1' }]);
    // Matches test 221: `kumotaan 1 §` covers 1:1 (and section 1 in any chapter) while ruling out other sections.
    expect(enactedScopeCovers(scope504!, { chapter: '1', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope504!, { chapter: '3', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope504!, { chapter: '1', section: '2' })).toBe(false);
    expect(enactedScopeCovers(scope504!, { section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope504!, { section: '2' })).toBe(false);

    const scope505 = enactedScope(leadingSection, sampleWork);
    expect(scope505).toEqual([{ section: '1' }, { chapter: '2', section: '3' }]);
    expect(enactedScopeCovers(scope505!, { chapter: '1', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope505!, { chapter: '2', section: '3' })).toBe(true);
    expect(enactedScopeCovers(scope505!, { chapter: '2', section: '4' })).toBe(false);

    const scope506 = enactedScope(secondBlockChapterless, sampleWork);
    expect(scope506).toEqual([{ chapter: '2', section: '1' }, { section: '1' }]);
    expect(enactedScopeCovers(scope506!, { chapter: '2', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope506!, { chapter: '5', section: '1' })).toBe(true);
    expect(enactedScopeCovers(scope506!, { chapter: '2', section: '2' })).toBe(false);

    expect(enactedScope(unnumberedChapter, sampleWork)).toBeUndefined();
    expect(enactedScope(invertedRange, sampleWork)).toBeUndefined();
  });

  it('rejects wrong <affectedDocument> (214), multi-statute clauses (203), and malformed historic tails (219)', () => {
    const wrongTarget = parseAct(
      '/akn/fi/act/statute/2022/214/fin@',
      `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 19 päivänä joulukuuta 2001 annetun lain (<affectedDocument href="/akn/fi/act/statute/2001/999">999/2001</affectedDocument>) 48 luvun 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>48 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const wrongUndated = parseAct(
      '/akn/fi/act/statute/2022/509/fin@',
      `<preamble><formula name="enactingClause"><p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer><block name="substitutions"><i>muutetaan</i> kilpailulain (<affectedDocument href="/akn/fi/act/statute/2011/948">948/2011</affectedDocument>) 2 luvun 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const multiStatute = parseAct(
      '/akn/fi/act/statute/2022/203/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 2 luvun 1 § ja kilpailulain 3 luvun 2 §, sekä</block></blockContainer>
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const multiStatuteAfterInlineHistoric = parseAct(
      '/akn/fi/act/statute/2022/510/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="insertions"><i>lisätään</i> 2 luvun 1 §:ään, sellaisena kuin se on laissa 563/1998, uusi 2 momentti ja kilpailulain (<affectedDocument href="/akn/fi/act/statute/2011/948">948/2011</affectedDocument>) 3 luvun 1 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>2 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    const malformedHistoric = parseAct(
      '/akn/fi/act/statute/2022/219/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="repeals"><i>kumotaan</i> 1 luvun 2 §, sellaisena kuin se on sekä 1 §</block></blockContainer>
      </formula></preamble><body></body>`,
    );
    expect(enactedScope(wrongTarget, sampleWork)).toBeUndefined();
    expect(enactedScope(wrongUndated, criminalCodeWork, 'Rikoslaki')).toBeUndefined();
    expect(enactedScope(multiStatute, sampleWork)).toBeUndefined();
    expect(enactedScope(multiStatuteAfterInlineHistoric, sampleWork)).toBeUndefined();
    expect(enactedScope(malformedHistoric, sampleWork)).toBeUndefined();
  });

  it('rejects unexpected body wrappers, non-chapter replacements, and chapters outside clause scope', () => {
    const duplicateWrapper = parseAct(
      '/akn/fi/act/statute/2022/216/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luku siihen myöhemmin tehtyine muutoksineen seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num></section></chapter></hcontainer>
        <hcontainer name="statuteProvisionsWrapper"><chapter><num>1 luku</num><section><num>1 §</num></section></chapter></hcontainer>
      </body>`,
    );
    const bareBodyChapter = parseAct(
      '/akn/fi/act/statute/2022/217/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luku siihen myöhemmin tehtyine muutoksineen seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num></section></chapter></hcontainer>
        <chapter><num>1 luku</num><section><num>1 §</num></section></chapter>
      </body>`,
    );
    const nonChapterReplacement = parseAct(
      '/akn/fi/act/statute/2022/511/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> 3 luku siihen myöhemmin tehtyine muutoksineen seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><section><num>1 §</num></section></hcontainer></body>`,
    );
    const bodyOutsideRange = parseAct(
      '/akn/fi/act/statute/2022/512/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> 2–4 luvut seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>5 luku</num><section><num>1 §</num></section></chapter></hcontainer></body>`,
    );
    expect(enactedScope(duplicateWrapper, sampleWork)).toBeUndefined();
    expect(enactedScope(bareBodyChapter, sampleWork)).toBeUndefined();
    expect(enactedScope(nonChapterReplacement, sampleWork)).toBeUndefined();
    expect(enactedScope(bodyOutsideRange, sampleWork)).toBeUndefined();
  });
});

describe('linear-time enacting-clause scanning', () => {
  const repealsTemplate = parseAct(
    '/akn/fi/act/statute/2022/900/fin@',
    `<preamble><formula name="enactingClause">
      <blockContainer><block name="repeals">placeholder</block></blockContainer>
    </formula></preamble><body></body>`,
  );
  const repealsTextNode = first(repealsTemplate, 'block')?.firstChild;
  if (!repealsTextNode) throw new Error('Expected text node inside repeals block.');

  const insertionsTemplate = parseAct(
    '/akn/fi/act/statute/2022/901/fin@',
    `<preamble><formula name="enactingClause">
      <blockContainer><block name="insertions">placeholder</block></blockContainer>
    </formula></preamble><body></body>`,
  );
  const insertionsTextNode = first(insertionsTemplate, 'block')?.firstChild;
  if (!insertionsTextNode) throw new Error('Expected text node inside insertions block.');

  const scanRepeals = (clauseText: string) => {
    repealsTextNode.nodeValue = clauseText;
    return enactedScope(repealsTemplate, sampleWork);
  };
  const scanInsertions = (clauseText: string) => {
    insertionsTextNode.nodeValue = clauseText;
    return enactedScope(insertionsTemplate, sampleWork);
  };

  it.each<[string, (n: number) => string, 'repeals' | 'insertions']>([
    [
      'long line ending in a break',
      (n) => `kumotaan 2 luvun ${'§1 x'.repeat(n / 4)}\ny`,
      'repeals',
    ],
    ['repeated CRLF line breaks', (n) => `kumotaan 2 luvun${'  \r\n'.repeat(n / 4)}1 §`, 'repeals'],
    [
      'repeated chapter numbers and commas without luku',
      (n) => `kumotaan ${'1, 2, '.repeat(n / 6)}x`,
      'repeals',
    ],
    [
      'repeated numeric ranges and suffixes',
      (n) => `kumotaan ${'1 a-'.repeat(n / 4)}2 luvun 1 §`,
      'repeals',
    ],
    ['repeated unclosed openers', (n) => `kumotaan ${'('.repeat(n)}1 luvun 1 §`, 'repeals'],
    [
      'repeated historical attributions without closure',
      (n) => `kumotaan 2 luvun 1 §, sellaisena kuin se on ${'laissa 1/2000, '.repeat(n / 15)}x`,
      'repeals',
    ],
    [
      'NBSP-padded chapter list',
      (n) => `kumotaan ${'1\u00A0a,\u00A0'.repeat(n / 5)}2 luvun 1 §`,
      'repeals',
    ],
    [
      'chapterless section list ending in a newline',
      (n) => `kumotaan ${'1 a, 2 b, '.repeat(n / 10)}3 §\ny`,
      'repeals',
    ],
    [
      'chapterless section ranges with repeated CRLF',
      (n) => `kumotaan 13–15 §${'  \r\n'.repeat(n / 4)}95 a–95 c §`,
      'repeals',
    ],
    [
      'repeated intra-section shift clauses without closure',
      (n) =>
        `lisätään 9 §:ään uusi 3 momentti${', jolloin nykyinen 3 momentti siirtyy 4 momentiksi'.repeat(n / 50)}`,
      'insertions',
    ],
    [
      'repeated unclosed shift openers',
      (n) => `lisätään 9 §:ään uusi 3 momentti${', jolloin '.repeat(n / 10)}x`,
      'insertions',
    ],
    [
      'repeated repeal-slot kumotun phrases',
      (n) => `lisätään lakiin ${'siitä lailla 915/2001 kumotun 1 §:n '.repeat(n / 36)}uusi 2 §`,
      'insertions',
    ],
    [
      'repeated Swedish som upphävts phrases',
      (n) => `fogas till lagen ${'en ny 1 § som upphävts genom lag '.repeat(n / 33)}x`,
      'insertions',
    ],
  ])(
    'scans %s in linear time',
    (_, make, op) => expectLinearScan(make, op === 'insertions' ? scanInsertions : scanRepeals),
    0,
  );
});

/** Captured verbatim preamble + body skeletons from Finlex Statute Book acts for #87. */
const capturedChapterlessActs = {
  // 57/2011 (fin) — chapterless section on 301/2004 with bare <section> body.
  '57/2011': parseAct(
    '/akn/fi/act/statute/2011/57/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>48 §</num><heading>Oleskeluluvan myöntäminen</heading></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 57/2011 (swe) — Swedish chapterless section on 301/2004 with bare <section> body.
  '57/2011-swe': parseAct(
    '/akn/fi/act/statute/2011/57/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="substitutions"><i>ändras</i> i utlänningslagen (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>48 §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 283/2007 (fin) — illative `annettuun ulkomaalaislakiin`, chapterless `uusi 152 a §`, <chapter> wrapper in body.
  '283/2007': parseAct(
    '/akn/fi/act/statute/2007/283/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="insertions"><i>lisätään</i> 30 päivänä huhtikuuta 2004 annettuun ulkomaalaislakiin (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) uusi 152 a § seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>9 luku</num><heading>Maasta poistaminen</heading><section><num>152 a §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 283/2007 (swe) — Swedish `till utlänningslagen av den 30 april 2004`, `en ny 152 a §`, <chapter> wrapper in body.
  '283/2007-swe': parseAct(
    '/akn/fi/act/statute/2007/283/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="insertions"><i>fogas</i> till utlänningslagen av den 30 april 2004 (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) en ny 152 a § som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <chapter><num>9 kap.</num><section><num>152 a §</num></section></chapter>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1339/2011 (fin) — amends amending act 886/2011 of 301/2004, bare <section> body.
  '1339/2011': parseAct(
    '/akn/fi/act/statute/2011/1339/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain muuttamisesta annetun lain (<affectedDocument href="/akn/fi/act/statute/2011/886">886/2011</affectedDocument>) 68 §:n 2 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>68 §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 1339/2011 (swe) — Swedish amendment to amending act 886/2011.
  '1339/2011-swe': parseAct(
    '/akn/fi/act/statute/2011/1339/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="substitutions"><i>ändras</i> i lagen om ändring av utlänningslagen (<affectedDocument href="/akn/fi/act/statute/2011/886">886/2011</affectedDocument>) 68 § 2 mom. som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>68 §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 896/2017 (fin) — negative control: amends commencement provision of 1214/2014, statuteTextWrapper body.
  '896/2017': parseAct(
    '/akn/fi/act/statute/2017/896/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> väylämaksulain muuttamisesta ja väliaikaisesta muuttamisesta annetun lain (<affectedDocument href="/akn/fi/act/statute/2014/1214">1214/2014</affectedDocument>) voimaantulosäännöksen 1 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteTextWrapper">
      <content><p>Tämä laki tulee voimaan 1 päivänä tammikuuta 2015.</p></content>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 686/2010 (fin) — chapterless sections + <crossHeading> siblings + intra-section subsection shift in 9 §.
  '686/2010': parseAct(
    '/akn/fi/act/statute/2010/686/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer>
        <block name="substitutions"><i>muutetaan</i> arvonlisäverolain (<affectedDocument href="/akn/fi/act/statute/1993/1501">1501/1993</affectedDocument>) 2 §:n 1 momentti, 80 §:n 2 ja 3 momentti, 94 §:n 1 momentin 12 kohta, 102 §:n 1 momentin 1 kohta, 102 a §:n 2 momentti, 122 §:n 1 momentin 1 kohta, 131 §:n 1 momentin 3 kohta, 133 §:n 4 momentti, 140 §:n 1 ja 2 momentti, 149 a §:n 5 momentin 4 kohta ja 209 b §:n 2 momentin 11 kohta,</block>
        <block name="substitutions-originals">sellaisina kuin ne ovat, 2 §:n 1 momentti, 102 §:n 1 momentin 1 kohta ja 131 §:n 1 momentin 3 kohta laissa 940/1999, 80 §:n 2 ja 3 momentti laissa 1486/1994, 94 §:n 1 momentin 12 kohta ja 122 §:n 1 momentin 1 kohta laissa 1359/2009, 102 a §:n 2 momentti laissa 605/2009, 133 §:n 4 momentti laissa 886/2009, 140 §:n 1 momentti laissa 1767/1995 ja 2 momentti laissa 1071/2002, 149 a §:n 5 momentin 4 kohta laissa 1301/2003 ja 209 b §:n 2 momentin 11 kohta laissa 325/2003, sekä</block>
      </blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> lakiin uusi 8 b ja 8 c § sekä niiden edelle uusi väliotsikko, 9 §:ään, sellaisena kuin se on laeissa 1486/1994 ja 886/2009, uusi 3 momentti, jolloin nykyinen 3 momentti siirtyy 4 momentiksi ja 122 §:ään, sellaisena kuin se on laissa 1359/2009, uusi 4 momentti, seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>2 §</num></section>
      <crossHeading eId="crossHeading">Päästöoikeuden ostajat</crossHeading>
      <section><num>8 b §</num></section>
      <crossHeading eId="crossHeading_2">Rakentamispalvelun ostajat</crossHeading>
      <section><num>8 c §</num></section>
      <section><num>9 §</num></section>
      <section><num>80 §</num></section>
      <section><num>94 §</num></section>
      <section><num>102 §</num></section>
      <section><num>102 a §</num></section>
      <section><num>122 §</num></section>
      <section><num>131 §</num></section>
      <section><num>133 §</num></section>
      <section><num>140 §</num></section>
      <section><num>149 a §</num></section>
      <section><num>209 b §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 686/2010 (swe) — Swedish `sådan den lyder`, `varvid det nuvarande 3 mom. blir 4 mom.`, <crossHeading>.
  '686/2010-swe': parseAct(
    '/akn/fi/act/statute/2010/686/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer>
        <block name="substitutions"><i>ändras</i> i mervärdesskattelagen (<affectedDocument href="/akn/fi/act/statute/1993/1501">1501/1993</affectedDocument>) 2 § 1 mom., 80 § 2 och 3 mom., 94 § 1 mom. 12 punkten, 102 § 1 mom. 1 punkten, 102 a § 2 mom., 122 § 1 mom. 1 punkten, 131 § 1 mom. 3 punkten, 133 § 4 mom., 140 § 1 och 2 mom., 149 a § 5 mom. 4 punkten och 209 b § 2 mom. 11 punkten,</block>
        <block name="substitutions-originals">sådana de lyder, 2 § 1 mom., 102 § 1 mom. 1 punkten och 131 § 1 mom. 3 punkten i lag 940/1999, 80 § 2 och 3 mom. i lag 1486/1994, 94 § 1 mom. 12 punkten och 122 § 1 mom. 1 punkten i lag 1359/2009, 102 a § 2 mom. i lag 605/2009, 133 § 4 mom. i lag 886/2009, 140 § 1 mom. i lag 1767/1995 och 2 mom. i lag 1071/2002, 149 a § 5 mom. 4 punkten i lag 1301/2003 och 209 b § 2 mom. 11 punkten i lag 325/2003, samt</block>
      </blockContainer>
      <blockContainer><block name="insertions"><i>fogas</i> till lagen nya 8 b och 8 c § samt en ny mellanrubrik före dem, till 9 §, sådan den lyder i lagarna 1486/1994 och 886/2009, ett nytt 3 mom., varvid det nuvarande 3 mom. blir 4 mom. och till 122 §, sådan den lyder i lag 1359/2009, ett nytt 4 mom. som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>2 §</num></section>
      <crossHeading eId="crossHeading">Köpare av utsläppsrätter</crossHeading>
      <section><num>8 b §</num></section>
      <crossHeading eId="crossHeading_2">Köpare av byggtjänster</crossHeading>
      <section><num>8 c §</num></section>
      <section><num>9 §</num></section>
      <section><num>80 §</num></section>
      <section><num>94 §</num></section>
      <section><num>102 §</num></section>
      <section><num>102 a §</num></section>
      <section><num>122 §</num></section>
      <section><num>131 §</num></section>
      <section><num>133 §</num></section>
      <section><num>140 §</num></section>
      <section><num>149 a §</num></section>
      <section><num>209 b §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 971/2002 (fin) — <part> wrappers, `lakiin uusi 12 a luku`, `kumotun 163 §:n tilalle uusi 163 §`.
  '971/2002': parseAct(
    '/akn/fi/act/statute/2002/971/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 30 päivänä joulukuuta 1993 annetun arvonlisäverolain (<affectedDocument href="/akn/fi/act/statute/1993/1501">1501/1993</affectedDocument>) 68 a § ja sen edellä oleva väliotsikko, sellaisena kuin ne ovat laissa 585/1997, sekä</block></blockContainer>
      <blockContainer><block name="insertions"><i>lisätään</i> lakiin uusi 12 a luku, lakiin siitä lailla 915/2001 kumotun 163 §:n tilalle uusi 163 § ja 165 §:ään, sellaisena kuin se on laissa 1486/1994, uusi 3 momentti seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <part><num>I OSA</num><heading>Palvelut</heading><section><num>68 a §</num></section><chapter><num>12 a luku</num><section><num>133 d §</num></section><section><num>133 e §</num></section></chapter></part>
      <part><num>II OSA</num><section><num>163 §</num></section><section><num>165 §</num></section></part>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 971/2002 (swe) — Swedish <part> wrappers, `ett nytt 12 a kap.`, `i stället för den 163 § som upphävts genom lag 915/2001`.
  '971/2002-swe': parseAct(
    '/akn/fi/act/statute/2002/971/swe@',
    `<preamble><formula name="enactingClause">
      <p>I enlighet med riksdagens beslut</p>
      <blockContainer><block name="substitutions"><i>ändras</i> i mervärdesskattelagen av den 30 december 1993 (<affectedDocument href="/akn/fi/act/statute/1993/1501">1501/1993</affectedDocument>) 68 a § och mellanrubriken före den, sådana de lyder i lag 585/1997, samt</block></blockContainer>
      <blockContainer><block name="insertions"><i>fogas</i> till lagen ett nytt 12 a kap., en ny 163 § i stället för den 163 § som upphävts genom lag 915/2001 samt till 165 §, sådan den lyder i lag 1486/1994, ett nytt 3 mom. som följer:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <part><num>I AVDELNINGEN</num><section><num>68 a §</num></section><chapter><num>12 a kap.</num><section><num>133 d §</num></section></chapter></part>
      <part><num>II AVDELNINGEN</num><section><num>163 §</num></section><section><num>165 §</num></section></part>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
  // 556/2023 (fin) — real annex-amending act on 729/2018 (must return undefined).
  '556/2023': parseAct(
    '/akn/fi/act/statute/2023/556/fin@',
    `<preamble><formula name="enactingClause">
      <p>Eduskunnan päätöksen mukaisesti</p>
      <blockContainer><block name="repeals"><i>kumotaan</i> tieliikennelain (<affectedDocument href="/akn/fi/act/statute/2018/729">729/2018</affectedDocument>) liitteen 3.8 kohta H14 ja H15, sellaisina kuin ne ovat laissa 1040/2020, sekä</block></blockContainer>
      <blockContainer><block name="substitutions"><i>muutetaan</i> 114 §:n 7 momentti ja liitteen 3.3 kohta C8, sellaisena kuin niistä on liitteen 3.3 kohta C8 laissa 1040/2020, seuraavasti:</block></blockContainer>
    </formula></preamble>
    <body><hcontainer name="statuteProvisionsWrapper">
      <section><num>114 §</num></section>
    </hcontainer><hcontainer name="entryIntoForceStart"/><hcontainer name="entryIntoForce"/><hcontainer name="conclusions"/></body>`,
  ),
};

describe('#87: chapterless section scopes, amending-act targets, and annex scope', () => {
  it('resolves captured 57/2011, 283/2007, 1339/2011, 686/2010, and 971/2002 (fin and swe)', () => {
    const scope57 = enactedScope(
      capturedChapterlessActs['57/2011'],
      aliensActWork,
      'Ulkomaalaislaki',
    );
    expect(scope57).toEqual([{ section: '48' }]);
    expect(enactedScopeCovers(scope57!, { chapter: '3', section: '17' })).toBe(false);
    expect(enactedScopeCovers(scope57!, { chapter: '4', section: '48' })).toBe(true);
    expect(enactedScopeCovers(scope57!, { section: '48' })).toBe(true);
    expect(enactedScopeCovers(scope57!, { section: '17' })).toBe(false);
    expect(enactedScopeCovers(scope57!, { annex: true })).toBe(false);

    const scope57Swe = enactedScope(
      capturedChapterlessActs['57/2011-swe'],
      aliensActWork,
      'Ulkomaalaislaki',
    );
    expect(scope57Swe).toEqual([{ section: '48' }]);

    const scope283 = enactedScope(
      capturedChapterlessActs['283/2007'],
      aliensActWork,
      'Ulkomaalaislaki',
    );
    expect(scope283).toEqual([{ section: '152a' }]);
    expect(enactedScopeCovers(scope283!, { chapter: '9', section: '153' })).toBe(false);
    expect(enactedScopeCovers(scope283!, { chapter: '9', section: '152a' })).toBe(true);
    expect(enactedScopeCovers(scope283!, { annex: true })).toBe(false);

    const scope283Swe = enactedScope(
      capturedChapterlessActs['283/2007-swe'],
      aliensActWork,
      'Ulkomaalaislaki',
    );
    expect(scope283Swe).toEqual([{ section: '152a' }]);

    const amending301 = new Set(['/akn/fi/act/statute/2011/886']);
    const scope1339 = enactedScope(
      capturedChapterlessActs['1339/2011'],
      aliensActWork,
      'Ulkomaalaislaki',
      amending301,
    );
    expect(scope1339).toEqual([{ section: '68' }]);
    expect(enactedScopeCovers(scope1339!, { chapter: '4', section: '33' })).toBe(false);
    expect(enactedScopeCovers(scope1339!, { chapter: '4', section: '68' })).toBe(true);
    expect(enactedScopeCovers(scope1339!, { annex: true })).toBe(false);

    const scope1339Swe = enactedScope(
      capturedChapterlessActs['1339/2011-swe'],
      aliensActWork,
      'Ulkomaalaislaki',
      amending301,
    );
    expect(scope1339Swe).toEqual([{ section: '68' }]);

    const scope686 = enactedScope(
      capturedChapterlessActs['686/2010'],
      vatActWork,
      'Arvonlisäverolaki',
    );
    expect(scope686).toEqual([
      { section: '2' },
      { section: '80' },
      { section: '94' },
      { section: '102' },
      { section: '102a' },
      { section: '122' },
      { section: '131' },
      { section: '133' },
      { section: '140' },
      { section: '149a' },
      { section: '209b' },
      { section: '8b' },
      { section: '8c' },
      { section: '9' },
    ]);
    expect(enactedScopeCovers(scope686!, { chapter: '2', section: '6' })).toBe(false);
    expect(enactedScopeCovers(scope686!, { chapter: '1', section: '9' })).toBe(true);
    expect(enactedScopeCovers(scope686!, { chapter: '1', section: '8b' })).toBe(true);
    expect(enactedScopeCovers(scope686!, { annex: true })).toBe(false);

    const scope686Swe = enactedScope(
      capturedChapterlessActs['686/2010-swe'],
      vatActWork,
      'Arvonlisäverolaki',
    );
    expect(scope686Swe).toEqual(scope686);

    const scope971 = enactedScope(
      capturedChapterlessActs['971/2002'],
      vatActWork,
      'Arvonlisäverolaki',
    );
    expect(scope971).toEqual([
      { section: '68a' },
      { chapter: '12a' },
      { section: '163' },
      { section: '165' },
    ]);
    expect(enactedScopeCovers(scope971!, { chapter: '4', section: '46' })).toBe(false);
    expect(enactedScopeCovers(scope971!, { chapter: '6', section: '68a' })).toBe(true);
    expect(enactedScopeCovers(scope971!, { chapter: '12a', section: '133d' })).toBe(true);
    expect(enactedScopeCovers(scope971!, { chapter: '16', section: '163' })).toBe(true);
    expect(enactedScopeCovers(scope971!, { annex: true })).toBe(false);

    const scope971Swe = enactedScope(
      capturedChapterlessActs['971/2002-swe'],
      vatActWork,
      'Arvonlisäverolaki',
    );
    expect(scope971Swe).toEqual(scope971);
  });

  it('resolves section lists, ranges (95 a–95 c, 13–15 §), subset originals (niistä ovat / av dem), and bare kumotun tilalle', () => {
    const finRanges = parseAct(
      '/akn/fi/act/statute/2007/358/fin@',
      `<preamble><formula name="enactingClause">
        <p>Eduskunnan päätöksen mukaisesti</p>
        <blockContainer>
          <block name="substitutions"><i>muutetaan</i> 30 päivänä huhtikuuta 2004 annetun ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 13–15 §, 57 §:n otsikko sekä 1 ja 2 momentti ja 58 ja 59 §,</block>
          <block name="substitutions-originals">sellaisina kuin niistä ovat 14 § laissa 380/2006 ja 58 § osaksi laissa 360/2007, sekä</block>
        </blockContainer>
        <blockContainer><block name="insertions"><i>lisätään</i> 3 §:ään, sellaisena kuin se on osaksi mainitussa laissa 380/2006, uusi 2 a ja 5 a kohta, lakiin uudet 95 a–95 c § ja kumotun 163 §:n tilalle uusi 163 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper">
        <section><num>3 §</num></section>
        <section><num>13 §</num></section>
        <section><num>14 a §</num></section>
        <section><num>15 §</num></section>
        <section><num>57 §</num></section>
        <section><num>58 §</num></section>
        <section><num>59 §</num></section>
        <section><num>95 a §</num></section>
        <section><num>95 b §</num></section>
        <section><num>95 c §</num></section>
        <section><num>163 §</num></section>
      </hcontainer></body>`,
    );
    const scope = enactedScope(finRanges, aliensActWork, 'Ulkomaalaislaki');
    expect(scope).toEqual([
      { section: '13', through: '15' },
      { section: '57' },
      { section: '58' },
      { section: '59' },
      { section: '3' },
      { section: '95a', through: '95c' },
      { section: '163' },
    ]);
    // Range boundaries: 13 <= 14a <= 15, 95a <= 95b <= 95c; outside values are excluded.
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '12' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '13' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '14a' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '15' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '2', section: '15a' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '6', section: '95' })).toBe(false);
    expect(enactedScopeCovers(scope!, { chapter: '6', section: '95a' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '6', section: '95b' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '6', section: '95c' })).toBe(true);
    expect(enactedScopeCovers(scope!, { chapter: '6', section: '95d' })).toBe(false);
    expect(enactedScopeCovers(scope!, { section: '163' })).toBe(true);
    expect(enactedScopeCovers(scope!, { section: '153' })).toBe(false);
    // Whole-chapter target cannot be ruled out by a chapterless section scope.
    expect(enactedScopeCovers(scope!, { chapter: '9' })).toBe(true);

    // Swedish subset originals (`av dem ... sådant det lyder`) + section range + linked repeal-slot.
    const sweRanges = parseAct(
      '/akn/fi/act/statute/2011/886/swe@',
      `<preamble><formula name="enactingClause">
        <p>I enlighet med riksdagens beslut</p>
        <blockContainer>
          <block name="substitutions"><i>ändras</i> i utlänningslagen (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 13–15 § och 68 §,</block>
          <block name="substitutions-originals">av dem 68 § sådan den lyder i lagarna 358/2007 och 516/2008, samt</block>
        </blockContainer>
        <blockContainer><block name="insertions"><i>fogas</i> till lagen nya 95 a–95 c § som följer:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper">
        <section><num>13 §</num></section>
        <section><num>68 §</num></section>
        <section><num>95 b §</num></section>
      </hcontainer></body>`,
    );
    expect(enactedScope(sweRanges, aliensActWork, 'Ulkomaalaislaki')).toEqual([
      { section: '13', through: '15' },
      { section: '68' },
      { section: '95a', through: '95c' },
    ]);

    // Repeal-slot attribution containing an `<affectedDocument>` stays classified as historic.
    const linkedRepealSlot = parseAct(
      '/akn/fi/act/statute/2022/870/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="insertions"><i>lisätään</i> arvonlisäverolakiin (<affectedDocument href="/akn/fi/act/statute/1993/1501">1501/1993</affectedDocument>) siitä lailla (<affectedDocument href="/akn/fi/act/statute/2001/915">915/2001</affectedDocument>) kumotun 163 §:n tilalle uusi 163 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><section><num>163 §</num></section></hcontainer></body>`,
    );
    expect(enactedScope(linkedRepealSlot, vatActWork, 'Arvonlisäverolaki')).toEqual([
      { section: '163' },
    ]);
  });

  it('tracks annex scope: rules out annexes only when clause names no liite/bilaga and body has no attachments', () => {
    // Clean chaptered act rules out annexes.
    const scope496 = enactedScope(capturedActs['496/1995'], criminalCodeWork, 'Rikoslaki');
    expect(enactedScopeCovers(scope496!, { annex: true })).toBe(false);

    // Clause naming both a section and `liite` (with body `<hcontainer name="attachments">`) keeps annex covered while ruling out unrelated sections.
    const sectionAndAnnexFin = parseAct(
      '/akn/fi/act/statute/2022/871/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § ja lain liite seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num></section></hcontainer>
        <hcontainer name="attachments"><hcontainer name="attachment"><content><p>Taulukko</p></content></hcontainer></hcontainer>
      </body>`,
    );
    const finAnnexScope = enactedScope(sectionAndAnnexFin, aliensActWork, 'Ulkomaalaislaki');
    expect(finAnnexScope).toEqual([{ section: '48' }, { annex: true }]);
    expect(enactedScopeCovers(finAnnexScope!, { annex: true })).toBe(true);
    expect(enactedScopeCovers(finAnnexScope!, { chapter: '3', section: '17' })).toBe(false);
    expect(enactedScopeCovers(finAnnexScope!, { chapter: '4', section: '48' })).toBe(true);

    // Swedish `bilaga 1` keeps annex covered while ruling out unrelated sections.
    const sectionAndAnnexSwe = parseAct(
      '/akn/fi/act/statute/2022/872/swe@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>ändras</i> i utlänningslagen (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § och bilaga 1 som följer:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num></section></hcontainer>
        <hcontainer name="attachments"><hcontainer name="attachment"><content><p>Tabell</p></content></hcontainer></hcontainer>
      </body>`,
    );
    const sweAnnexScope = enactedScope(sectionAndAnnexSwe, aliensActWork, 'Ulkomaalaislaki');
    expect(sweAnnexScope).toEqual([{ section: '48' }, { annex: true }]);
    expect(enactedScopeCovers(sweAnnexScope!, { annex: true })).toBe(true);
    expect(enactedScopeCovers(sweAnnexScope!, { chapter: '3', section: '17' })).toBe(false);

    // Body holding `<hcontainer name="attachments">`, `<hcontainer name="attachment">`, or `<attachments>` without clause mention returns undefined.
    const unmentionedAttachments = parseAct(
      '/akn/fi/act/statute/2022/873/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body>
        <hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num></section></hcontainer>
        <hcontainer name="attachments"><hcontainer name="attachment"><content><p>Taulukko</p></content></hcontainer></hcontainer>
      </body>`,
    );
    const unmentionedAttachmentElement = parseAct(
      '/akn/fi/act/statute/2022/874/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) 48 § seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="statuteProvisionsWrapper"><section><num>48 §</num></section></hcontainer></body>
      <attachments><attachment><content><p>Liite</p></content></attachment></attachments>`,
    );
    const annexOnlyClause = parseAct(
      '/akn/fi/act/statute/2022/875/fin@',
      `<preamble><formula name="enactingClause">
        <blockContainer><block name="substitutions"><i>muutetaan</i> ulkomaalaislain (<affectedDocument href="/akn/fi/act/statute/2004/301">301/2004</affectedDocument>) liite seuraavasti:</block></blockContainer>
      </formula></preamble>
      <body><hcontainer name="attachments"><hcontainer name="attachment"><content><p>Liite</p></content></hcontainer></hcontainer></body>`,
    );
    expect(enactedScope(unmentionedAttachments, aliensActWork, 'Ulkomaalaislaki')).toBeUndefined();
    expect(
      enactedScope(unmentionedAttachmentElement, aliensActWork, 'Ulkomaalaislaki'),
    ).toBeUndefined();
    expect(enactedScope(annexOnlyClause, aliensActWork, 'Ulkomaalaislaki')).toBeUndefined();
    expect(
      enactedScope(capturedChapterlessActs['556/2023'], roadTrafficWork, 'Tieliikennelaki'),
    ).toBeUndefined();
  });

  it('rejects 896/2017, commencement/transitional clauses, section renumbering, unapproved amendingActs, and body mismatches', () => {
    // 896/2017 stays undefined even when 1214/2014 is in amendingActs.
    expect(
      enactedScope(
        capturedChapterlessActs['896/2017'],
        fairwayDuesWork,
        'Väylämaksulaki',
        new Set(['/akn/fi/act/statute/2014/1214']),
      ),
    ).toBeUndefined();

    // 1339/2011 stays undefined when 886/2011 is absent from amendingActs.
    expect(
      enactedScope(capturedChapterlessActs['1339/2011'], aliensActWork, 'Ulkomaalaislaki'),
    ).toBeUndefined();
    expect(
      enactedScope(
        capturedChapterlessActs['1339/2011'],
        aliensActWork,
        'Ulkomaalaislaki',
        new Set(['/akn/fi/act/statute/2011/999']),
      ),
    ).toBeUndefined();

    const makeClause = (id: number, blockName: string, clause: string, bodyXml: string) =>
      parseAct(
        `/akn/fi/act/statute/2022/${id}/fin@`,
        `<preamble><formula name="enactingClause">
          <blockContainer><block name="${blockName}">${clause}</block></blockContainer>
        </formula></preamble><body>${bodyXml}</body>`,
      );
    const secBody = (num: string) =>
      `<hcontainer name="statuteProvisionsWrapper"><section><num>${num} §</num></section></hcontainer>`;

    // Commencement / transitional provisions mixed with a section.
    expect(
      enactedScope(
        makeClause(
          880,
          'substitutions',
          '<i>muutetaan</i> 68 § ja voimaantulosäännöksen 1 momentti seuraavasti:',
          secBody('68'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          881,
          'substitutions',
          '<i>ändras</i> 68 § och övergångsbestämmelsen som följer:',
          secBody('68'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();

    // Section and chapter renumbering (Finnish and Swedish), including mixed with a valid subsection shift.
    expect(
      enactedScope(
        makeClause(
          882,
          'insertions',
          '<i>lisätään</i> lakiin uusi 5 a §, jolloin nykyinen 5 § siirtyy 6 §:ksi seuraavasti:',
          secBody('5 a'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          883,
          'insertions',
          '<i>lisätään</i> 9 §:ään uusi 3 momentti, jolloin nykyinen 3 momentti siirtyy 4 momentiksi ja nykyinen 5 § siirtyy 6 §:ksi seuraavasti:',
          secBody('9'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          884,
          'insertions',
          '<i>fogas</i> till lagen en ny 5 a §, varvid den nuvarande 5 § blir 6 § som följer:',
          secBody('5 a'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          885,
          'substitutions',
          '<i>muutetaan</i> 5 § ja 6 § numeroidaan uudelleen seuraavasti:',
          secBody('5'),
        ),
        sampleWork,
      ),
    ).toBeUndefined();

    // Inverted section range, dangling number, multi-statute chapterless.
    expect(
      enactedScope(makeClause(886, 'repeals', '<i>kumotaan</i> 15–13 §', ''), sampleWork),
    ).toBeUndefined();
    expect(
      enactedScope(makeClause(887, 'repeals', '<i>kumotaan</i> 95 c–95 a §', ''), sampleWork),
    ).toBeUndefined();
    expect(
      enactedScope(makeClause(888, 'repeals', '<i>kumotaan</i> 48 § ja 49', ''), sampleWork),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(889, 'repeals', '<i>kumotaan</i> 48 § ja kilpailulain 49 §', ''),
        sampleWork,
      ),
    ).toBeUndefined();

    // Body mismatches: extra section inside chapter, section outside range, crossHeading-only body, empty <part>.
    expect(
      enactedScope(
        makeClause(
          890,
          'insertions',
          '<i>lisätään</i> lakiin uusi 152 a § seuraavasti:',
          `<hcontainer name="statuteProvisionsWrapper"><chapter><num>9 luku</num><section><num>152 a §</num></section><section><num>153 §</num></section></chapter></hcontainer>`,
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(891, 'substitutions', '<i>muutetaan</i> 13–15 § seuraavasti:', secBody('16')),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          892,
          'substitutions',
          '<i>muutetaan</i> 48 § seuraavasti:',
          `<hcontainer name="statuteProvisionsWrapper"><crossHeading>Otsikko</crossHeading></hcontainer>`,
        ),
        sampleWork,
      ),
    ).toBeUndefined();
    expect(
      enactedScope(
        makeClause(
          893,
          'substitutions',
          '<i>muutetaan</i> 48 § seuraavasti:',
          `<hcontainer name="statuteProvisionsWrapper"><part><num>I OSA</num><heading>Osa</heading></part></hcontainer>`,
        ),
        sampleWork,
      ),
    ).toBeUndefined();
  });
});
