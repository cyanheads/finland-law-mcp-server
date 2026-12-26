/**
 * @fileoverview Blank-tolerant optional inputs, language defaults, and schema linting across tools.
 * @module tests/tools/blank-language
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { searchStatutesTool } from '@/mcp-server/tools/definitions/filaw-search-statutes.tool.js';

const languageTools = [
  getDecisionTool,
  getGovernmentProposalTool,
  filawGetProvision,
  filawGetStatute,
  filawListAmendments,
  lookupCitationTool,
  searchDecisionsTool,
  searchGovernmentProposalsTool,
  searchStatutesTool,
] as const;

describe.each(languageTools)('$name language', (tool) => {
  const language = tool.input.shape.language;

  it.each([
    ['', 'fin'],
    ['   ', 'fin'],
    [undefined, 'fin'],
    ['swe', 'swe'],
  ])('reads %j as %s', (value, expected) => {
    expect(language.parse(value)).toBe(expected);
  });

  it('rejects an unsupported language', () => {
    expect(language.safeParse('eng').success).toBe(false);
  });
});

describe('blank-tolerant optional inputs (#74) and blank search text (#54)', () => {
  describe('search tools shared filters', () => {
    const searchCases = [
      { tool: searchStatutesTool, base: {} },
      { tool: searchDecisionsTool, base: { court: 'KKO' as const } },
      { tool: searchGovernmentProposalsTool, base: {} },
    ] as const;

    it.each(searchCases)(
      '$tool.name treats blank and whitespace optional filters as unset',
      ({ tool, base }) => {
        for (const blank of ['', '   ']) {
          const parsed = tool.input.parse({
            ...base,
            language: blank,
            order: blank,
            start_year: blank,
            end_year: blank,
            issued_on: blank,
            published_since: blank,
            limit: blank,
            cursor: blank,
          });
          expect(parsed).toMatchObject({
            language: 'fin',
            order: 'number',
            start_year: undefined,
            end_year: undefined,
            issued_on: undefined,
            published_since: undefined,
            limit: 5,
            cursor: undefined,
          });
        }
        const spelled = tool.input.parse({
          ...base,
          start_year: '2020',
          end_year: '2024',
          limit: '10',
        });
        expect(spelled).toMatchObject({ start_year: 2020, end_year: 2024, limit: 10 });
        for (const bad of ['01', '0', '-1', 'abc']) {
          expect(tool.input.safeParse({ ...base, limit: bad }).success).toBe(false);
        }
        for (const bad of ['01', '0', '999', 'abc']) {
          expect(tool.input.safeParse({ ...base, start_year: bad }).success).toBe(false);
          expect(tool.input.safeParse({ ...base, end_year: bad }).success).toBe(false);
        }
      },
    );

    it('keeps blank title, keyword, and diary_number omitted (#54)', () => {
      for (const blank of ['', '   ']) {
        expect(searchStatutesTool.input.parse({ title: blank, keyword: blank })).toMatchObject({
          title: undefined,
          keyword: undefined,
        });
        expect(
          searchDecisionsTool.input.parse({
            court: 'KKO',
            keyword: blank,
            diary_number: blank,
          }),
        ).toMatchObject({ keyword: undefined, diary_number: undefined });
        expect(searchGovernmentProposalsTool.input.parse({ title: blank })).toMatchObject({
          title: undefined,
        });
      }
    });
  });

  it('handles filaw_search_statutes collection, category, statute_type, and in_force', () => {
    for (const blank of ['', '   ']) {
      expect(
        searchStatutesTool.input.parse({
          collection: blank,
          category: blank,
          statute_type: blank,
          in_force: blank,
        }),
      ).toMatchObject({
        collection: 'consolidated',
        category: undefined,
        statute_type: undefined,
        in_force: undefined,
      });
    }
    expect(
      searchStatutesTool.input.parse({
        collection: 'as_enacted',
        category: 'new_statute',
        in_force: 'true',
      }),
    ).toMatchObject({
      collection: 'as_enacted',
      category: 'new_statute',
      in_force: true,
    });
    expect(searchStatutesTool.input.parse({ in_force: 'false' }).in_force).toBe(false);
    expect(searchStatutesTool.input.safeParse({ in_force: 'yes' }).success).toBe(false);
    expect(searchStatutesTool.input.safeParse({ category: 'bad' }).success).toBe(false);
    expect(searchStatutesTool.input.safeParse({ collection: 'bad' }).success).toBe(false);
  });

  it('handles filaw_search_decisions type and rejects blank required court', () => {
    for (const blank of ['', '   ']) {
      expect(searchDecisionsTool.input.parse({ court: 'KKO', type: blank }).type).toBeUndefined();
      expect(searchDecisionsTool.input.safeParse({ court: blank }).success).toBe(false);
    }
    expect(searchDecisionsTool.input.parse({ court: 'KKO', type: 'precedent' }).type).toBe(
      'precedent',
    );
    expect(searchDecisionsTool.input.safeParse({ court: 'KKO', type: 'bad' }).success).toBe(false);
  });

  it('handles filaw_get_decision decisions[].type and sections, and rejects required blanks', () => {
    for (const blank of ['', '   ']) {
      const parsed = getDecisionTool.input.parse({
        decisions: [{ court: 'KKO', type: blank, year: 2024, number: '12' }],
        sections: blank,
      });
      expect(parsed.decisions[0]).toMatchObject({
        court: 'KKO',
        type: undefined,
        year: 2024,
        number: '12',
      });
      expect(parsed.sections).toBeUndefined();
      expect(
        getDecisionTool.input.safeParse({
          decisions: [{ court: 'KKO', year: 2024, number: blank }],
        }).success,
      ).toBe(false);
      expect(
        getDecisionTool.input.safeParse({
          decisions: [{ court: 'KKO', year: blank, number: '12' }],
        }).success,
      ).toBe(false);
    }
    expect(
      getDecisionTool.input.parse({ decisions: ['KKO:2024:12'], sections: 'decision' }).sections,
    ).toEqual(['decision']);
    expect(
      getDecisionTool.input.parse({ decisions: ['KKO:2024:12'], sections: '  decision  ' })
        .sections,
    ).toEqual(['decision']);
    expect(
      getDecisionTool.input.parse({
        decisions: ['KKO:2024:12'],
        sections: '["decision","motivation"]',
      }).sections,
    ).toEqual(['decision', 'motivation']);
    for (const bad of ['decision,motivation', 'decision\n', '["unknown"]', '{"a":1}']) {
      expect(
        getDecisionTool.input.safeParse({ decisions: ['KKO:2024:12'], sections: bad }).success,
      ).toBe(false);
    }
  });

  it('handles filaw_get_government_proposal part, parent, max_level, and required proposal', () => {
    for (const blank of ['', '   ']) {
      expect(
        getGovernmentProposalTool.input.parse({
          proposal: 'HE 157/2000',
          part: blank,
          parent: blank,
          max_level: blank,
        }),
      ).toMatchObject({
        proposal: 'HE 157/2000',
        part: undefined,
        parent: undefined,
        max_level: undefined,
      });
      expect(getGovernmentProposalTool.input.safeParse({ proposal: blank }).success).toBe(false);
    }
    expect(
      getGovernmentProposalTool.input.parse({
        proposal: 'HE 157/2000',
        parent: 'heading-1',
        max_level: '2',
      }),
    ).toMatchObject({ parent: 'heading-1', max_level: 2 });
    for (const bad of ['0', '01', '-1', 'abc']) {
      expect(
        getGovernmentProposalTool.input.safeParse({ proposal: 'HE 157/2000', max_level: bad })
          .success,
      ).toBe(false);
    }
    expect(
      getGovernmentProposalTool.input.safeParse({ proposal: 'HE 157/2000', parent: 'bad' }).success,
    ).toBe(false);
  });

  it('handles filaw_get_statute collection, asof, version, part, outline, include_evidence, and commencement_labels', () => {
    for (const blank of ['', '   ']) {
      const parsed = filawGetStatute.input.parse({
        statute: '55/2001',
        collection: blank,
        language: blank,
        asof: blank,
        version: blank,
        part: blank,
        outline: blank,
        include_evidence: blank,
        commencement_labels: blank,
      });
      expect(parsed).toMatchObject({
        statute: '55/2001',
        collection: 'consolidated',
        language: 'fin',
        asof: undefined,
        version: undefined,
        part: undefined,
        outline: undefined,
        include_evidence: undefined,
        commencement_labels: undefined,
      });
      expect(filawGetStatute.input.safeParse({ statute: blank }).success).toBe(false);
    }
    expect(filawGetStatute.input.parse({ statute: '55/2001' }).outline).toBeUndefined();
    expect(filawGetStatute.input.parse({ statute: '55/2001', outline: 'chapters' }).outline).toBe(
      'chapters',
    );
    expect(filawGetStatute.input.parse({ statute: '55/2001', outline: 'sections' }).outline).toBe(
      'sections',
    );
    for (const bad of ['summary', 'chapter', 'invalid']) {
      expect(filawGetStatute.input.safeParse({ statute: '55/2001', outline: bad }).success).toBe(
        false,
      );
    }
    expect(
      filawGetStatute.input.parse({
        statute: '55/2001',
        include_evidence: 'true',
        commencement_labels: '20251390',
      }),
    ).toMatchObject({ include_evidence: true, commencement_labels: ['20251390'] });
    expect(
      filawGetStatute.input.parse({
        statute: '55/2001',
        commencement_labels: '  20251390  ',
      }),
    ).toMatchObject({ commencement_labels: ['20251390'] });
    expect(
      filawGetStatute.input.parse({
        statute: '55/2001',
        include_evidence: 'false',
        commencement_labels: '["20251390","20240010"]',
      }),
    ).toMatchObject({ include_evidence: false, commencement_labels: ['20251390', '20240010'] });
    expect(
      filawGetStatute.input.parse({ statute: '55/2001', commencement_labels: [] })
        .commencement_labels,
    ).toEqual([]);
    expect(
      filawGetStatute.input.parse({ statute: '55/2001', commencement_labels: ['', '   '] })
        .commencement_labels,
    ).toEqual(['', '   ']);
    for (const bad of ['yes', '1', '0']) {
      expect(
        filawGetStatute.input.safeParse({ statute: '55/2001', include_evidence: bad }).success,
      ).toBe(false);
    }
    for (const bad of ['20251390,20240010', '20251390\n20240010', '{"a":1}', '[bad']) {
      expect(
        filawGetStatute.input.safeParse({ statute: '55/2001', commencement_labels: bad }).success,
      ).toBe(false);
    }
  });

  it('handles filaw_get_provision selection and structured address optional fields', () => {
    for (const blank of ['', '   ']) {
      const parsed = filawGetProvision.input.parse({
        statute: '55/2001',
        collection: blank,
        language: blank,
        asof: blank,
        version: blank,
        provisions: [{ section: '3', chapter: blank, subsection: blank, item: blank }],
      });
      expect(parsed).toMatchObject({
        statute: '55/2001',
        collection: 'consolidated',
        language: 'fin',
        asof: undefined,
        version: undefined,
        provisions: [{ section: '3', chapter: undefined, subsection: undefined, item: undefined }],
      });
      expect(
        filawGetProvision.input.safeParse({ statute: blank, provisions: ['1 §'] }).success,
      ).toBe(false);
      expect(
        filawGetProvision.input.safeParse({ statute: '55/2001', provisions: [blank] }).success,
      ).toBe(false);
      expect(
        filawGetProvision.input.safeParse({
          statute: '55/2001',
          provisions: [{ section: blank }],
        }).success,
      ).toBe(false);
    }
    expect(
      filawGetProvision.input.parse({
        statute: '55/2001',
        provisions: [{ chapter: '7', section: '3a', subsection: '2', item: '1' }],
      }).provisions,
    ).toEqual([{ chapter: '7', section: '3a', subsection: 2, item: 1 }]);
    for (const bad of ['0', '01', '-1', 'abc']) {
      expect(
        filawGetProvision.input.safeParse({
          statute: '55/2001',
          provisions: [{ section: '3', subsection: bad }],
        }).success,
      ).toBe(false);
      expect(
        filawGetProvision.input.safeParse({
          statute: '55/2001',
          provisions: [{ section: '3', item: bad }],
        }).success,
      ).toBe(false);
    }
  });

  it('handles filaw_list_amendments provision, dates, status, limit, and offset', () => {
    for (const blank of ['', '   ']) {
      const parsed = filawListAmendments.input.parse({
        statute: '55/2001',
        language: blank,
        provision: blank,
        effective_from: blank,
        effective_to: blank,
        status: blank,
        limit: blank,
        offset: blank,
      });
      expect(parsed).toMatchObject({
        statute: '55/2001',
        language: 'fin',
        provision: undefined,
        effective_from: undefined,
        effective_to: undefined,
        status: undefined,
        limit: 25,
        offset: 0,
      });
      expect(
        filawListAmendments.input.parse({
          statute: '55/2001',
          provision: { section: '3', chapter: blank, subsection: blank, item: blank },
        }).provision,
      ).toEqual({ section: '3', chapter: undefined, subsection: undefined, item: undefined });
      expect(filawListAmendments.input.safeParse({ statute: blank }).success).toBe(false);
    }
    expect(
      filawListAmendments.input.parse({
        statute: '55/2001',
        provision: { section: '3', subsection: '2' },
        status: 'in_force',
        limit: '50',
        offset: '0',
      }),
    ).toMatchObject({
      provision: { section: '3', subsection: 2 },
      status: 'in_force',
      limit: 50,
      offset: 0,
    });
    expect(filawListAmendments.input.parse({ statute: '55/2001', offset: '15' }).offset).toBe(15);
    for (const bad of ['0', '01', '-1', 'abc']) {
      expect(filawListAmendments.input.safeParse({ statute: '55/2001', limit: bad }).success).toBe(
        false,
      );
    }
    for (const bad of ['-1', '01', 'abc']) {
      expect(filawListAmendments.input.safeParse({ statute: '55/2001', offset: bad }).success).toBe(
        false,
      );
    }
    expect(
      filawListAmendments.input.safeParse({ statute: '55/2001', status: 'bogus' }).success,
    ).toBe(false);
    expect(
      filawListAmendments.input.safeParse({
        statute: '55/2001',
        provision: { section: '' },
      }).success,
    ).toBe(false);
  });

  it('preserves null-as-absent and spelled-value parsing through parseToolArguments', async () => {
    const aborted = { context: { signal: AbortSignal.abort() } };

    // Valid inputs with null and spelled values pass parseToolArguments and settle as RequestCancelled.
    for (const run of [
      await runToolContract(
        filawGetStatute,
        {
          statute: '55/2001',
          collection: null,
          language: null,
          asof: null,
          version: null,
          part: null,
          outline: null,
          include_evidence: 'true',
          commencement_labels: '20251390',
        } as unknown as z.input<typeof filawGetStatute.input>,
        aborted,
      ),
      await runToolContract(
        filawGetStatute,
        {
          statute: '55/2001',
          outline: '   ',
        } as unknown as z.input<typeof filawGetStatute.input>,
        aborted,
      ),
      await runToolContract(
        filawGetProvision,
        {
          statute: '55/2001',
          collection: '   ',
          asof: null,
          provisions: [{ section: '3', chapter: '', subsection: '2', item: '' }],
        } as unknown as z.input<typeof filawGetProvision.input>,
        aborted,
      ),
      await runToolContract(
        filawListAmendments,
        {
          statute: '55/2001',
          language: '   ',
          provision: null,
          status: '   ',
          limit: '50',
          offset: '0',
        } as unknown as z.input<typeof filawListAmendments.input>,
        aborted,
      ),
    ]) {
      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.RequestCancelled },
      });
    }

    // Invalid nonblank inputs fail parseToolArguments with InvalidParams before handler execution.
    for (const run of [
      await runToolContract(
        filawGetStatute,
        {
          statute: '55/2001',
          outline: 'bad',
        } as unknown as z.input<typeof filawGetStatute.input>,
        aborted,
      ),
      await runToolContract(
        filawGetStatute,
        {
          statute: '55/2001',
          include_evidence: 'yes',
        } as unknown as z.input<typeof filawGetStatute.input>,
        aborted,
      ),
      await runToolContract(
        filawGetStatute,
        {
          statute: '55/2001',
          commencement_labels: '20251390,20240010',
        } as unknown as z.input<typeof filawGetStatute.input>,
        aborted,
      ),
      await runToolContract(
        filawListAmendments,
        {
          statute: '55/2001',
          limit: '01',
        } as unknown as z.input<typeof filawListAmendments.input>,
        aborted,
      ),
      await runToolContract(
        filawListAmendments,
        {
          statute: '55/2001',
          limit: '0',
        } as unknown as z.input<typeof filawListAmendments.input>,
        aborted,
      ),
    ]) {
      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
    }
  });

  it('emits clean native JSON Schema and passes validateDefinitions with zero warnings on statute tools', () => {
    const ownedTools = [filawGetProvision, filawGetStatute, filawListAmendments];

    const statuteSchema = z.toJSONSchema(filawGetStatute.input, {
      io: 'input',
      target: 'draft-2020-12',
    }) as { properties: Record<string, unknown> };
    expect(JSON.stringify(statuteSchema)).not.toContain('anyOf');
    expect(statuteSchema.properties).toMatchObject({
      collection: { type: 'string', enum: ['consolidated', 'as_enacted'] },
      language: { type: 'string', enum: ['fin', 'swe'] },
      outline: { type: 'string', enum: ['sections', 'chapters'] },
      include_evidence: { type: 'boolean' },
      commencement_labels: { type: 'array' },
      asof: { type: 'string', format: 'date' },
    });

    const amendmentsSchema = z.toJSONSchema(filawListAmendments.input, {
      io: 'input',
      target: 'draft-2020-12',
    }) as { properties: Record<string, unknown> };
    expect(amendmentsSchema.properties).toMatchObject({
      status: { type: 'string', enum: ['adopted', 'in_force', 'expired', 'unknown'] },
      limit: { type: 'integer' },
      offset: { type: 'integer' },
      effective_from: { type: 'string', format: 'date' },
      effective_to: { type: 'string', format: 'date' },
    });
    expect(JSON.stringify(amendmentsSchema.properties.status)).not.toContain('anyOf');
    expect(JSON.stringify(amendmentsSchema.properties.limit)).not.toContain('anyOf');

    const lint = validateDefinitions({ tools: ownedTools });
    expect(lint.errors).toEqual([]);
    expect(lint.warnings).toEqual([]);

    const annexOutput = z.toJSONSchema(filawGetStatute.output, {
      io: 'output',
      target: 'draft-2020-12',
    }) as {
      properties: {
        part?: { description?: string };
        annexes?: { items?: { properties?: { editorial_notes?: { description?: string } } } };
      };
    };
    expect(annexOutput.properties.part?.description).toBe(
      'Requested chapter, structural path, annex, or entry_into_force, when supplied.',
    );
    expect(annexOutput.properties.annexes?.items?.properties?.editorial_notes?.description).toBe(
      'Finlex editorial remarks attached to this annex, rendered in Markdown with source links preserved; editorial metadata, not statutory text.',
    );
  });

  it('normalizes NFD strings to NFC before regex/enum checks while keeping clean JSON Schema (#108)', () => {
    const nfdPaatos = 'päätös'.normalize('NFD');
    const nfdTitle = 'maankäyttö'.normalize('NFD');
    const nfdKeyword = 'Työturvallisuus'.normalize('NFD');
    const nfdPart = 'Yleisperustelut ja pääasiallinen sisältö'.normalize('NFD');

    expect(searchStatutesTool.input.parse({ statute_type: nfdPaatos }).statute_type).toBe('päätös');
    expect(searchStatutesTool.input.parse({ title: nfdTitle, keyword: nfdKeyword })).toMatchObject({
      title: 'maankäyttö',
      keyword: 'Työturvallisuus',
    });
    expect(
      searchDecisionsTool.input.parse({ court: 'KKO', keyword: 'Työsopimus'.normalize('NFD') })
        .keyword,
    ).toBe('Työsopimus');
    expect(
      searchGovernmentProposalsTool.input.parse({ title: 'työsopimuslain'.normalize('NFD') }).title,
    ).toBe('työsopimuslain');
    expect(
      getGovernmentProposalTool.input.parse({ proposal: 'HE 1/2025', part: nfdPart }).part,
    ).toBe('Yleisperustelut ja pääasiallinen sisältö');

    // Existing blank/whitespace behavior survives NFC normalization.
    expect(
      searchStatutesTool.input.parse({ statute_type: '  \u00a0 ' }).statute_type,
    ).toBeUndefined();
    expect(searchStatutesTool.input.parse({ title: '  \u00a0 ' }).title).toBeUndefined();
    expect(
      searchStatutesTool.input.safeParse({ statute_type: 'päätös 123'.normalize('NFD') }).success,
    ).toBe(false);

    const searchSchema = z.toJSONSchema(searchStatutesTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(JSON.stringify(searchSchema)).not.toContain('anyOf');
  });
});
