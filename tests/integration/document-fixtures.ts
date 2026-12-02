/**
 * @fileoverview Synthetic Finlex XML and HTTP fixtures for document tool contracts.
 * @module tests/integration/document-fixtures
 */

import { createFetchMock, type runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';

export const base = 'https://opendata.finlex.fi/finlex/avoindata/v1';
export const proposalRoot = '/akn/fi/doc/government-proposal';
export const courtRoot = '/akn/fi/doc/supreme-court-precedent';

/** Wrap one synthetic expression in the Finlex Akoma Ntoso envelope. */
export function expression(
  uri: string,
  body: string,
  { meta = '', work = '', format = 'xml' } = {},
) {
  const kind = uri.split('/')[3];
  return `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0">
    <${kind} name="main"><meta><identification source="#finlex">
      <FRBRWork>${work}</FRBRWork>
      <FRBRExpression><FRBRuri value="${uri}"/></FRBRExpression>
      <FRBRManifestation><FRBRformat value="${format}"/></FRBRManifestation>
    </identification>${meta}</meta>${body}</${kind}>
  </akomaNtoso>`;
}

/** Return the XML list companion response in the supplied manifestation order. */
export function page(...expressions: string[]) {
  return new Response(`<AknXmlList><Results>${expressions.join('')}</Results></AknXmlList>`);
}

/** Install a strict fetch fake. The caller restores it after the test. */
export function stubFinlex(routes: Parameters<typeof createFetchMock>[0] = []) {
  const http = createFetchMock(routes, {
    onUnhandled(request) {
      // Statute fixtures have no companion PDF unless a test registers its response.
      if (request.url.startsWith(`${base}/akn/fi/act/`) && request.url.endsWith('/main.pdf')) {
        return new Response(null, { status: 404 });
      }
      throw new Error(`Unexpected Finlex request: ${request.url}`);
    },
  });
  http.install();
  return http;
}

/** Compare the JSON domain payload across both MCP response surfaces. */
export function expectTextParity(run: Awaited<ReturnType<typeof runToolContract>>) {
  expect(run.isError, JSON.stringify(run.structuredContent)).toBeFalsy();
  expect(run.content).toHaveLength(1);
  const [block] = run.content;
  if (block?.type !== 'text') throw new Error('Expected a JSON text result');
  expect(JSON.parse(block.text)).toEqual(run.structuredContent);
}
