/**
 * @fileoverview Every tool reads a blank language, as form clients send it, as the Finnish default.
 * @module tests/tools/blank-language
 */
import { describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { searchStatutesTool } from '@/mcp-server/tools/definitions/filaw-search-statutes.tool.js';

describe.each([
  getDecisionTool,
  getGovernmentProposalTool,
  filawGetStatute,
  lookupCitationTool,
  searchDecisionsTool,
  searchGovernmentProposalsTool,
  searchStatutesTool,
])('$name language', (tool) => {
  const language = tool.input.shape.language;

  it.each([
    ['', 'fin'],
    [undefined, 'fin'],
    ['swe', 'swe'],
  ])('reads %j as %s', (value, expected) => {
    expect(language.parse(value)).toBe(expected);
  });

  it('rejects an unsupported language', () => {
    expect(language.safeParse('eng').success).toBe(false);
  });
});
