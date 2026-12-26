/**
 * @fileoverview Finlex list and expression retrieval with a bounded parsed-document cache.
 * @module services/finlex/client
 */

import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { DOMImplementation, type Element } from '@xmldom/xmldom';
import { request, responseLimits } from './request.js';
import { collectionUrl, documentPath, documentUrl, expressionKey, type Filters } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import { attr, desc, expressionUri, first, parseDocuments } from './xml.js';

const listSchema = z.array(
  z.object({
    akn_uri: z.string(),
    modified: z.string().optional(),
    status: z.string().optional(),
  }),
);
const maxCacheEntries = 64;
const maxCachedSourceBytes = 24 * 1024 * 1024;
const cacheTtlMs = 600_000;

interface CachedDocument {
  expiresAt: number;
  identity: string;
  node: Element;
  pdf: boolean;
  sourceBytes: number;
}

const documents = new Map<string, CachedDocument>();
const latest = new Map<string, { key: string; expiresAt: number }>();
let cachedSourceBytes = 0;

function readCache(path: string, minVersion?: string): Element | undefined {
  const now = Date.now();
  let key = path;
  if (path.endsWith('@latest')) {
    const resolved = latest.get(path);
    if (!resolved || resolved.expiresAt <= now) return undefined;
    if (minVersion) {
      const cachedLabel = resolved.key.slice(resolved.key.lastIndexOf('@') + 1);
      if (cachedLabel && cachedLabel < minVersion) return undefined;
    }
    key = resolved.key;
  }
  const entry = documents.get(key);
  if (!entry || entry.expiresAt <= now) return undefined;
  documents.delete(key);
  documents.set(key, entry);
  return entry.node;
}

function rememberDocument(
  key: string,
  node: Element,
  sourceBytes: number,
  options: { alias?: string | undefined; fromPage?: boolean } = {},
): Element {
  const date = desc(first(node, 'FRBRExpression'), 'FRBRdate').find(
    (element) => attr(element, 'name') === 'dateConsolidated',
  );
  const identity = `${key}|${attr(date, 'date') ?? ''}`;
  const pdf = attr(first(node, 'FRBRformat'), 'value')?.toLowerCase() === 'pdf';
  // Multi-document pages count manifestations, so a PDF stub can cut off an available XML copy.
  if (options.fromPage && pdf) return node;
  const expiresAt = Date.now() + cacheTtlMs;
  const cached = documents.get(key);
  // An XML manifestation contains the body and metadata of a matching PDF manifestation.
  const preferCachedXml =
    cached?.identity === identity && !cached.pdf && pdf && cached.expiresAt > Date.now();
  let retained = node;
  if (!preferCachedXml && options.fromPage) {
    const owner = new DOMImplementation().createDocument(null, '');
    retained = owner.importNode(node, true);
    owner.appendChild(retained);
  }
  const entry = preferCachedXml
    ? cached
    : { identity, node: retained, pdf, expiresAt, sourceBytes };
  documents.delete(key);
  cachedSourceBytes += entry.sourceBytes - (cached?.sourceBytes ?? 0);
  documents.set(key, entry);
  for (const [oldest, document] of documents) {
    if (documents.size <= maxCacheEntries && cachedSourceBytes <= maxCachedSourceBytes) break;
    documents.delete(oldest);
    cachedSourceBytes -= document.sourceBytes;
  }
  if (options.alias) {
    latest.delete(options.alias);
    latest.set(options.alias, { key, expiresAt });
    for (const oldest of latest.keys()) {
      if (latest.size <= maxCacheEntries) break;
      latest.delete(oldest);
    }
  }
  return entry.node;
}

function parsedKey(node: Element): string {
  const path = documentPath(expressionUri(node));
  if (!path || path.endsWith('@latest')) {
    throw sourceShapeError('Finlex returned an invalid resolved expression URI.');
  }
  return expressionKey(path);
}

/** Retrieve one validated, resolved Finlex expression. An upstream 404 is a lookup miss. */
export async function getDocument(
  uri: string,
  signal: AbortSignal,
  options: { retries?: number; attemptTimeoutMs?: number; minVersion?: string } = {},
): Promise<Element | undefined> {
  signal.throwIfAborted();
  const path = documentPath(uri);
  if (!path) throw invalidParams('Expected a supported Finlex expression URI.');
  const key = expressionKey(path);
  const { minVersion, ...requestOptions } = options;
  const cached = readCache(key, minVersion);
  if (cached) return cached;
  return await request<Element | undefined>(
    documentUrl(path),
    'application/xml',
    signal,
    (body, sizeBytes) => {
      const [node, ...others] = parseDocuments(body);
      if (!node || others.length > 0) {
        throw sourceShapeError('Finlex did not return one document for the expression.');
      }
      const resolved = parsedKey(node);
      const alias = key.endsWith('@latest') ? key : undefined;
      const matching = alias
        ? resolved.slice(0, resolved.lastIndexOf('@') + 1) === alias.slice(0, -6)
        : resolved === key;
      if (!matching)
        throw sourceShapeError('Finlex returned a different expression than requested.');
      return rememberDocument(resolved, node, sizeBytes, { alias });
    },
    { onMissing: () => undefined, limitBytes: responseLimits.expression, ...requestOptions },
  );
}

/** Retrieve a JSON list in source order, keeping the exact AKN URI for keyset pagination. */
export async function listDocuments(
  type: string,
  params: Filters,
  signal: AbortSignal,
  options: { retries?: number; attemptTimeoutMs?: number } = {},
): Promise<{ akn_uri: string; modified?: string; status?: string }[]> {
  return await request(
    collectionUrl(type, params, true),
    'application/json',
    signal,
    (body) => {
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch (cause) {
        throw sourceShapeError('Finlex returned a malformed document list.', undefined, {
          cause,
        });
      }
      const result = listSchema.safeParse(json);
      if (!result.success) throw sourceShapeError('Finlex returned an invalid document list.');
      return result.data.map(({ akn_uri, modified, status }) => {
        const path = documentPath(akn_uri);
        if (path?.split('/')[4] !== type || path.endsWith('@latest')) {
          throw sourceShapeError('Finlex returned an invalid expression URI in its document list.');
        }
        return {
          akn_uri,
          ...(modified !== undefined && { modified }),
          ...(status !== undefined && { status }),
        };
      });
    },
    { limitBytes: responseLimits.list, ...options },
  );
}

/** Retrieve the XML page and cache expressions after validating the entire response. */
export async function pageDocuments(
  type: string,
  params: Filters,
  signal: AbortSignal,
): Promise<Element[]> {
  return await request(
    collectionUrl(type, params, false),
    'application/xml',
    signal,
    (body, sizeBytes) => {
      const nodes = parseDocuments(body);
      const keyed = nodes.map((node) => {
        const key = parsedKey(node);
        if (key.split('/')[4] !== type) {
          throw sourceShapeError('Finlex returned a document outside the requested collection.');
        }
        return { key, node };
      });
      for (const { key, node } of keyed) {
        // Charge the full page as an upper bound on the cached expression's source size.
        // Never bind @latest from list pages: titleContains pages can serve superseded versions.
        rememberDocument(key, node, sizeBytes, { fromPage: true });
      }
      return nodes;
    },
    { limitBytes: responseLimits.page },
  );
}
