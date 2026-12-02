/**
 * @fileoverview Finlex list and expression retrieval with a bounded parsed-document cache.
 * @module services/finlex/client
 */

import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { request } from './request.js';
import { collectionUrl, documentPath, documentUrl, expressionKey, type Filters } from './routes.js';
import { attr, desc, expressionUri, first, parseDocuments } from './xml.js';

export { documentPath } from './routes.js';

const listSchema = z.array(z.object({ akn_uri: z.string(), status: z.string().optional() }));
const maxCacheEntries = 64;
const cacheTtlMs = 600_000;

interface CachedDocument {
  expiresAt: number;
  identity: string;
  node: Element;
  pdf: boolean;
}

const documents = new Map<string, CachedDocument>();
const latest = new Map<string, { key: string; expiresAt: number }>();

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= maxCacheEntries) break;
    map.delete(oldest);
  }
}

function readCache(path: string): Element | undefined {
  const now = Date.now();
  let key = path;
  if (path.endsWith('@latest')) {
    const resolved = latest.get(path);
    if (!resolved || resolved.expiresAt <= now) return undefined;
    key = resolved.key;
  }
  const entry = documents.get(key);
  if (!entry || entry.expiresAt <= now) return undefined;
  remember(documents, key, entry);
  return entry.node;
}

function rememberDocument(key: string, node: Element, alias?: string): Element {
  const date = desc(first(node, 'FRBRExpression'), 'FRBRdate').find(
    (element) => attr(element, 'name') === 'dateConsolidated',
  );
  const identity = `${key}|${attr(date, 'date') ?? ''}`;
  const pdf = attr(first(node, 'FRBRformat'), 'value') === 'pdf';
  const expiresAt = Date.now() + cacheTtlMs;
  const cached = documents.get(key);
  // An XML manifestation contains the body and metadata of a matching PDF manifestation.
  const entry =
    cached?.identity === identity && !cached.pdf && pdf && cached.expiresAt > Date.now()
      ? cached
      : { identity, node, pdf, expiresAt };
  remember(documents, key, entry);
  if (alias) remember(latest, alias, { key, expiresAt });
  return entry.node;
}

function parsedKey(node: Element): string {
  const path = documentPath(expressionUri(node));
  if (!path || path.endsWith('@latest')) {
    throw serializationError('Finlex returned an invalid resolved expression URI.');
  }
  return expressionKey(path);
}

/** Retrieve one validated, resolved Finlex expression. An upstream 404 is a lookup miss. */
export async function getDocument(uri: string, signal: AbortSignal): Promise<Element | undefined> {
  signal.throwIfAborted();
  const path = documentPath(uri);
  if (!path) throw invalidParams('Expected a supported Finlex expression URI.');
  const key = expressionKey(path);
  const cached = readCache(key);
  if (cached) return cached;
  return await request<Element | undefined>(
    documentUrl(path),
    'application/xml',
    signal,
    (body) => {
      const [node, ...others] = parseDocuments(body);
      if (!node || others.length > 0) {
        throw serializationError('Finlex did not return one document for the expression.');
      }
      const resolved = parsedKey(node);
      const alias = key.endsWith('@latest') ? key : undefined;
      const matching = alias
        ? resolved.slice(0, resolved.lastIndexOf('@') + 1) === alias.slice(0, -6)
        : resolved === key;
      if (!matching)
        throw serializationError('Finlex returned a different expression than requested.');
      return rememberDocument(resolved, node, alias);
    },
    () => undefined,
  );
}

/** Retrieve a JSON list in source order, keeping the exact AKN URI for keyset pagination. */
export async function listDocuments(
  type: string,
  params: Filters,
  signal: AbortSignal,
): Promise<{ akn_uri: string; status?: string }[]> {
  return await request(collectionUrl(type, params, true), 'application/json', signal, (body) => {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch (cause) {
      throw serializationError('Finlex returned a malformed document list.', undefined, { cause });
    }
    const result = listSchema.safeParse(json);
    if (!result.success) throw serializationError('Finlex returned an invalid document list.');
    return result.data.map(({ akn_uri, status }) => {
      const path = documentPath(akn_uri);
      if (path?.split('/')[4] !== type || path.endsWith('@latest')) {
        throw serializationError('Finlex returned an invalid expression URI in its document list.');
      }
      return { akn_uri, ...(status !== undefined && { status }) };
    });
  });
}

/** Retrieve the XML page and cache expressions after validating the entire response. */
export async function pageDocuments(
  type: string,
  params: Filters,
  signal: AbortSignal,
): Promise<Element[]> {
  return await request(collectionUrl(type, params, false), 'application/xml', signal, (body) => {
    const nodes = parseDocuments(body);
    const keyed = nodes.map((node) => {
      const key = parsedKey(node);
      if (key.split('/')[4] !== type) {
        throw serializationError('Finlex returned a document outside the requested collection.');
      }
      return { key, node };
    });
    for (const { key, node } of keyed) {
      const expression = key.slice(key.lastIndexOf('/') + 1);
      const alias = `${key.slice(0, key.lastIndexOf('@') + 1)}latest`;
      rememberDocument(
        key,
        node,
        params.langAndVersion === `${expression.split('@')[0]}@latest` ? alias : undefined,
      );
    }
    return nodes;
  });
}
