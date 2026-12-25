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

  it('rejects chapterless clauses, leading chapterless §, unnumbered chapter words, and inverted ranges', () => {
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
    expect(enactedScope(chapterless, sampleWork)).toBeUndefined();
    expect(enactedScope(leadingSection, sampleWork)).toBeUndefined();
    expect(enactedScope(secondBlockChapterless, sampleWork)).toBeUndefined();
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
  const template = parseAct(
    '/akn/fi/act/statute/2022/900/fin@',
    `<preamble><formula name="enactingClause">
      <blockContainer><block name="repeals">placeholder</block></blockContainer>
    </formula></preamble><body></body>`,
  );
  const blockTextNode = first(template, 'block')?.firstChild;
  if (!blockTextNode) throw new Error('Expected text node inside enacting clause block.');

  const scanClause = (clauseText: string) => {
    blockTextNode.nodeValue = clauseText;
    return enactedScope(template, sampleWork);
  };

  it.each<[string, (n: number) => string]>([
    ['long line ending in a break', (n) => `kumotaan 2 luvun ${'§1 x'.repeat(n / 4)}\ny`],
    ['repeated CRLF line breaks', (n) => `kumotaan 2 luvun${'  \r\n'.repeat(n / 4)}1 §`],
    [
      'repeated chapter numbers and commas without luku',
      (n) => `kumotaan ${'1, 2, '.repeat(n / 6)}x`,
    ],
    ['repeated numeric ranges and suffixes', (n) => `kumotaan ${'1 a-'.repeat(n / 4)}2 luvun 1 §`],
    ['repeated unclosed openers', (n) => `kumotaan ${'('.repeat(n)}1 luvun 1 §`],
    [
      'repeated historical attributions without closure',
      (n) => `kumotaan 2 luvun 1 §, sellaisena kuin se on ${'laissa 1/2000, '.repeat(n / 15)}x`,
    ],
    ['NBSP-padded chapter list', (n) => `kumotaan ${'1\u00A0a,\u00A0'.repeat(n / 5)}2 luvun 1 §`],
  ])('scans %s in linear time', (_, make) => expectLinearScan(make, scanClause), 0);
});
