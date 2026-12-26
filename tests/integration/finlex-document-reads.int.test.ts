/**
 * @fileoverview Decision and government proposal read contracts over Finlex XML.
 * @module tests/integration/finlex-document-reads.int.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import {
  getGovernmentProposalTool,
  parseProposalChapterMarker,
  parseProposalSectionMarker,
} from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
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
import { expectLinearScan } from './scan-timing.js';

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
          `<judgmentBody><introduction><p><ref href="${future}/fin@latest">TSL 41 a § 1 mom 1 kohta</ref></p><p>TSL 7 luku 3 §</p><p><ref href="/akn/fi/act/statute-consolidated/1996/88">5 luku 1 ja 2 §</ref></p><p>RL 21 luku 1 §</p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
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
          `<judgmentBody><introduction>${texts.map((text) => `<p>${text}</p>`).join('')}</introduction><decision><p>Avgörande.</p></decision></judgmentBody>`,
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
          new Response(
            expression(
              uri,
              `<header><docNumber>${number}</docNumber></header><judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>`,
            ),
          ),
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
          `<judgmentBody><introduction><p><b>${text}</b></p><p>UK 10 §</p><p><ref href="${linked}">7 luku 3 §</ref></p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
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
            '<judgmentBody><introduction><p>PL 21 § 1 momentti</p><p>SK 731/1999 22 §</p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>',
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

  it('splits nested <br/> headnotes, resolves modern printed statute numbers locally, and excludes decision/proposal refs (#97, #101)', async () => {
    const kho202429 = '/akn/fi/doc/supreme-administrative-court-precedent/2024/29/fin@';
    const kko20195 = `${courtRoot}/2019/5/fin@`;
    const kho202422 = '/akn/fi/doc/supreme-administrative-court-precedent/2024/22/fin@';
    const kko202513 = `${courtRoot}/2025/13/fin@`;
    const extras = `${courtRoot}/2024/9701/fin@`;
    const sweHeadnote = `${courtRoot}/2024/9702/swe@`;

    http.route(
      {
        match: base + kho202429,
        respond: new Response(
          expression(
            kho202429,
            `<judgmentBody><introduction>
              <p><b>Metsästyslaki 9 §, 37 § 3 momentti, 41 § 1 momentti</b></p>
              <p><b>Luonnonsuojelulaki (1096/1996) 65 § ja 66 § 1 momentti</b></p>
              <p><b>Luontotyyppien sekä luonnonvaraisen eläimistön ja kasviston suojelusta annettu neuvoston direktiivi 92/43/ETY (luontodirektiivi) 6 artikla 3 kohta</b></p>
              <p><b>Unionin tuomioistuimen tuomio asiassa C-441/17, Euroopan komissio v. Puola, ECLI:EU:C:2018:255</b></p>
              <p><b>Ks. KHO 2020:31</b></p>
            </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2024-03-15"/>' },
          ),
        ),
      },
      {
        match: base + kko20195,
        respond: new Response(
          expression(
            kko20195,
            `<judgmentBody><introduction>
              <p>Käräjäoikeus oli hyväksynyt liian myöhään tehdyn tyytymättömyyden ilmoituksen.</p>
              <p>OK 25 luku 1 §<br/>OK 25 luku 9 §<br/>OK 31 luku 16 §</p>
            </introduction></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2019-01-25"/>' },
          ),
        ),
      },
      {
        match: base + kho202422,
        respond: new Response(
          expression(
            kho202422,
            `<judgmentBody><introduction>
              <p><b>Perustuslaki 21 §<br/> Hallintolaki 46 § 1 ja 3 momentti ja 49 § 2 ja 3 momentti</b></p>
              <p><b>Ks. KHO 2021:122 ja KHO 6.10.2015/2866</b></p>
            </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2024-02-26"/>' },
          ),
        ),
      },
      {
        match: base + kko202513,
        respond: new Response(
          expression(
            kko202513,
            `<judgmentBody><introduction>
              <p>Korkein oikeus katsoi, että yhtiöjärjestysmääräys oli osakeyhtiölain 3 luvun 6 §:n vastainen. Ks. <ref href="/akn/fi/judgment/supreme-court-precedent/2005/122">KKO:2005:122</ref> ja <ref href="/akn/fi/doc/government-proposal/2005/109">HE 109/2005 vp</ref>.</p>
              <p>OYL 3 luku 6 §</p>
            </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2025-01-23"/>' },
          ),
        ),
      },
      {
        match: base + extras,
        respond: new Response(
          expression(
            extras,
            `<judgmentBody><introduction>
              <p>Luonnonsuojelulaki (SSK 1096/1996) 65 §<br/>Laki porovahinkojen korvaamisesta (porovahinkolaki, 987/2011) 1 §<br/>Työsopimuslaki (26.1.2001/55) 7 luku 3 §<br/>Luonnonsuojelulaki (1096/1996) 1–3 §</p>
              <p>KHO 2020:167</p>
              <p>Se och jämför HFD 2023:62</p>
              <p>Metsästyslaki 13 § (653/2000)</p>
              <p>IsyysL 42 § 2 mom 2 kohta (11/2015)</p>
              <p>Euroopan ihmisoikeussopimus (SopS 19/1990) 6 §</p>
              <p>Sopimus (FördrS 77/1968) 1 §</p>
              <p>Neuvoston asetus (44/2001) 5 §</p>
              <p>Rikoslaki (39/1889) 1 §</p>
              <p>Tuleva laki (50/2030) 1 §</p>
              <p>SK 1096/1996 65 §</p>
            </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2024-05-01"/>' },
          ),
        ),
      },
      {
        match: base + sweHeadnote,
        respond: new Response(
          expression(
            sweHeadnote,
            `<judgmentBody><introduction>
              <p>SL 21 kap. 1 §<br/>RB 17 kap. 14 §<br/>GL 6 §<br/>ABL 3 kap. 6 §<br/>ArbetsavtalsL 7 kap. 3 §</p>
              <p>Se och jämför HFD 2023:62</p>
            </introduction><decision><p>Avgörande.</p></decision></judgmentBody>`,
            { work: '<FRBRdate name="dateIssued" date="2024-06-01"/>' },
          ),
        ),
      },
    );

    const run = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2024:29', 'KKO:2019:5', 'KHO:2024:22', 'KKO:2025:13', 'KKO:2024:9701'],
      sections: ['introduction'],
    });
    expectTextParity(run);
    const parsed = getDecisionTool.output.parse(run.structuredContent).decisions;

    // 1. KHO:2024:29: Luonnonsuojelulaki (1096/1996) gets url + provision_input; Metsästyslaki text only; EU/KHO excluded.
    expect(parsed[0]?.status === 'found' && parsed[0].cited_provisions).toEqual([
      { text: 'Metsästyslaki 9 §, 37 § 3 momentti, 41 § 1 momentti' },
      {
        text: 'Luonnonsuojelulaki (1096/1996) 65 § ja 66 § 1 momentti',
        url: `${base}/akn/fi/act/statute-consolidated/1996/1096/fin@latest`,
        provision_input: {
          statute: '1096/1996',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-03-15',
          provisions: [{ section: '65' }, { section: '66', subsection: 1 }],
        },
      },
    ]);

    // 2. KKO:2019:5: three separate OK rows on <br/>.
    expect(parsed[1]?.status === 'found' && parsed[1].cited_provisions).toEqual([
      {
        text: 'OK 25 luku 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/1734/4-000/fin@latest`,
        provision_input: {
          statute: '4-000/1734',
          collection: 'consolidated',
          language: 'fin',
          asof: '2019-01-25',
          provisions: [{ chapter: '25', section: '1' }],
        },
      },
      {
        text: 'OK 25 luku 9 §',
        url: `${base}/akn/fi/act/statute-consolidated/1734/4-000/fin@latest`,
        provision_input: {
          statute: '4-000/1734',
          collection: 'consolidated',
          language: 'fin',
          asof: '2019-01-25',
          provisions: [{ chapter: '25', section: '9' }],
        },
      },
      {
        text: 'OK 31 luku 16 §',
        url: `${base}/akn/fi/act/statute-consolidated/1734/4-000/fin@latest`,
        provision_input: {
          statute: '4-000/1734',
          collection: 'consolidated',
          language: 'fin',
          asof: '2019-01-25',
          provisions: [{ chapter: '31', section: '16' }],
        },
      },
    ]);

    // 3. KHO:2024:22: <br/> nested inside <b> splits into two rows; Perustuslaki resolved, Hallintolaki text-only.
    expect(parsed[2]?.status === 'found' && parsed[2].cited_provisions).toEqual([
      {
        text: 'Perustuslaki 21 §',
        url: `${base}/akn/fi/act/statute-consolidated/1999/731/fin@latest`,
        provision_input: {
          statute: '731/1999',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-02-26',
          provisions: [{ section: '21' }],
        },
      },
      { text: 'Hallintolaki 46 § 1 ja 3 momentti ja 49 § 2 ja 3 momentti' },
    ]);

    // 4. KKO:2025:13: KKO:2005:122 and HE 109/2005 vp refs excluded from cited_provisions, preserved in headnote.
    expect(parsed[3]?.status === 'found' && parsed[3].cited_provisions).toEqual([
      {
        text: 'OYL 3 luku 6 §',
        url: `${base}/akn/fi/act/statute-consolidated/2006/624/fin@latest`,
        provision_input: {
          statute: '624/2006',
          collection: 'consolidated',
          language: 'fin',
          asof: '2025-01-23',
          provisions: [{ chapter: '3', section: '6' }],
        },
      },
    ]);
    expect(parsed[3]?.status === 'found' && parsed[3].headnote).toContain('KKO:2005:122');

    // 5. Extras: SSK, (name, N/YYYY), dated (D.M.YYYY/N), range url-only, and all negative controls.
    expect(parsed[4]?.status === 'found' && parsed[4].cited_provisions).toEqual([
      {
        text: 'Luonnonsuojelulaki (SSK 1096/1996) 65 §',
        url: `${base}/akn/fi/act/statute-consolidated/1996/1096/fin@latest`,
        provision_input: {
          statute: '1096/1996',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-05-01',
          provisions: [{ section: '65' }],
        },
      },
      {
        text: 'Laki porovahinkojen korvaamisesta (porovahinkolaki, 987/2011) 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/2011/987/fin@latest`,
        provision_input: {
          statute: '987/2011',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-05-01',
          provisions: [{ section: '1' }],
        },
      },
      {
        text: 'Työsopimuslaki (26.1.2001/55) 7 luku 3 §',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-05-01',
          provisions: [{ chapter: '7', section: '3' }],
        },
      },
      {
        text: 'Luonnonsuojelulaki (1096/1996) 1–3 §',
        url: `${base}/akn/fi/act/statute-consolidated/1996/1096/fin@latest`,
      },
      { text: 'Metsästyslaki 13 § (653/2000)' },
      { text: 'IsyysL 42 § 2 mom 2 kohta (11/2015)' },
      { text: 'Euroopan ihmisoikeussopimus (SopS 19/1990) 6 §' },
      { text: 'Sopimus (FördrS 77/1968) 1 §' },
      { text: 'Neuvoston asetus (44/2001) 5 §' },
      { text: 'Rikoslaki (39/1889) 1 §' },
      {
        text: 'Tuleva laki (50/2030) 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/2030/50/fin@latest`,
      },
      {
        text: 'SK 1096/1996 65 §',
        url: `${base}/akn/fi/act/statute/1996/1096/fin@`,
      },
    ]);
    // Unlinked decision references stay in headnote, excluded from cited_provisions.
    expect(parsed[4]?.status === 'found' && parsed[4].headnote).toContain('KHO 2020:167');
    expect(parsed[4]?.status === 'found' && parsed[4].headnote).toContain(
      'Se och jämför HFD 2023:62',
    );

    // 6. Swedish curated aliases resolve offline in headnotes (#101) with zero statute requests.
    const sweRun = await runToolContract(getDecisionTool, {
      decisions: ['KKO:2024:9702'],
      language: 'swe',
      sections: ['introduction'],
    });
    expectTextParity(sweRun);
    const [sweDec] = getDecisionTool.output.parse(sweRun.structuredContent).decisions;
    expect(sweDec?.status === 'found' && sweDec.cited_provisions).toEqual([
      {
        text: 'SL 21 kap. 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/1889/39-001/swe@latest`,
        provision_input: {
          statute: '39-001/1889',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-06-01',
          provisions: [{ chapter: '21', section: '1' }],
        },
      },
      {
        text: 'RB 17 kap. 14 §',
        url: `${base}/akn/fi/act/statute-consolidated/1734/4-000/swe@latest`,
        provision_input: {
          statute: '4-000/1734',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-06-01',
          provisions: [{ chapter: '17', section: '14' }],
        },
      },
      {
        text: 'GL 6 §',
        url: `${base}/akn/fi/act/statute-consolidated/1999/731/swe@latest`,
        provision_input: {
          statute: '731/1999',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-06-01',
          provisions: [{ section: '6' }],
        },
      },
      {
        text: 'ABL 3 kap. 6 §',
        url: `${base}/akn/fi/act/statute-consolidated/2006/624/swe@latest`,
        provision_input: {
          statute: '624/2006',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-06-01',
          provisions: [{ chapter: '3', section: '6' }],
        },
      },
      {
        text: 'ArbetsavtalsL 7 kap. 3 §',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/swe@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'swe',
          asof: '2024-06-01',
          provisions: [{ chapter: '7', section: '3' }],
        },
      },
    ]);
    // Only the 6 decision requests were sent — zero statute requests.
    expect(http.calls).toHaveLength(6);
  });

  it('rejects contradictory aliases, EU nr prefixes, and non-Finlex prefixes in headnote linking while keeping legitimate Finnish acts (V2-F7)', async () => {
    const uri = `${courtRoot}/2024/9709/fin@`;
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          `<judgmentBody><introduction>
            <p>RL 55/2001 1 §<br/>TSL 731/1999 6 §<br/>Förordning (EG) nr 44/2001 1 §<br/>Asetus (EU) nr 650/2012 1 §<br/>Komission täytäntöönpanoasetus (EU) N:o 123/2014 1 §<br/>ÅFS 123/2015 1 §<br/>SFS 123/2015 1 §</p>
            <p>TSL 55/2001 7:3<br/>Työsopimuslaki 55/2001 7:3<br/>Laki EU-ympäristömerkistä 832/2014 1 §<br/>Valtioneuvoston asetus 713/2014 6 §<br/>Luonnonsuojelulaki (SSK 1096/1996) 61 § 3 momentti<br/>Ahvenanmaan itsehallintolaki (SSK 1144/1991) 19 § 3 mom ja 27 § 23 kohta</p>
          </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
          { work: '<FRBRdate name="dateIssued" date="2024-06-15"/>' },
        ),
      ),
    });

    const run = await runToolContract(getDecisionTool, {
      decisions: ['KKO:2024:9709'],
      sections: ['introduction'],
    });
    expectTextParity(run);
    const [dec] = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(dec?.status === 'found' && dec.cited_provisions).toEqual([
      { text: 'RL 55/2001 1 §' },
      { text: 'TSL 731/1999 6 §' },
      { text: 'Förordning (EG) nr 44/2001 1 §' },
      { text: 'Asetus (EU) nr 650/2012 1 §' },
      { text: 'Komission täytäntöönpanoasetus (EU) N:o 123/2014 1 §' },
      { text: 'ÅFS 123/2015 1 §' },
      { text: 'SFS 123/2015 1 §' },
      {
        text: 'TSL 55/2001 7:3',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [{ chapter: '7', section: '3' }],
        },
      },
      {
        text: 'Työsopimuslaki 55/2001 7:3',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [{ chapter: '7', section: '3' }],
        },
      },
      {
        text: 'Laki EU-ympäristömerkistä 832/2014 1 §',
        url: `${base}/akn/fi/act/statute-consolidated/2014/832/fin@latest`,
        provision_input: {
          statute: '832/2014',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [{ section: '1' }],
        },
      },
      {
        text: 'Valtioneuvoston asetus 713/2014 6 §',
        url: `${base}/akn/fi/act/statute-consolidated/2014/713/fin@latest`,
        provision_input: {
          statute: '713/2014',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [{ section: '6' }],
        },
      },
      {
        text: 'Luonnonsuojelulaki (SSK 1096/1996) 61 § 3 momentti',
        url: `${base}/akn/fi/act/statute-consolidated/1996/1096/fin@latest`,
        provision_input: {
          statute: '1096/1996',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [{ section: '61', subsection: 3 }],
        },
      },
      {
        text: 'Ahvenanmaan itsehallintolaki (SSK 1144/1991) 19 § 3 mom ja 27 § 23 kohta',
        url: `${base}/akn/fi/act/statute-consolidated/1991/1144/fin@latest`,
        provision_input: {
          statute: '1144/1991',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-15',
          provisions: [
            { section: '19', subsection: 3 },
            { section: '27', item: 23 },
          ],
        },
      },
    ]);
    expect(http.calls).toHaveLength(1);

    // Schema wording precision (V3-3 and V3-6).
    const decisionOut = JSON.stringify(
      z.toJSONSchema(getDecisionTool.output, { io: 'output', target: 'draft-2020-12' }),
    );
    expect(decisionOut).toContain('no decision text');
    expect(
      getDecisionTool.errors?.find((e) => e.reason === 'conflicting_decision_selectors')?.when,
    ).toContain('outline: true');

    const proposalOut = JSON.stringify(
      z.toJSONSchema(getGovernmentProposalTool.output, { io: 'output', target: 'draft-2020-12' }),
    );
    expect(proposalOut).toContain('matched provision rationale blocks');
  });
  it('keeps a search row usable as an exact selector on a legacy continuation', async () => {
    const slug = 'supreme-administrative-court-precedent';
    const legacy = '/akn/fi/judgment/supreme-administrative-court-precedent/1985/A-II-80/swe@';
    const xml = expression(
      legacy,
      '<header><docNumber>KHO:1985-A-II-80</docNumber></header><judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>',
    );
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

  // Grounded in live Finlex XML captures for MAO 2021 (H244, 19, H19) and KHO 2021 (H1696, H1157).
  const letterSeriesXml = {
    maoH244:
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRthis value="/akn/fi/judgment/market-court-decision/2021/H244/!main"/><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/H244"/><FRBRalias name="diaryNumber" value="20031/2020"/><FRBRdate date="2021-10-18" name="dateIssued"/><FRBRsubtype value="market-court-decision"/><FRBRnumber value="H244"/></FRBRWork><FRBRExpression><FRBRthis value="/akn/fi/judgment/market-court-decision/2021/H244/fin@/!main"/><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/H244/fin@"/><FRBRdate date="2021-10-18" name="dateIssued"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification><classification source="#organization_fi.finlex"><keyword dictionary="none" showAs="julkinen hankinta" value="julkinen_hankinta"/></classification></meta><header><p><docNumber>MAO:H244/2021</docNumber></p></header><judgmentBody><background><tblock><heading>Asian tausta</heading><p>Hankinta on jaettu kolmeen osa-alueeseen.</p></tblock></background></judgmentBody></judgment></akomaNtoso>',
    khoH1157:
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRthis value="/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/!main"/><FRBRuri value="/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157"/><FRBRalias name="ecli" value="ECLI:FI:KHO:2021:H1157"/><FRBRalias name="diaryNumber" value="924/2020"/><FRBRalias name="archivalRecord" value="H1157"/><FRBRdate date="2021-04-07" name="dateIssued"/><FRBRsubtype value="supreme-administrative-court-decision-summary"/><FRBRnumber value="H1157"/></FRBRWork><FRBRExpression><FRBRthis value="/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/fin@/!main"/><FRBRuri value="/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/fin@"/><FRBRdate date="2021-04-07" name="dateIssued"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification></meta><header><p><docNumber>KHO 7.4.2021/H1157</docNumber></p></header><judgmentBody><introduction><p>Ulkomaalaisasia.</p></introduction></judgmentBody></judgment></akomaNtoso>',
    khoH1696:
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRthis value="/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696/!main"/><FRBRuri value="/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696"/><FRBRalias name="ecli" value="ECLI:FI:KHO:2021:H1696"/><FRBRalias name="diaryNumber" value="20523/2020"/><FRBRalias name="archivalRecord" value="H1696"/><FRBRdate date="2021-05-21" name="dateIssued"/><FRBRsubtype value="supreme-administrative-court-other-decision"/><FRBRnumber value="H1696"/></FRBRWork><FRBRExpression><FRBRthis value="/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696/fin@/!main"/><FRBRuri value="/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696/fin@"/><FRBRdate date="2021-05-21" name="dateIssued"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification></meta><header><p><docNumber>KHO 21.5.2021/H1696</docNumber></p></header><judgmentBody><introduction><p><b>Asia</b> Julkista hankintaa koskeva valituslupahakemus ja valitus</p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody></judgment></akomaNtoso>',
    mao19:
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/19"/><FRBRalias name="diaryNumber" value="2020/198"/><FRBRdate date="2021-01-19" name="dateIssued"/><FRBRnumber value="19"/></FRBRWork><FRBRExpression><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/19/fin@"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification></meta><header><p><docNumber>MAO:19/21</docNumber></p></header><judgmentBody><decision><p>Turvaamistoimi.</p></decision></judgmentBody></judgment></akomaNtoso>',
    maoH19:
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/H19"/><FRBRalias name="diaryNumber" value="20024/2020"/><FRBRdate date="2021-02-16" name="dateIssued"/><FRBRnumber value="H19"/></FRBRWork><FRBRExpression><FRBRuri value="/akn/fi/judgment/market-court-decision/2021/H19/fin@"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification></meta><header><p><docNumber>MAO:H19/2021</docNumber></p></header><judgmentBody><decision><p>Julkinen hankinta.</p></decision></judgmentBody></judgment></akomaNtoso>',
  } as const;

  it('lists, continues, and reads letter-series decisions without altering their numbers', async () => {
    const slug = 'supreme-administrative-court-decision-summary';
    const archive = `/akn/fi/judgment/${slug}/2021`;
    const market = '/akn/fi/judgment/market-court-decision/2021';
    const record = (uri: string, number: string) =>
      expression(uri, `<header><docNumber>${number}</docNumber></header>`);
    const rows = [
      [`${archive}/370/fin@`, 'KHO 2.3.2021/370'],
      [`${archive}/H125/fin@`, 'KHO 9.2.2021/H125'],
      [`${archive}/H814/fin@`, 'KHO 4.6.2021/H814'],
    ] as const;
    const after = [`${archive}/H1124/fin@`, 'KHO 1.7.2021/H1124'] as const;
    const reads = [
      [`${market}/H244/fin@`, 'MAO:H244/2021', letterSeriesXml.maoH244],
      [`${archive}/H1157/fin@`, 'KHO 7.4.2021/H1157', letterSeriesXml.khoH1157],
      [
        '/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696/fin@',
        'KHO 21.5.2021/H1696',
        letterSeriesXml.khoH1696,
      ],
      [`${market}/19/fin@`, 'MAO:19/21', letterSeriesXml.mao19],
      [`${market}/H19/fin@`, 'MAO:H19/2021', letterSeriesXml.maoH19],
    ] as const;
    const missing = `${base}/akn/fi/doc/market-court-decision/2021/H999999/fin@`;
    const query = 'limit=3&langAndVersion=fin%40&sortBy=number&startYear=2021&endYear=2021';
    const collection = `${base}/akn/fi/doc/${slug}`;
    const continued = `${query}&lastSeen=${encodeURIComponent(rows[2][0])}`;
    const transport = (uri: string) => base + uri.replace('/judgment/', '/doc/');
    http.route(
      {
        match: `${collection}/list?${query}`,
        respond: Response.json(rows.map(([uri]) => ({ akn_uri: base + uri }))),
      },
      {
        match: `${collection}?${query}`,
        respond: page(record(...rows[2]), record(...rows[0]), record(...rows[1])),
      },
      { match: `${collection}/list?${continued}`, respond: Response.json([{ akn_uri: after[0] }]) },
      { match: `${collection}?${continued}`, respond: page(record(...after)) },
      ...reads.map(([uri, , xml]) => ({
        match: transport(uri),
        respond: new Response(xml),
      })),
      { match: missing, respond: new Response(null, { status: 404 }) },
    );
    const args = {
      court: 'KHO',
      type: 'summary_archive',
      start_year: 2021,
      end_year: 2021,
      limit: 3,
    } as const;
    const search = await runToolContract(searchDecisionsTool, args);
    expectTextParity(search);
    const { items, next_cursor } = searchDecisionsTool.output.parse(search.structuredContent);
    expect(items.map(({ uri, number }) => [uri, number])).toEqual(rows);
    expect(next_cursor).toEqual(expect.any(String));
    const continuation = await runToolContract(searchDecisionsTool, {
      ...args,
      cursor: next_cursor,
    });
    expectTextParity(continuation);
    const second = searchDecisionsTool.output.parse(continuation.structuredContent);
    expect(second.items.map(({ uri, number }) => [uri, number])).toEqual([after]);
    expect(second.next_cursor).toBeUndefined();
    const listed = items[1];
    if (!listed) throw new Error('Expected a listed letter-series decision');

    const read = await runToolContract(getDecisionTool, {
      decisions: [
        listed.uri,
        listed.number,
        'MAO:H244/2021',
        `${base}${market}/H244/fin@`,
        'KHO 7.4.2021/H1157',
        `${base}${reads[2][0]}`,
        'MAO:19/21',
        'MAO:H19/2021',
        'MAO:H999999/2021',
      ],
    });
    expectTextParity(read);
    const found = (uri: string, number: string, collection: string) => ({
      status: 'found',
      uri,
      number,
      collection,
    });
    expect(read.structuredContent).toMatchObject({
      decisions: [
        found(...rows[1], 'summary_archive'),
        found(...rows[1], 'summary_archive'),
        found(reads[0][0], reads[0][1], 'decision'),
        found(reads[0][0], reads[0][1], 'decision'),
        found(reads[1][0], reads[1][1], 'summary_archive'),
        found(reads[2][0], reads[2][1], 'other_decision'),
        found(reads[3][0], reads[3][1], 'decision'),
        found(reads[4][0], reads[4][1], 'decision'),
        { status: 'not_found', stage: 'lookup' },
      ],
    });
    const requested = new Set(http.calls.slice(4).map(({ request }) => request.url));
    expect(requested).toEqual(new Set([...reads.map(([uri]) => transport(uri)), missing]));

    const calls = http.calls.length;
    const malformed = await runToolContract(getDecisionTool, {
      decisions: ['MAO:H/2021', 'MAO:HH244/2021', `${base}${market}/h244/fin@`],
    });
    expectTextParity(malformed);
    expect(malformed.structuredContent).toMatchObject({
      decisions: Array.from({ length: 3 }, () => ({ status: 'not_found', stage: 'parse' })),
    });
    for (const number of ['h244', 'HH244', 'H', '244H']) {
      const structured = await runToolContract(getDecisionTool, {
        decisions: [{ court: 'MAO', year: 2021, number }],
      });
      expect(structured.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
    }
    expect(http.calls).toHaveLength(calls);
  });

  it('characterizes existing structured decision number forms and invalid rejections with zero Finlex requests', async () => {
    const cases = [
      [
        { court: 'KKO' as const, year: 2024, number: '12' },
        '/akn/fi/judgment/supreme-court-precedent/2024/12/fin@',
        'KKO:2024:12',
        'precedent',
      ],
      [
        { court: 'KKO' as const, year: 1975, number: 'I-1' },
        '/akn/fi/judgment/supreme-court-precedent/1975/I-1/fin@',
        'KKO 1975 I 1',
        'precedent',
      ],
      [
        { court: 'KKO' as const, year: 1981, number: 'II-81' },
        '/akn/fi/judgment/supreme-court-precedent/1981/II-81/fin@',
        'KKO:1981-II-81',
        'precedent',
      ],
      [
        { court: 'KHO' as const, year: 1985, number: 'A-II-80' },
        '/akn/fi/judgment/supreme-administrative-court-precedent/1985/A-II-80/fin@',
        'KHO:1985-A-II-80',
        'precedent',
      ],
    ] as const;
    for (const [, uri, docNumber] of cases) {
      http.route({
        match: base + uri.replace('/judgment/', '/doc/'),
        respond: new Response(
          expression(
            uri,
            `<header><docNumber>${docNumber}</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
          ),
        ),
      });
    }
    const valid = await runToolContract(getDecisionTool, {
      decisions: cases.map(([selector]) => selector),
    });
    expectTextParity(valid);
    expect(getDecisionTool.output.parse(valid.structuredContent).decisions).toMatchObject(
      cases.map(([selector, uri, number, collection]) => ({
        status: 'found',
        selector,
        uri,
        number,
        collection,
      })),
    );
    expect(http.calls).toHaveLength(cases.length);

    for (const number of ['h244', 'HH244', 'H', '244H', 'H244a', 'AB-1', 'H 244']) {
      const rejected = await runToolContract(getDecisionTool, {
        decisions: [{ court: 'MAO', year: 2021, number }],
      });
      expect(rejected).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
      });
      expect(JSON.stringify(rejected.content)).toContain('number');
    }
    expect(http.calls).toHaveLength(cases.length);
  });

  it('reads letter-prefixed decisions via structured selectors without mismatch notices and keeps 19 distinct from H19', async () => {
    const fixtures = [
      {
        selector: { court: 'MAO' as const, year: 2021, number: 'H244' },
        uri: '/akn/fi/judgment/market-court-decision/2021/H244/fin@',
        collection: 'decision',
        docNumber: 'MAO:H244/2021',
        xml: letterSeriesXml.maoH244,
        date: '2021-10-18',
        diary_number: '20031/2020',
      },
      {
        selector: {
          court: 'KHO' as const,
          type: 'other_decision' as const,
          year: 2021,
          number: 'H1696',
        },
        uri: '/akn/fi/judgment/supreme-administrative-court-other-decision/2021/H1696/fin@',
        collection: 'other_decision',
        docNumber: 'KHO 21.5.2021/H1696',
        xml: letterSeriesXml.khoH1696,
        date: '2021-05-21',
        ecli: 'ECLI:FI:KHO:2021:H1696',
        diary_number: '20523/2020',
      },
      {
        selector: {
          court: 'KHO' as const,
          type: 'summary_archive' as const,
          year: 2021,
          number: 'H1157',
        },
        uri: '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/fin@',
        collection: 'summary_archive',
        docNumber: 'KHO 7.4.2021/H1157',
        xml: letterSeriesXml.khoH1157,
        date: '2021-04-07',
        ecli: 'ECLI:FI:KHO:2021:H1157',
        diary_number: '924/2020',
      },
      {
        selector: { court: 'MAO' as const, year: 2021, number: '19' },
        uri: '/akn/fi/judgment/market-court-decision/2021/19/fin@',
        collection: 'decision',
        docNumber: 'MAO:19/21',
        xml: letterSeriesXml.mao19,
        date: '2021-01-19',
        diary_number: '2020/198',
      },
      {
        selector: { court: 'MAO' as const, year: 2021, number: 'H19' },
        uri: '/akn/fi/judgment/market-court-decision/2021/H19/fin@',
        collection: 'decision',
        docNumber: 'MAO:H19/2021',
        xml: letterSeriesXml.maoH19,
        date: '2021-02-16',
        diary_number: '20024/2020',
      },
    ];
    const missing = `${base}/akn/fi/doc/market-court-decision/2021/H999999/fin@`;
    const sweRoutes = fixtures.map(({ uri, docNumber }) => {
      const sweUri = uri.replace('/fin@', '/swe@');
      return {
        uri: sweUri,
        transport: base + sweUri.replace('/judgment/', '/doc/'),
        xml: expression(
          sweUri,
          `<header><docNumber>${docNumber}</docNumber></header><judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>`,
        ),
      };
    });
    http.route(
      ...fixtures.map(({ uri, xml }) => ({
        match: base + uri.replace('/judgment/', '/doc/'),
        respond: new Response(xml),
      })),
      ...sweRoutes.map(({ transport, xml }) => ({
        match: transport,
        respond: new Response(xml),
      })),
      { match: missing, respond: new Response(null, { status: 404 }) },
    );

    const run = await runToolContract(getDecisionTool, {
      decisions: [
        ...fixtures.map(({ selector }) => selector),
        { court: 'MAO', year: 2021, number: 'H999999' },
      ],
    });
    expectTextParity(run);
    const parsed = getDecisionTool.output.parse(run.structuredContent);
    for (const [index, fixture] of fixtures.entries()) {
      const row = parsed.decisions[index];
      expect(row).toMatchObject({
        status: 'found',
        selector: fixture.selector,
        uri: fixture.uri,
        number: fixture.docNumber,
        collection: fixture.collection,
        date: fixture.date,
        diary_number: fixture.diary_number,
        ...(fixture.ecli ? { ecli: fixture.ecli } : {}),
      });
      expect(row?.status === 'found' ? row.notice : 'unexpected').toBeUndefined();
    }
    expect(parsed.decisions[5]).toMatchObject({
      status: 'not_found',
      found: false,
      stage: 'lookup',
      selector: { court: 'MAO', year: 2021, number: 'H999999' },
    });

    // Exercise uncached structured fetches (swe@) to verify exact distinct transport URLs (including 19 vs H19).
    const beforeSwe = http.calls.length;
    const sweRun = await runToolContract(getDecisionTool, {
      decisions: fixtures.map(({ selector }) => selector),
      language: 'swe',
    });
    expectTextParity(sweRun);
    const sweParsed = getDecisionTool.output.parse(sweRun.structuredContent);
    expect(
      sweParsed.decisions.map((row) =>
        row.status === 'found' ? { uri: row.uri, notice: row.notice } : null,
      ),
    ).toEqual(sweRoutes.map(({ uri }) => ({ uri, notice: undefined })));
    expect(http.calls.slice(beforeSwe).map(({ request }) => request.url)).toEqual(
      sweRoutes.map(({ transport }) => transport),
    );

    // Overflow past the batch cap preserves structured letter-prefixed selectors in deferred.
    const beforeOverflow = http.calls.length;
    const overflow = await runToolContract(getDecisionTool, {
      decisions: Array.from({ length: 11 }, () => ({
        court: 'MAO' as const,
        year: 2021,
        number: 'H244',
      })),
    });
    expectTextParity(overflow);
    expect(getDecisionTool.output.parse(overflow.structuredContent)).toMatchObject({
      deferred: [{ court: 'MAO', year: 2021, number: 'H244' }],
    });
    // Cached H244 expression is reused with zero additional upstream fetches.
    expect(http.calls).toHaveLength(beforeOverflow);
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
      </introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>`,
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

  it('reports published decision number mismatches, preserves historical notices, and ignores exact URIs or missing docNumber', async () => {
    const kko275 = '/akn/fi/judgment/supreme-court-other-decision/2023/275/fin@';
    const kko24 = '/akn/fi/judgment/supreme-court-other-decision/2026/24/fin@';
    const kko16 = '/akn/fi/judgment/supreme-court-other-decision/2024/16/fin@';
    const kko1974 = '/akn/fi/judgment/supreme-court-precedent/1974/II-7/fin@';
    const noDocNum = '/akn/fi/judgment/supreme-court-other-decision/2024/992/fin@';
    const mao19 = '/akn/fi/judgment/market-court-decision/2021/19/fin@';
    const kho1960 = '/akn/fi/judgment/supreme-administrative-court-precedent/1960/I-2/fin@';
    const kko2024Swe = '/akn/fi/judgment/supreme-court-precedent/2024/12/swe@';
    http.route(
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2023/275/fin@`,
        respond: new Response(
          expression(
            kko275,
            '<header><docNumber>KKO 275/2026</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2026/24/fin@`,
        respond: new Response(
          expression(
            kko24,
            '<header><docNumber>KKO 1068 6086/2026</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2024/16/fin@`,
        respond: new Response(
          expression(
            kko16,
            '<header><docNumber>KKO 16/2024</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/1974/II-7/fin@`,
        respond: new Response(
          expression(
            kko1974,
            '<header><docNumber>KKO 1975 II 7</docNumber></header><judgmentBody><introduction><p>Tiivistelmä.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2024/992/fin@`,
        respond: new Response(
          expression(
            noDocNum,
            '<judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/market-court-decision/2021/19/fin@`,
        respond: new Response(
          expression(
            mao19,
            '<header><docNumber>MAO:19/21</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-precedent/1960/I-2/fin@`,
        respond: new Response(
          expression(
            kho1960,
            '<header><docNumber>KHO:1960-I-2</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/12/swe@`,
        respond: new Response(
          expression(
            kko2024Swe,
            '<header><docNumber>HD:2024:12</docNumber></header><judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2026/275/fin@`,
        respond: new Response(null, { status: 404 }),
      },
    );

    const run = await runToolContract(getDecisionTool, {
      decisions: [
        'KKO 275/2023',
        'HD 275/2023',
        `${base}/akn/fi/doc/supreme-court-other-decision/2023/275/fin@`,
        'KKO 24/2026',
        'KKO 275/2026',
        'KKO 1068 6086/2026',
        'KKO 16/2024',
        'HD 16/2024',
        'KKO 1974 II 7',
        'KKO 992/2024',
      ],
    });
    expectTextParity(run);
    const items = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(items[0]).toMatchObject({
      status: 'found',
      number: 'KKO 275/2026',
      notice: expect.stringContaining('KKO 275/2026'),
    });
    expect(items[1]).toMatchObject({
      status: 'found',
      number: 'KKO 275/2026',
      notice: expect.stringContaining('KKO 275/2026'),
    });
    // Exact URI bypasses written-citation mismatch notice.
    expect(items[2]?.status === 'found' ? items[2].notice : 'unexpected').toBeUndefined();
    expect(items[3]).toMatchObject({
      status: 'found',
      number: 'KKO 1068 6086/2026',
      notice: expect.stringContaining('KKO 1068 6086/2026'),
    });
    expect(items[4]).toMatchObject({ status: 'not_found', found: false, stage: 'lookup' });
    expect(items[5]).toMatchObject({ status: 'not_found', found: false, stage: 'parse' });
    expect(items[6]?.status === 'found' ? items[6].notice : 'unexpected').toBeUndefined();
    expect(items[7]?.status === 'found' ? items[7].notice : 'unexpected').toBeUndefined();
    // Pre-1980 summary with mismatch preserves both notices.
    expect(items[8]).toMatchObject({
      status: 'found',
      notice: expect.stringContaining('KKO 1975 II 7'),
    });
    expect(items[8]).toMatchObject({
      status: 'found',
      notice: expect.stringContaining('short summary'),
    });
    expect(items[9]?.status === 'found' ? items[9].notice : 'unexpected').toBeUndefined();

    const aliasRun = await runToolContract(getDecisionTool, {
      decisions: ['MAO:19/2021', 'KHO 1960 I 2'],
    });
    expectTextParity(aliasRun);
    for (const row of getDecisionTool.output.parse(aliasRun.structuredContent).decisions) {
      expect(row.status).toBe('found');
      expect(row.status === 'found' ? row.notice : 'unexpected').toBeUndefined();
    }

    const sweRun = await runToolContract(getDecisionTool, {
      decisions: ['KKO:2024:12'],
      language: 'swe',
    });
    expectTextParity(sweRun);
    const [sweRow] = getDecisionTool.output.parse(sweRun.structuredContent).decisions;
    expect(sweRow?.status).toBe('found');
    expect(sweRow?.status === 'found' ? sweRow.notice : 'unexpected').toBeUndefined();
  });

  it('rejects impossible archive dates with zero requests, notices wrong valid dates, and deduplicates concurrent batch fetches', async () => {
    const h1158 = '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1158/fin@';
    const h1158Swe =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1158/swe@';
    const dedupKko = '/akn/fi/judgment/supreme-court-precedent/2024/889/fin@';
    const num1946 = '/akn/fi/judgment/supreme-administrative-court-decision-summary/1946/2489/fin@';
    const sparse2018 =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2018/19/fin@';
    http.route(
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H1158/fin@`,
        respond: () =>
          new Response(
            expression(h1158, '<header><docNumber>KHO 7.4.2021/H1158</docNumber></header>', {
              work: '<FRBRdate name="dateIssued" date="2021-04-07"/>',
            }),
          ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H1158/swe@`,
        respond: () =>
          new Response(
            expression(h1158Swe, '<header><docNumber>HFD 7.4.2021/H1158</docNumber></header>', {
              work: '<FRBRdate name="dateIssued" date="2021-04-07"/>',
            }),
          ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/889/fin@`,
        respond: () =>
          new Response(
            expression(
              dedupKko,
              '<header><docNumber>KKO:2024:889</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
            ),
          ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/1946/2489/fin@`,
        respond: () =>
          new Response(
            expression(num1946, '<header><docNumber>KHO 1.10.1946/2489</docNumber></header>', {
              work: '<FRBRdate name="dateIssued" date="1946-10-01"/>',
            }),
          ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2018/19/fin@`,
        respond: () =>
          new Response(
            expression(sparse2018, '<judgmentBody/>', {
              work: '<FRBRdate name="dateIssued" date="2018-01-19"/>',
            }),
          ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2020/H1157/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2000/1/fin@`,
        respond: new Response(null, { status: 404 }),
      },
    );

    const invalid = await runToolContract(getDecisionTool, {
      decisions: [
        'KHO 31.2.2021/H1157',
        'HFD 31.2.2021/H1157',
        'KHO 29.2.2021/H1157',
        'KHO 31.4.2021/H1157',
        'KHO 29.2.1900/1',
      ],
    });
    expectTextParity(invalid);
    expect(http.calls).toHaveLength(0);
    expect(getDecisionTool.output.parse(invalid.structuredContent).decisions).toMatchObject(
      Array.from({ length: 5 }, () => ({ status: 'not_found', found: false, stage: 'parse' })),
    );

    // Concurrent identical expression paths fetch once while preserving per-item notices and order.
    const dedup = await runToolContract(getDecisionTool, {
      decisions: [
        'KHO 1.1.2021/H1158',
        'KHO 07.04.2021/H1158',
        'HFD 7.4.2021/H1158',
        'KKO:2024:889',
        'KKO 2024:889',
        `${base}${dedupKko}`,
        'KHO 2.10.1946/2489',
        'KHO 1.10.1946/2489',
        'KHO 20.1.2018/19',
        'KHO 19.1.2018/19',
      ],
    });
    expectTextParity(dedup);
    const dedupItems = getDecisionTool.output.parse(dedup.structuredContent).decisions;
    expect(dedupItems[0]).toMatchObject({
      status: 'found',
      selector: 'KHO 1.1.2021/H1158',
      notice: expect.stringContaining('KHO 7.4.2021/H1158'),
    });
    expect(dedupItems[1]?.status === 'found' ? dedupItems[1].notice : 'unexpected').toBeUndefined();
    expect(dedupItems[2]?.status === 'found' ? dedupItems[2].notice : 'unexpected').toBeUndefined();
    for (const index of [3, 4, 5, 7, 9]) {
      expect(dedupItems[index]?.status).toBe('found');
      expect(
        dedupItems[index]?.status === 'found' ? dedupItems[index].notice : 'unexpected',
      ).toBeUndefined();
    }
    expect(dedupItems[6]).toMatchObject({
      status: 'found',
      notice: expect.stringContaining('KHO 1.10.1946/2489'),
    });
    expect(dedupItems[8]).toMatchObject({
      status: 'found',
      notice: expect.stringContaining('2018-01-19'),
    });
    // Only 4 distinct expressions fetched across 10 uncached selectors!
    expect(http.calls).toHaveLength(4);

    const sweAndLeap = await runToolContract(getDecisionTool, {
      decisions: ['HFD 1.1.2021/H1158', 'HFD 7.4.2021/H1158'],
      language: 'swe',
    });
    expectTextParity(sweAndLeap);
    const sweItems = getDecisionTool.output.parse(sweAndLeap.structuredContent).decisions;
    expect(sweItems[0]).toMatchObject({
      status: 'found',
      notice: expect.stringContaining('HFD 7.4.2021/H1158'),
    });
    expect(sweItems[1]?.status === 'found' ? sweItems[1].notice : 'unexpected').toBeUndefined();
    expect(http.calls).toHaveLength(5);

    const leap = await runToolContract(getDecisionTool, {
      decisions: ['KHO 29.2.2020/H1157', 'KHO 29.2.2000/1'],
    });
    expectTextParity(leap);
    expect(getDecisionTool.output.parse(leap.structuredContent).decisions).toMatchObject([
      { status: 'not_found', stage: 'lookup' },
      { status: 'not_found', stage: 'lookup' },
    ]);
    expect(http.calls).toHaveLength(7);
  });
  it('keeps headnote citation parsing zero-network for inflected, parenthesized, and bare legacy citations (#73)', async () => {
    const uri = `${courtRoot}/2024/50/fin@`;
    http.route({
      match: base + uri,
      respond: new Response(
        expression(
          uri,
          '<judgmentBody><introduction><p>39/1889 21:1</p><p>rikoslain (39/1889) 21:1</p><p>työsopimuslain (55/2001) 7 luvun 2 §:n 1 momentti</p><p>TSL 7:2 §</p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          { work: '<FRBRdate name="dateIssued" date="2024-06-01"/>' },
        ),
      ),
    });
    const run = await runToolContract(getDecisionTool, { decisions: ['KKO:2024:50'] });
    expectTextParity(run);
    const [result] = getDecisionTool.output.parse(run.structuredContent).decisions;
    expect(result?.status === 'found' && result.cited_provisions).toEqual([
      { text: '39/1889 21:1' },
      { text: 'rikoslain (39/1889) 21:1' },
      {
        text: 'työsopimuslain (55/2001) 7 luvun 2 §:n 1 momentti',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-01',
          provisions: [{ chapter: '7', section: '2', subsection: 1 }],
        },
      },
      {
        text: 'TSL 7:2 §',
        url: `${base}/akn/fi/act/statute-consolidated/2001/55/fin@latest`,
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          asof: '2024-06-01',
          provisions: [{ chapter: '7', section: '2' }],
        },
      },
    ]);
    // Only the single decision fetch — zero statute network requests.
    expect(http.calls).toHaveLength(1);
  });

  it('notices headnote-only and empty-body decisions and probes counterpart language after primary reads (#104)', async () => {
    const hdSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1/swe@';
    const hdFin = '/akn/fi/judgment/supreme-court-precedent/2024/1/fin@';
    const khoFin = '/akn/fi/judgment/supreme-administrative-court-precedent/2025/36/fin@';
    const khoSwe = '/akn/fi/judgment/supreme-administrative-court-precedent/2025/36/swe@';
    const maoSwe = '/akn/fi/judgment/market-court-decision/2023/183/swe@';
    const maoFin = '/akn/fi/judgment/market-court-decision/2023/183/fin@';
    const maoSweXml =
      '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><judgment name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/judgment/market-court-decision/2023/183"/><FRBRalias name="diaryNumber" value="341/2022"/><FRBRdate date="2023-04-17" name="dateIssued"/><FRBRnumber value="183"/></FRBRWork><FRBRExpression><FRBRuri value="/akn/fi/judgment/market-court-decision/2023/183/swe@"/><FRBRlanguage language="swe"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification></meta><header><p><docNumber>MAO:183/2023</docNumber></p></header><judgmentBody><decision><p/></decision></judgmentBody></judgment></akomaNtoso>';
    const transport = (uri: string) => base + uri.replace('/judgment/', '/doc/');
    http.route(
      {
        match: transport(hdSwe),
        respond: new Response(
          expression(
            hdSwe,
            '<header><docNumber>HD:2024:1</docNumber></header><judgmentBody><introduction><p>Rubrik på svenska.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(hdFin),
        respond: new Response(
          expression(
            hdFin,
            '<header><docNumber>KKO:2024:1</docNumber></header><judgmentBody><introduction><p>Otsikko.</p></introduction><decision><p>Korkein oikeus on tutkinut asian.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(khoFin),
        respond: new Response(
          expression(
            khoFin,
            '<header><docNumber>KHO:2025:36</docNumber></header><judgmentBody><introduction><p>Lyhennelmä suomeksi.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(khoSwe),
        respond: new Response(
          expression(
            khoSwe,
            '<header><docNumber>HFD:2025:36</docNumber></header><judgmentBody><introduction><p>Referat.</p></introduction><decision><p>Högsta förvaltningsdomstolens avgörande.</p></decision></judgmentBody>',
          ),
        ),
      },
      { match: transport(maoSwe), respond: new Response(maoSweXml) },
      {
        match: transport(maoFin),
        respond: new Response(
          expression(
            maoFin,
            '<header><docNumber>MAO:183/2023</docNumber></header><judgmentBody><motivation><p>Perustelut.</p></motivation><decision><p>Lopputulos.</p></decision></judgmentBody>',
          ),
        ),
      },
    );

    const sweBatch = await runToolContract(getDecisionTool, {
      decisions: ['HD:2024:1', 'KKO:2024:1', 'MAO:183/2023'],
      language: 'swe',
    });
    expectTextParity(sweBatch);
    const sweDecisions = getDecisionTool.output.parse(sweBatch.structuredContent).decisions;
    expect(sweDecisions).toMatchObject([
      {
        status: 'found',
        uri: hdSwe,
        notice:
          'Finlex publishes only the headnote in Swedish. Read language fin for the decision text.',
      },
      {
        status: 'found',
        uri: hdSwe,
        notice:
          'Finlex publishes only the headnote in Swedish. Read language fin for the decision text.',
      },
      {
        status: 'found',
        uri: maoSwe,
        notice:
          'Finlex publishes no decision text in Swedish. Read language fin for the decision text.',
      },
    ]);
    // Primary reads (HD:2024:1 + MAO:183/2023) settle before deduplicated counterpart probes!
    const batchUrls = http.calls.map(({ request }) => request.url);
    expect(batchUrls).toEqual([
      transport(hdSwe),
      transport(maoSwe),
      transport(hdFin),
      transport(maoFin),
    ]);

    const khoFinRun = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2025:36'],
      language: 'fin',
    });
    expectTextParity(khoFinRun);
    expect(getDecisionTool.output.parse(khoFinRun.structuredContent).decisions).toMatchObject([
      {
        status: 'found',
        uri: khoFin,
        notice:
          'Finlex publishes only the headnote in Finnish. Read language swe for the decision text.',
      },
    ]);

    const khoSweRun = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2025:36'],
      language: 'swe',
    });
    expectTextParity(khoSweRun);
    const [khoSweRow] = getDecisionTool.output.parse(khoSweRun.structuredContent).decisions;
    expect(khoSweRow?.status).toBe('found');
    expect(khoSweRow?.status === 'found' ? khoSweRow.notice : 'unexpected').toBeUndefined();
  });

  it('degrades failing/missing/bodyless counterpart probes with zero retries, skips excluded reads, joins mismatch notices, and propagates abort (#104)', async () => {
    const transport = (uri: string) => base + uri.replace('/judgment/', '/doc/');
    const missingSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1041/swe@';
    const missingFin = '/akn/fi/judgment/supreme-court-precedent/2024/1041/fin@';
    const bodylessSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1042/swe@';
    const bodylessFin = '/akn/fi/judgment/supreme-court-precedent/2024/1042/fin@';
    const failingSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1043/swe@';
    const failingFin = '/akn/fi/judgment/supreme-court-precedent/2024/1043/fin@';
    const malformedSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1044/swe@';
    const malformedFin = '/akn/fi/judgment/supreme-court-precedent/2024/1044/fin@';
    const mismatchSwe = '/akn/fi/judgment/supreme-court-other-decision/2024/1045/swe@';
    const mismatchFin = '/akn/fi/judgment/supreme-court-other-decision/2024/1045/fin@';
    const summaryArchive =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2019/50/fin@';
    const oldKko = '/akn/fi/judgment/supreme-court-precedent/1977/II-9/fin@';
    const emptyMaoSwe = '/akn/fi/judgment/market-court-decision/2023/1046/swe@';
    const emptyMaoFin = '/akn/fi/judgment/market-court-decision/2023/1046/fin@';
    const abortSwe = '/akn/fi/judgment/supreme-court-precedent/2024/1047/swe@';
    const abortFin = '/akn/fi/judgment/supreme-court-precedent/2024/1047/fin@';

    const caller = new AbortController();
    http.route(
      {
        match: transport(missingSwe),
        respond: new Response(
          expression(
            missingSwe,
            '<judgmentBody><introduction><p>Rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      { match: transport(missingFin), respond: new Response(null, { status: 404 }) },
      {
        match: transport(bodylessSwe),
        respond: new Response(
          expression(
            bodylessSwe,
            '<judgmentBody><introduction><p>Rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(bodylessFin),
        respond: new Response(
          expression(
            bodylessFin,
            '<judgmentBody><introduction><p>Otsikko.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(failingSwe),
        respond: new Response(
          expression(failingSwe, '<judgmentBody><decision><p/></decision></judgmentBody>'),
        ),
      },
      { match: transport(failingFin), respond: () => new Response(null, { status: 503 }) },
      {
        match: transport(malformedSwe),
        respond: new Response(
          expression(
            malformedSwe,
            '<judgmentBody><introduction><p>Rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      { match: transport(malformedFin), respond: () => new Response('<broken-xml') },
      {
        match: transport(mismatchSwe),
        respond: new Response(
          expression(
            mismatchSwe,
            '<header><docNumber>HD 9999/2024</docNumber></header><judgmentBody><introduction><p>Rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(mismatchFin),
        respond: new Response(
          expression(
            mismatchFin,
            '<header><docNumber>KKO 9999/2024</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(summaryArchive),
        respond: new Response(
          expression(
            summaryArchive,
            '<header><docNumber>KHO 11.1.2019/50</docNumber></header><judgmentBody><introduction><p>Tiivistelmä.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(oldKko),
        respond: new Response(
          expression(
            oldKko,
            '<header><docNumber>KKO 1977 II 9</docNumber></header><judgmentBody><introduction><p>Lyhyt tiivistelmä.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(emptyMaoSwe),
        respond: new Response(
          expression(emptyMaoSwe, '<judgmentBody><decision><p/></decision></judgmentBody>'),
        ),
      },
      {
        match: transport(emptyMaoFin),
        respond: new Response(
          expression(
            emptyMaoFin,
            '<judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(abortSwe),
        respond: new Response(
          expression(
            abortSwe,
            '<judgmentBody><introduction><p>Rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(abortFin),
        respond: () => {
          caller.abort(new DOMException('Caller cancelled probe', 'AbortError'));
          return new Response(null, { status: 500 });
        },
      },
    );

    const degraded = await runToolContract(getDecisionTool, {
      decisions: ['HD:2024:1041', 'HD:2024:1042', 'HD:2024:1043', 'HD:2024:1044', 'HD 1045/2024'],
      language: 'swe',
    });
    expectTextParity(degraded);
    expect(getDecisionTool.output.parse(degraded.structuredContent).decisions).toMatchObject([
      { status: 'found', notice: 'Finlex publishes only the headnote in Swedish.' },
      { status: 'found', notice: 'Finlex publishes only the headnote in Swedish.' },
      { status: 'found', notice: 'Finlex publishes no decision text in Swedish.' },
      { status: 'found', notice: 'Finlex publishes only the headnote in Swedish.' },
      {
        status: 'found',
        notice:
          'Finlex publishes this expression as HD 9999/2024. Finlex publishes only the headnote in Swedish. Read language fin for the decision text.',
      },
    ]);
    // Exactly 1 fetch per failing counterpart (retries: 0, no retry storm on 503).
    expect(http.calls.filter(({ request }) => request.url === transport(failingFin))).toHaveLength(
      1,
    );

    // summary_archive, pre-1980 KKO limited summaries, and sections:["introduction"] with headnote skip probe.
    const beforeSkips = http.calls.length;
    const skipped = await runToolContract(getDecisionTool, {
      decisions: ['KHO 11.1.2019/50', 'KKO 1977 II 9'],
      language: 'fin',
    });
    expectTextParity(skipped);
    const skippedRows = getDecisionTool.output.parse(skipped.structuredContent).decisions;
    expect(
      skippedRows[0]?.status === 'found' ? skippedRows[0].notice : 'unexpected',
    ).toBeUndefined();
    expect(skippedRows[1]).toMatchObject({
      status: 'found',
      notice: 'Finlex publishes a heading or short summary for this historical record.',
    });
    expect(http.calls.slice(beforeSkips).map(({ request }) => request.url)).toEqual([
      transport(summaryArchive),
      transport(oldKko),
    ]);

    const introWithHeadnote = await runToolContract(getDecisionTool, {
      decisions: ['HD:2024:1041'],
      language: 'swe',
      sections: ['introduction'],
    });
    expectTextParity(introWithHeadnote);
    const [introRow] = getDecisionTool.output.parse(introWithHeadnote.structuredContent).decisions;
    expect(introRow?.status === 'found' ? introRow.notice : 'unexpected').toBeUndefined();

    // sections:["introduction"] WITHOUT a headnote still emits the no-decision-text notice.
    const introNoHeadnote = await runToolContract(getDecisionTool, {
      decisions: ['MAO:1046/2023'],
      language: 'swe',
      sections: ['introduction'],
    });
    expectTextParity(introNoHeadnote);
    expect(getDecisionTool.output.parse(introNoHeadnote.structuredContent).decisions).toMatchObject(
      [
        {
          status: 'found',
          notice:
            'Finlex publishes no decision text in Swedish. Read language fin for the decision text.',
        },
      ],
    );

    // Caller AbortSignal propagates rather than degrading to first sentence.
    const aborted = await runToolContract(
      getDecisionTool,
      { decisions: ['HD:2024:1047'], language: 'swe' },
      { context: { signal: caller.signal } },
    );
    expect(aborted.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });

  it('supports heading outlines and single-decision part selection with pre-I/O validation (#105, #104, #108)', async () => {
    const transport = (uri: string) => base + uri.replace('/judgment/', '/doc/');
    const khoFlat = '/akn/fi/judgment/supreme-administrative-court-precedent/2023/97/fin@';
    const ttNested = '/akn/fi/judgment/labour-court-decision/2023/1/fin@';
    const maoMulti = '/akn/fi/judgment/market-court-decision/2023/1830/fin@';
    const headnoteOnlySwe = '/akn/fi/judgment/supreme-court-precedent/2024/1051/swe@';
    const headnoteOnlyFin = '/akn/fi/judgment/supreme-court-precedent/2024/1051/fin@';

    http.route(
      {
        match: transport(khoFlat),
        respond: new Response(
          expression(
            khoFlat,
            `<header><docNumber>KHO:2023:97</docNumber></header><judgmentBody>
              <introduction><p>Lyhennelmä 😀.</p></introduction>
              <decision>
                <tblock><heading>Oikeudellinen arviointi</heading><p>Ensimmäinen arviointi.</p></tblock>
                <tblock><heading>2.3 Kaivannaisjätteiden jätehuolto</heading></tblock>
                <tblock><heading>Oikeudellinen arviointi</heading><p>Toinen arviointi.</p></tblock>
                <tblock><heading>Päätös</heading><p>Lopputulos.</p></tblock>
              </decision>
            </judgmentBody>`,
          ),
        ),
      },
      {
        match: transport(ttNested),
        respond: new Response(
          expression(
            ttNested,
            `<header><docNumber>TT 2023:1</docNumber></header><judgmentBody>
              <decision>
                <tblock><heading>Kanne</heading>
                  <tblock><heading>Vaatimukset</heading><p>Kantaja vaatii.</p>
                    <tblock><heading>Oikeudenkäyntikulut</heading><p>Kulut.</p></tblock>
                  </tblock>
                </tblock>
              </decision>
            </judgmentBody>`,
          ),
        ),
      },
      {
        match: transport(maoMulti),
        respond: new Response(
          expression(
            maoMulti,
            `<header><docNumber>MAO:1830/2023</docNumber></header><judgmentBody>
              <background><tblock><heading>Asian tausta</heading><p>Taustaa.</p></tblock></background>
              <motivation><tblock><heading>Perustelut</heading><p>Perusteluteksti.</p></tblock></motivation>
              <decision><tblock><heading>Lopputulos</heading><p>Valitus hylätään.</p></tblock></decision>
            </judgmentBody>`,
          ),
        ),
      },
      {
        match: transport(headnoteOnlySwe),
        respond: new Response(
          expression(
            headnoteOnlySwe,
            '<header><docNumber>HD:2024:1051</docNumber></header><judgmentBody><introduction><p>Endast rubrik.</p></introduction></judgmentBody>',
          ),
        ),
      },
      {
        match: transport(headnoteOnlyFin),
        respond: new Response(
          expression(
            headnoteOnlyFin,
            '<header><docNumber>KKO:2024:1051</docNumber></header><judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>',
          ),
        ),
      },
    );

    // Pre-I/O rejections: zero Finlex requests!
    for (const [params, reason] of [
      [
        { decisions: ['KHO:2023:97', 'TT 2023:1'], parts: ['heading-1'] },
        'parts_requires_single_decision',
      ],
      [
        { decisions: ['KHO:2023:97'], outline: true, sections: ['decision'] },
        'conflicting_decision_selectors',
      ],
      [
        { decisions: ['KHO:2023:97'], outline: true, parts: ['heading-1'] },
        'conflicting_decision_selectors',
      ],
      [
        { decisions: ['KHO:2023:97'], parts: ['heading-1'], sections: ['decision'] },
        'conflicting_decision_selectors',
      ],
      [
        { decisions: ['KHO:2023:97'], outline: true, parts: ['heading-1'], sections: ['decision'] },
        'conflicting_decision_selectors',
      ],
    ] as const) {
      const rejected = await runToolContract(getDecisionTool, params as never);
      expect(rejected, reason).toMatchObject({
        isError: true,
        structuredContent: { error: { data: { reason } } },
      });
      expect(JSON.stringify(rejected.content)).toContain(reason);
    }
    expect(http.calls).toHaveLength(0);

    // Batch outline: true across flat KHO, nested TT (levels 1-3), multi-section MAO, and headingless headnote-only (#104 preserved).
    const outlineRun = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2023:97', 'TT 2023:1', 'MAO:1830/2023', headnoteOnlySwe],
      outline: true,
    });
    expectTextParity(outlineRun);
    const outlined = getDecisionTool.output.parse(outlineRun.structuredContent).decisions;
    expect(outlined).toMatchObject([
      {
        status: 'found',
        sections: [],
        missing_sections: [],
        section_sizes: [
          { name: 'introduction', characters: 13 },
          { name: 'decision', characters: expect.any(Number) },
        ],
        headings: [
          {
            selector: 'heading-1',
            heading: 'Oikeudellinen arviointi',
            level: 1,
            section: 'decision',
          },
          {
            selector: 'heading-2',
            heading: '2.3 Kaivannaisjätteiden jätehuolto',
            level: 1,
            section: 'decision',
            characters: 34,
          },
          {
            selector: 'heading-3',
            heading: 'Oikeudellinen arviointi',
            level: 1,
            section: 'decision',
          },
          { selector: 'heading-4', heading: 'Päätös', level: 1, section: 'decision' },
        ],
      },
      {
        status: 'found',
        sections: [],
        headings: [
          { selector: 'heading-1', heading: 'Kanne', level: 1, section: 'decision' },
          { selector: 'heading-2', heading: 'Vaatimukset', level: 2, section: 'decision' },
          { selector: 'heading-3', heading: 'Oikeudenkäyntikulut', level: 3, section: 'decision' },
        ],
      },
      {
        status: 'found',
        sections: [],
        headings: [
          { selector: 'heading-1', heading: 'Asian tausta', level: 1, section: 'background' },
          { selector: 'heading-2', heading: 'Perustelut', level: 1, section: 'motivation' },
          { selector: 'heading-3', heading: 'Lopputulos', level: 1, section: 'decision' },
        ],
      },
      {
        status: 'found',
        sections: [],
        headings: [],
        section_sizes: [{ name: 'introduction', characters: 14 }],
        notice:
          'Finlex publishes only the headnote in Swedish. Read language fin for the decision text.',
      },
    ]);

    // Single-decision parts: selector + NFC/NFD exact heading + duplicate/ambiguous + missing; status stays found.
    const partsRun = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2023:97'],
      parts: [
        'heading-3',
        'Pa\u0308a\u0308to\u0308s',
        'heading-3',
        'Oikeudellinen arviointi',
        'heading-99',
      ],
    });
    expectTextParity(partsRun);
    expect(getDecisionTool.output.parse(partsRun.structuredContent).decisions).toMatchObject([
      {
        status: 'found',
        sections: [
          {
            name: 'decision',
            selector: 'heading-3',
            heading: 'Oikeudellinen arviointi',
            text: 'Oikeudellinen arviointi\n\nToinen arviointi.',
          },
          {
            name: 'decision',
            selector: 'heading-4',
            heading: 'Päätös',
            text: 'Päätös\n\nLopputulos.',
          },
        ],
        missing_parts: ['heading-99'],
        part_candidates: [
          {
            part: 'Oikeudellinen arviointi',
            candidates: [{ selector: 'heading-1' }, { selector: 'heading-3' }],
          },
        ],
      },
    ]);

    // Nested part includes subordinate <tblock> headings in text.
    const nestedPart = await runToolContract(getDecisionTool, {
      decisions: ['TT 2023:1'],
      parts: ['heading-1'],
    });
    expectTextParity(nestedPart);
    expect(getDecisionTool.output.parse(nestedPart.structuredContent).decisions).toMatchObject([
      {
        status: 'found',
        sections: [
          {
            name: 'decision',
            selector: 'heading-1',
            heading: 'Kanne',
            text: 'Kanne\n\nVaatimukset\n\nKantaja vaatii.\n\nOikeudenkäyntikulut\n\nKulut.',
          },
        ],
      },
    ]);

    // parts on headnote-only decision preserves #104 notice and reports missing_parts.
    const partsHeadnote = await runToolContract(getDecisionTool, {
      decisions: [headnoteOnlySwe],
      parts: ['heading-1'],
    });
    expectTextParity(partsHeadnote);
    expect(getDecisionTool.output.parse(partsHeadnote.structuredContent).decisions).toMatchObject([
      {
        status: 'found',
        sections: [],
        missing_parts: ['heading-1'],
        notice:
          'Finlex publishes only the headnote in Swedish. Read language fin for the decision text.',
      },
    ]);

    // outline: false and blank outline/parts act as omitted; calls without outline/parts stay unchanged.
    const falseOutline = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2023:97'],
      outline: false,
      sections: ['introduction'],
    });
    expectTextParity(falseOutline);
    const [plainRow] = getDecisionTool.output.parse(falseOutline.structuredContent).decisions;
    expect(plainRow?.status).toBe('found');
    if (plainRow?.status === 'found') {
      expect(plainRow.headings).toBeUndefined();
      expect(plainRow.section_sizes).toBeUndefined();
      expect(plainRow.missing_parts).toBeUndefined();
      expect(plainRow.part_candidates).toBeUndefined();
      expect(plainRow.sections[0]).toEqual({ name: 'introduction', text: 'Lyhennelmä 😀.' });
    }
    const blankOpts = await runToolContract(getDecisionTool, {
      decisions: ['KHO:2023:97'],
      outline: '   ',
      parts: '',
    } as never);
    expectTextParity(blankOpts);
    expect(getDecisionTool.output.parse(blankOpts.structuredContent).decisions[0]).toMatchObject({
      status: 'found',
      sections: [{ name: 'introduction' }, { name: 'decision' }],
    });
  });
});

describe('Government proposal reads', () => {
  it('reads HE with optional vp and RP with optional rd, rejecting mixed or malformed suffixes (#72)', async () => {
    const finUri = `${proposalRoot}/2025/158/fin@`;
    http.route({
      match: base + finUri,
      respond: () =>
        new Response(
          expression(
            finUri,
            '<mainBody><section eId="s1"><heading>Tausta</heading><p>Perustelut.</p></section></mainBody>',
          ),
        ),
    });
    for (const proposal of ['HE 158/2025', 'HE 158/2025 vp', 'he 158/2025 VP']) {
      const run = await runToolContract(getGovernmentProposalTool, { proposal, language: 'fin' });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        result: { status: 'outline', number: 'HE 158/2025', uri: finUri },
      });
    }
    const callsBeforeInvalid = http.calls.length;
    for (const bad of ['HE 158/2025 rd', 'RP 158/2025 vp', '158/2025 vp', 'HE 158/2025 vp.']) {
      const invalid = await runToolContract(getGovernmentProposalTool, { proposal: bad });
      expect(invalid, bad).toMatchObject({
        isError: true,
        structuredContent: { error: { data: { reason: 'invalid_proposal' } } },
      });
    }
    expect(http.calls).toHaveLength(callsBeforeInvalid);
  });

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

  it('renders an omission between two parts of a bill section as its own line', async () => {
    const uri = `${proposalRoot}/2025/201/fin@`;
    const body =
      '<mainBody><hcontainer name="bills"><heading>Lakiehdotukset</heading><hcontainer name="bill"><num>1</num><heading>Laki työsopimuslain muuttamisesta</heading><section><num>4 §</num><heading>Selvitys</heading><subsection><content><p>Ensimmäinen osa.</p></content></subsection><hcontainer name="omission"/><subsection><content><p>Toinen osa.</p></content></subsection></section></hcontainer></hcontainer></mainBody>';
    http.route({ match: base + uri, respond: new Response(expression(uri, body)) });
    const run = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 201/2025',
      part: 'Selvitys',
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      result: {
        status: 'part',
        selector: 'heading-3',
        text: '4 §\n\nSelvitys\n\n(1) Ensimmäinen osa.\n\n– – –\n\nToinen osa.',
      },
    });
    expect(JSON.stringify(run.content)).toContain('– – –');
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
    const hint =
      'Supply a number and year, such as HE 157/2000, HE 158/2025 vp, or RP 157/2000 rd.';
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'invalid_proposal', recovery: { hint } } } },
    });
    expect(JSON.stringify(invalid.content)).toContain(hint);
    expect(http.calls).toHaveLength(0);
  });

  it('accepts blank/whitespace optional inputs and spelled values on decision and proposal reads (#74)', async () => {
    const decisionUri = `${courtRoot}/2024/774/fin@`;
    const proposalUri = `${proposalRoot}/2025/774/fin@`;
    http.route(
      {
        match: base + decisionUri,
        respond: () =>
          new Response(
            expression(
              decisionUri,
              '<judgmentBody><introduction><p>Intro.</p></introduction><decision><p>Ratkaisu.</p></decision></judgmentBody>',
            ),
          ),
      },
      {
        match: base + proposalUri,
        respond: () =>
          new Response(
            expression(
              proposalUri,
              '<mainBody><section><heading>Top</heading><subsection><heading>Child</heading><p>Body.</p></subsection></section></mainBody>',
            ),
          ),
      },
    );

    // Decision: blank/whitespace/null type, sections, and language default cleanly.
    for (const [type, sections, language] of [
      ['', '', ''],
      ['   ', '   ', '   '],
      [null, null, null],
    ] as const) {
      const run = await runToolContract(getDecisionTool, {
        decisions: [{ court: 'KKO', type, year: 2024, number: '774' }],
        sections,
        language,
      });
      expect(run.isError).toBeFalsy();
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        decisions: [
          {
            status: 'found',
            collection: 'precedent',
            uri: decisionUri,
            sections: [{ name: 'introduction' }, { name: 'decision' }],
          },
        ],
      });
    }

    // Decision: lone string (including padded), JSON-encoded array, and spelled year still parse.
    for (const sections of ['decision', '  decision  ']) {
      const loneSection = await runToolContract(getDecisionTool, {
        decisions: [{ court: 'KKO', type: '', year: '2024' as unknown as number, number: '774' }],
        sections,
      });
      expect(loneSection.isError).toBeFalsy();
      expect(loneSection.structuredContent).toMatchObject({
        decisions: [{ status: 'found', sections: [{ name: 'decision' }] }],
      });
    }

    const jsonSections = await runToolContract(getDecisionTool, {
      decisions: ['KKO:2024:774'],
      sections: '["introduction","decision"]',
    });
    expect(jsonSections.isError).toBeFalsy();
    expect(jsonSections.structuredContent).toMatchObject({
      decisions: [{ status: 'found', sections: [{ name: 'introduction' }, { name: 'decision' }] }],
    });

    // Decision: invalid nonblank optional values and blank required fields still reject.
    for (const bad of [
      { decisions: ['KKO:2024:774'], sections: [] },
      { decisions: ['KKO:2024:774'], sections: 'x,y' },
      { decisions: ['KKO:2024:774'], sections: 'unknown' },
      { decisions: ['KKO:2024:774'], sections: '["unknown"]' },
      { decisions: [{ court: 'KKO', type: 'unknown', year: 2024, number: '774' }] },
      { decisions: [{ court: '', year: 2024, number: '774' }] },
      { decisions: [{ court: 'KKO', year: '', number: '774' }] },
      { decisions: [{ court: 'KKO', year: 2024, number: '' }] },
      { decisions: [''] },
      { decisions: ['   '] },
    ]) {
      const rejected = await runToolContract(getDecisionTool, bad as never);
      expect(rejected).toMatchObject({
        isError: true,
        structuredContent: { error: { data: { reason: 'invalid_arguments' } } },
      });
    }

    // Proposal: blank/whitespace/null parent, max_level, part, and language act as omitted.
    for (const [parent, max_level, language] of [
      ['', '', ''],
      ['   ', '   ', '   '],
      [null, null, null],
    ] as const) {
      const outline = await runToolContract(getGovernmentProposalTool, {
        proposal: 'HE 774/2025',
        parent,
        max_level,
        language,
      });
      expect(outline.isError).toBeFalsy();
      expectTextParity(outline);
      expect(outline.structuredContent).toMatchObject({
        result: {
          status: 'outline',
          headings: [{ selector: 'heading-1' }, { selector: 'heading-2' }],
        },
      });

      const partRead = await runToolContract(getGovernmentProposalTool, {
        proposal: 'HE 774/2025',
        part: 'heading-2',
        parent,
        max_level,
      });
      expect(partRead.isError).toBeFalsy();
      expect(partRead.structuredContent).toMatchObject({
        result: { status: 'part', selector: 'heading-2' },
      });
    }

    // Proposal: spelled max_level and trimmed parent parse cleanly.
    const filtered = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 774/2025',
      max_level: '2',
      parent: ' heading-1 ',
    });
    expect(filtered.isError).toBeFalsy();
    expect(filtered.structuredContent).toMatchObject({
      result: { status: 'outline', headings: [{ selector: 'heading-2', level: 2 }] },
    });

    // Proposal: invalid nonblank optional values and blank required proposal still reject.
    for (const bad of [
      { proposal: 'HE 774/2025', max_level: '0' },
      { proposal: 'HE 774/2025', max_level: '01' },
      { proposal: 'HE 774/2025', max_level: 'abc' },
      { proposal: 'HE 774/2025', max_level: 0 },
      { proposal: 'HE 774/2025', parent: 'heading-0' },
      { proposal: 'HE 774/2025', parent: 'bad' },
      { proposal: '' },
      { proposal: '   ' },
    ]) {
      const rejected = await runToolContract(getGovernmentProposalTool, bad);
      expect(rejected).toMatchObject({
        isError: true,
        structuredContent: { error: { data: { reason: 'invalid_arguments' } } },
      });
    }

    // Verify clean native JSON Schema and 0 lint warnings on both tools.
    const proposalSchema = z.toJSONSchema(getGovernmentProposalTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(JSON.stringify(proposalSchema)).not.toContain('anyOf');
    expect(proposalSchema.properties).toMatchObject({
      max_level: { type: 'integer' },
      parent: { type: 'string' },
    });
    const decisionSchema = z.toJSONSchema(getDecisionTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(decisionSchema.properties).toMatchObject({
      sections: { type: 'array' },
      language: { type: 'string', enum: ['fin', 'swe'] },
    });
    const lint = validateDefinitions({ tools: [getDecisionTool, getGovernmentProposalTool] });
    expect(lint.errors).toEqual([]);
    expect(lint.warnings).toEqual([]);
  });

  it('emits page_url on decision reads (with swe@ URI override) and XML/PDF proposal reads (#78)', async () => {
    const swePrecedent = '/akn/fi/judgment/supreme-court-precedent/2024/778/swe@';
    const sweKkoOther = '/akn/fi/judgment/supreme-court-other-decision/2023/7781/swe@';
    const sweKhoOther =
      '/akn/fi/judgment/supreme-administrative-court-other-decision/2023/7782/swe@';
    const finXmlProposal = `${proposalRoot}/2025/778/fin@`;
    const swePdfProposal = `${proposalRoot}/1999/778/swe@`;
    http.route(
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/778/swe@`,
        respond: new Response(
          expression(
            swePrecedent,
            '<judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2023/7781/swe@`,
        respond: new Response(
          expression(
            sweKkoOther,
            '<judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-other-decision/2023/7782/swe@`,
        respond: new Response(
          expression(
            sweKhoOther,
            '<judgmentBody><decision><p>Avgörande.</p></decision></judgmentBody>',
          ),
        ),
      },
      {
        match: base + finXmlProposal,
        respond: new Response(
          expression(
            finXmlProposal,
            '<mainBody><section><heading>H</heading><p>T.</p></section></mainBody>',
          ),
        ),
      },
      {
        match: base + swePdfProposal,
        respond: new Response(
          expression(swePdfProposal, '<mainBody><componentRef src="main.pdf"/></mainBody>', {
            format: 'pdf',
          }),
        ),
      },
    );

    // swe@ URI overrides language: 'fin' so page_url must point to /sv/...
    const decisionRun = await runToolContract(getDecisionTool, {
      decisions: [swePrecedent, sweKkoOther, sweKhoOther],
      language: 'fin',
    });
    expectTextParity(decisionRun);
    expect(getDecisionTool.output.parse(decisionRun.structuredContent).decisions).toMatchObject([
      {
        status: 'found',
        uri: swePrecedent,
        page_url: 'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/prejudikat/2024/778',
      },
      {
        status: 'found',
        uri: sweKkoOther,
        page_url:
          'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/andra-avgoranden/2023/7781',
      },
      {
        status: 'found',
        uri: sweKhoOther,
        page_url:
          'https://www.finlex.fi/sv/rattspraxis/hogsta-forvaltningsdomstolen/andra-beslut/2023/7782',
      },
    ]);

    const xmlProposal = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 778/2025',
      language: 'fin',
    });
    expectTextParity(xmlProposal);
    expect(xmlProposal.structuredContent).toMatchObject({
      result: {
        status: 'outline',
        page_url: 'https://www.finlex.fi/fi/hallituksen-esitykset/2025/778',
      },
    });

    const pdfProposal = await runToolContract(getGovernmentProposalTool, {
      proposal: 'RP 778/1999 rd',
      language: 'swe',
    });
    expectTextParity(pdfProposal);
    expect(pdfProposal.structuredContent).toMatchObject({
      result: {
        status: 'pdf_only',
        page_url: 'https://www.finlex.fi/sv/regeringspropositioner/1999/778',
      },
    });
  });

  it('extracts section rationales across all Finlex marker forms, chapters, NFC parts, and negative controls (#106, #108)', async () => {
    const he46 = `${proposalRoot}/2025/46/fin@`;
    const rp46 = `${proposalRoot}/2025/46/swe@`;
    const he19 = `${proposalRoot}/2014/19/fin@`;
    const he157 = `${proposalRoot}/2000/157/fin@`;
    const he10 = `${proposalRoot}/1997/10/fin@`;

    http.route(
      {
        match: base + he46,
        respond: new Response(
          expression(
            he46,
            `<mainBody>
              <hcontainer name="rationale">
                <tblock><num>7</num><heading>Säännöskohtaiset perustelut</heading>
                  <tblock><num>7.1</num><heading>Laki eräiden tekoälyjärjestelmien valvonnasta</heading>
                    <p><b>11 §.</b> Ilmoitettu laitos.</p>
                    <p><b>12 §.</b> <i>Valvonnan toimivaltuudet.</i> Ensimmäinen kappale.</p>
                    <p>Toinen kappale.</p>
                    <table><tr><th>Viranomainen</th><th>Tehtävä</th></tr><tr><td>Traficom</td><td>Valvonta</td></tr></table>
                    <p><b>13 §.</b> Seuraamusmaksun määrääminen.</p>
                  </tblock>
                  <tblock><num>7.4</num><heading>Laki Finanssivalvonnasta annetun lain muuttamisesta</heading>
                    <p><b>12 §.</b> Johtajan tehtävät.</p>
                    <p>Jatkokappale.</p>
                    <p>3 luku. Valvontavaltuudet.</p>
                    <p><b>37 h §.</b> Tekoälyjärjestelmien valvonta.</p>
                    <p><b>40 a §.</b> Rikemaksu ja seuraamusmaksu.</p>
                    <p><b>50 å §.</b> Toiminta markkinavalvontaviranomaisena.</p>
                    <p><b>71 §.</b> Oikeus luovuttaa tietoja.</p>
                  </tblock>
                </tblock>
              </hcontainer>
              <hcontainer name="bills">
                <hcontainer name="bill"><heading>Lakiehdotus 1</heading>
                  <section><num>12 §</num><heading>Valvonnan toimivaltuudet</heading><p>Lakiteksti.</p></section>
                  <section><num>99 §</num><heading>Vain lakiehdotuksessa</heading><p>99 §. Ei perusteluissa.</p></section>
                </hcontainer>
              </hcontainer>
            </mainBody>`,
          ),
        ),
      },
      {
        match: base + rp46,
        respond: new Response(
          expression(rp46, '<mainBody><hcontainer name="contentAbsent"/></mainBody>'),
        ),
      },
      {
        match: `${base}${rp46}/main.pdf`,
        respond: new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        }),
      },
      {
        match: base + he19,
        respond: new Response(
          expression(
            he19,
            `<mainBody>
              <hcontainer name="rationale">
                <tblock><num>1.1</num><heading>Yhdenvertaisuuslaki</heading>
                  <p><b>10 §</b> . Erilaisen kohtelun yleinen oikeuttamisperuste.</p>
                  <p>Jatkokappale 10 §:lle.</p>
                  <p><b>15 §</b> . Lausunnon pyytäminen.</p>
                  <p>8 a—8 e ja 14 §:n soveltamisesta tämän lain tavoitteiden kannalta merkittävässä asiassa.</p>
                  <p>14 §:n mukaan sovelletaan yleisiä säännöksiä.</p>
                  <p>14 § koskee vain poikkeustapauksia.</p>
                </tblock>
                <tblock><num>1.7</num><heading>Laki työsopimuslain muuttamisesta</heading>
                  <p>1 luku Yleiset säännökset</p>
                  <p><b>4 §.</b> Koeaika.</p>
                  <p>2 luku Työnantajan velvollisuudet</p>
                  <p><b>2 §.</b> Tasapuolinen kohtelu ja syrjintäkielto.</p>
                  <p>12 luku Vahingonkorvausvelvollisuus</p>
                  <p><b>2 §</b> . Korvaus työsopimuksen perusteettomasta päättämisestä.</p>
                </tblock>
              </hcontainer>
            </mainBody>`,
          ),
        ),
      },
      {
        match: base + he157,
        respond: new Response(
          expression(
            he157,
            `<mainBody>
              <hcontainer name="rationale">
                <tblock><num>7</num><heading>luku. Työsopimuksen irtisanomisperusteet</heading>
                  <p>4) työntekijä rikkoo törkeällä tavalla 15 §:ssä säädettyä velvoitetta.</p>
                  <p>2 §. <i>Työntekijän henkilöön liittyvät irtisanomisperusteet.</i> Perustelut.</p>
                </tblock>
                <tblock><heading>Erityisiä säännöksiä</heading>
                  <p>14 § Yleissitovaksi vahvistetun työehtosopimuksen julkaiseminen. Perustelu.</p>
                  <p>15 §. Palkkiot.</p>
                </tblock>
                <tblock><num>1.12.</num><heading>Opintovapaalaki</heading>
                  <p>13 ja 13 a §. Pykälässä säädetään oikeudesta poiketa lain 4―10 §:n säännöksistä.</p>
                </tblock>
              </hcontainer>
            </mainBody>`,
          ),
        ),
      },
      {
        match: base + he10,
        respond: new Response(
          expression(
            he10,
            `<mainBody>
              <hcontainer name="rationale">
                <tblock><num>1.</num><heading>Lakiehdotuksen perustelut</heading>
                  <p>6, 7, 9 ja 10 §. Ministeriöiden toimialajakojen joustavoittamista merkitsevä lainsäädäntö.</p>
                  <p>2 kap. Allmänna bestämmelser</p>
                  <p>1–3 och 5 §. Svensk motivering.</p>
                  <p>8 a—8 e §. Bokstavsintervall.</p>
                </tblock>
              </hcontainer>
            </mainBody>`,
          ),
        ),
      },
    );

    // Pre-I/O rejections: invalid/subsection/item provision and outline filters with provision (0 requests).
    for (const [params, reason] of [
      [{ proposal: 'HE 46/2025', provision: 'not a section' }, 'invalid_provision'],
      [{ proposal: 'HE 46/2025', provision: '12 §:n' }, 'invalid_provision'],
      [{ proposal: 'HE 46/2025', provision: '0 §' }, 'invalid_provision'],
      [{ proposal: 'HE 46/2025', provision: '12 § 1 mom.' }, 'invalid_provision'],
      [{ proposal: 'HE 46/2025', provision: '7:2 1 mom. 1 kohta' }, 'invalid_provision'],
      [{ proposal: 'HE 46/2025', provision: '12 §', max_level: 2 }, 'outline_filters_with_part'],
      [
        { proposal: 'HE 46/2025', provision: '12 §', parent: 'heading-1' },
        'outline_filters_with_part',
      ],
    ] as const) {
      const rejected = await runToolContract(getGovernmentProposalTool, params);
      expect(rejected, JSON.stringify(params)).toMatchObject({
        isError: true,
        structuredContent: { error: { data: { reason } } },
      });
      expect(JSON.stringify(rejected.content)).toContain(reason);
    }
    expect(http.calls).toHaveLength(0);

    // #108: NFD-decomposed part heading matches NFC XML heading cleanly.
    const nfdPart = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 46/2025',
      part: 'Sa\u0308a\u0308nno\u0308skohtaiset perustelut',
    });
    expectTextParity(nfdPart);
    expect(nfdPart.structuredContent).toMatchObject({
      result: { status: 'part', selector: 'heading-1', heading: 'Säännöskohtaiset perustelut' },
    });

    // Standard 12 §. scoped to heading-2 collects paragraphs AND sibling <table> until 13 §.
    const he46Scoped = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 46/2025',
      part: 'heading-2',
      provision: '12 §',
    });
    expectTextParity(he46Scoped);
    expect(he46Scoped.structuredContent).toMatchObject({
      result: {
        status: 'part',
        selector: 'heading-2',
        heading: 'Laki eräiden tekoälyjärjestelmien valvonnasta',
        provision: '12 §',
        text: expect.stringContaining('| Traficom | Valvonta |'),
      },
    });
    const scopedResult = getGovernmentProposalTool.output.parse(
      he46Scoped.structuredContent,
    ).result;
    if (scopedResult.status === 'part') {
      expect(scopedResult.text).not.toContain('11 §');
      expect(scopedResult.text).not.toContain('13 §');
    }

    // Omitting part (or scoping to parent heading-1) finds both acts -> ambiguous!
    for (const part of [undefined, 'heading-1', '   ']) {
      const ambig = await runToolContract(getGovernmentProposalTool, {
        proposal: 'HE 46/2025',
        ...(part !== undefined ? { part } : {}),
        provision: '12 §',
      });
      expectTextParity(ambig);
      expect(ambig.structuredContent).toMatchObject({
        result: {
          status: 'ambiguous',
          candidates: [
            { selector: 'heading-2', provision: '12 §' },
            { selector: 'heading-3', provision: '12 §' },
          ],
        },
      });
    }

    // Paragraph chapter marker with period ("3 luku.") and boundary stop at Nordic "50 å §.".
    const he46Chap = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 46/2025',
      part: 'heading-1',
      provision: '3:40 a',
    });
    expectTextParity(he46Chap);
    const he46ChapRes = getGovernmentProposalTool.output.parse(he46Chap.structuredContent).result;
    expect(he46ChapRes).toMatchObject({
      status: 'part',
      selector: 'heading-3',
      provision: '40 a §',
    });
    if (he46ChapRes.status === 'part') {
      expect(he46ChapRes.text).not.toContain('50 å');
    }

    // Bill <section> and bill <p> markers are never matched.
    const billOnly = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 46/2025',
      provision: '99 §',
    });
    expectTextParity(billOnly);
    expect(billOnly.structuredContent).toMatchObject({
      result: {
        status: 'part_not_found',
        number: 'HE 46/2025',
        guidance: expect.stringContaining('outline'),
      },
    });

    // HE 19/2014: space-before-dot ("10 § ."), multi-chapter ambiguity in one heading, and negative controls.
    const he19DotSpace = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 19/2014',
      part: 'heading-1',
      provision: '10 §',
    });
    expectTextParity(he19DotSpace);
    expect(he19DotSpace.structuredContent).toMatchObject({
      result: {
        status: 'part',
        selector: 'heading-1',
        provision: '10 §',
        text: expect.stringContaining('Jatkokappale 10 §:lle.'),
      },
    });

    const he19Neg = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 19/2014',
      provision: '14 §',
    });
    expectTextParity(he19Neg);
    expect(he19Neg.structuredContent).toMatchObject({
      result: { status: 'part_not_found' },
    });

    const he19Ambig = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 19/2014',
      part: 'heading-2',
      provision: '2 §',
    });
    expectTextParity(he19Ambig);
    expect(he19Ambig.structuredContent).toMatchObject({
      result: {
        status: 'ambiguous',
        candidates: [
          { selector: 'heading-2', chapter: '2', provision: '2 §' },
          { selector: 'heading-2', chapter: '12', provision: '2 §' },
        ],
      },
    });

    const he19Ch2 = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 19/2014',
      part: 'heading-2',
      provision: '2:2',
    });
    expectTextParity(he19Ch2);
    expect(he19Ch2.structuredContent).toMatchObject({
      result: {
        status: 'part',
        provision: '2 §',
        text: expect.stringContaining('Tasapuolinen kohtelu'),
      },
    });

    const he19Ch12 = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 19/2014',
      part: 'heading-2',
      provision: '12:2',
    });
    expectTextParity(he19Ch12);
    expect(he19Ch12.structuredContent).toMatchObject({
      result: {
        status: 'part',
        provision: '2 §',
        text: expect.stringContaining('Korvaus työsopimuksen'),
      },
    });

    // HE 157/2000: split <num>+<heading> chapter ("7" + "luku. ..."), no-dot capitalized ("14 § Yleissitovaksi..."), list ("13 ja 13 a §.").
    const he157Ch = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 157/2000',
      provision: '7 luku 2 §',
    });
    expectTextParity(he157Ch);
    expect(he157Ch.structuredContent).toMatchObject({
      result: { status: 'part', selector: 'heading-1', provision: '2 §' },
    });

    const he157NoDot = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 157/2000',
      provision: '14 §',
    });
    expectTextParity(he157NoDot);
    expect(he157NoDot.structuredContent).toMatchObject({
      result: {
        status: 'part',
        selector: 'heading-2',
        provision: '14 §',
        text: expect.stringContaining('Yleissitovaksi'),
      },
    });

    const he157List = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 157/2000',
      provision: '13 a §',
    });
    expectTextParity(he157List);
    expect(he157List.structuredContent).toMatchObject({
      result: { status: 'part', selector: 'heading-3', provision: '13 ja 13 a §' },
    });

    // Mid-paragraph "4) työntekijä rikkoo... 15 §:ssä" does NOT match; only heading-2's "15 §." matches.
    const he157MidPara = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 157/2000',
      provision: '15 §',
    });
    expectTextParity(he157MidPara);
    expect(he157MidPara.structuredContent).toMatchObject({
      result: { status: 'part', selector: 'heading-2', provision: '15 §' },
    });

    // HE 10/1997: 4-section list ("6, 7, 9 ja 10 §."), Swedish chapter + range ("2 kap." + "1–3 och 5 §."), letter range ("8 a—8 e §.").
    for (const [provision, expectedLabel] of [
      ['7 §', '6, 7, 9 ja 10 §'],
      ['2 kap. 2 §', '1–3 och 5 §'],
      ['2:5', '1–3 och 5 §'],
      ['2:8 c', '8 a—8 e §'],
    ] as const) {
      const hit = await runToolContract(getGovernmentProposalTool, {
        proposal: 'HE 10/1997',
        provision,
      });
      expectTextParity(hit);
      expect(hit.structuredContent, provision).toMatchObject({
        result: { status: 'part', selector: 'heading-1', provision: expectedLabel },
      });
    }

    // PDF-only proposal (RP 46/2025 swe) stays pdf_only even when provision is supplied.
    const rpPdf = await runToolContract(getGovernmentProposalTool, {
      proposal: 'RP 46/2025',
      language: 'swe',
      provision: '12 §',
    });
    expectTextParity(rpPdf);
    expect(rpPdf.structuredContent).toMatchObject({
      result: { status: 'pdf_only', url: `${base}${rp46}/main.pdf` },
    });

    // Blank provision acts as omitted and new inputs pass clean JSON Schema + 0 lint warnings.
    const blankProvision = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 46/2025',
      provision: '   ',
    });
    expectTextParity(blankProvision);
    expect(blankProvision.structuredContent).toMatchObject({
      result: { status: 'outline' },
    });
    const decisionSchema = z.toJSONSchema(getDecisionTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(decisionSchema.properties).toMatchObject({
      outline: { type: 'boolean' },
      parts: { type: 'array' },
    });
    const proposalSchema = z.toJSONSchema(getGovernmentProposalTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(proposalSchema.properties).toMatchObject({
      provision: { type: 'string' },
    });
    const lint = validateDefinitions({ tools: [getDecisionTool, getGovernmentProposalTool] });
    expect(lint.errors).toEqual([]);
    expect(lint.warnings).toEqual([]);
  });

  it('keeps proposal section and chapter marker scanners linear across worst-case inputs and line-break shapes (#106)', () => {
    // One long line ending in \n
    expectLinearScan(
      (size) => `${'1 § x'.repeat(Math.ceil(size / 5)).slice(0, size)}\ny`,
      parseProposalSectionMarker,
    );
    // Breaks throughout (\r\n)
    expectLinearScan(
      (size) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
      parseProposalSectionMarker,
    );
    // Unclosed list chain with no § closer
    expectLinearScan(
      (size) => `${'1, '.repeat(Math.ceil(size / 3)).slice(0, size)}x`,
      parseProposalSectionMarker,
    );
    // Repeated leading whitespace before unclosed prefix
    expectLinearScan((size) => `${' '.repeat(size)}12 §:n`, parseProposalSectionMarker);
    // Chapter scanner: both line-break shapes and repeated openers
    expectLinearScan(
      (size) => `${'1 luku x'.repeat(Math.ceil(size / 8)).slice(0, size)}\ny`,
      parseProposalChapterMarker,
    );
    expectLinearScan(
      (size) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
      parseProposalChapterMarker,
    );
  }, 0);
});
