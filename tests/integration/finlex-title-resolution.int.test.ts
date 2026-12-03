/**
 * @fileoverview Exercise exact-title lookup and its continuation boundary on Finlex list pages.
 * @module tests/integration/finlex-title-resolution.int.test
 */

import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { expectTextParity, expression } from './document-fixtures.js';

const title = 'Koeasetuksen muuttamisesta';

async function lookupTitle(year: number, count: number) {
  const paths = Array.from(
    { length: count },
    (_, i) => `/akn/fi/act/statute/${year}/${i + 1}/fin@`,
  );
  const cursors: (string | null)[] = [];
  let documents = 0;
  const http = createFetchMock([], {
    onUnhandled(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/list')) {
        expect(url.searchParams.get('titleContains')).toBe(title);
        const cursor = url.searchParams.get('lastSeen');
        cursors.push(cursor);
        const offset = cursor === null ? 0 : paths.indexOf(cursor) + 1;
        if (cursor !== null && offset === 0) throw new Error('Invalid continuation path.');
        return Response.json(
          paths
            .slice(offset, offset + 10)
            .map((path) => ({ akn_uri: `http://data.finlex.fi${path}` })),
        );
      }
      const path = url.pathname.slice(url.pathname.indexOf('/akn/'));
      if (!paths.includes(path)) throw new Error(`Unexpected expression: ${path}`);
      documents++;
      const name = path === paths.at(-1) ? title : `${title} ja voimaantulosta`;
      return new Response(
        expression(path, `<preface><p><docTitle>${name}</docTitle></p></preface>`),
      );
    },
  });
  http.install();
  try {
    const run = await runToolContract(lookupCitationTool, { citations: [`SK ${title}`] });
    expectTextParity(run);
    return { result: run.structuredContent, cursors, documents };
  } finally {
    http.restore();
  }
}

describe('exact statute titles', () => {
  it('resolves the last exact match in a complete three-page result', async () => {
    const { result, cursors, documents } = await lookupTitle(1927, 30);
    expect(result).toMatchObject({ results: [{ status: 'found', number: '30/1927' }] });
    expect(cursors).toEqual([
      null,
      '/akn/fi/act/statute/1927/10/fin@',
      '/akn/fi/act/statute/1927/20/fin@',
      '/akn/fi/act/statute/1927/30/fin@',
    ]);
    expect(documents).toBe(30);
  });

  it('reports a broad title without returning partial evidence or fetching individual acts', async () => {
    const { result, cursors, documents } = await lookupTitle(1928, 31);
    expect(result).toMatchObject({
      results: [
        {
          status: 'not_found',
          stage: 'lookup',
          guidance: expect.stringContaining('filaw_search_statutes'),
        },
      ],
    });
    expect(cursors).toHaveLength(4);
    expect(documents).toBe(0);
  });
});
