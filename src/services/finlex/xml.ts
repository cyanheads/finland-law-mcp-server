/**
 * @fileoverview Ordered Akoma Ntoso elements and legal text as published by Finlex.
 * @module services/finlex/xml
 */
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { DOMParser, type Element, type Node, onWarningStopParsing } from '@xmldom/xmldom';
import { documentUrl } from './routes.js';

const finlexNamespace = 'http://data.finlex.fi/schema/finlex';
const aknNamespace = 'http://docs.oasis-open.org/legaldocml/ns/akn/3.0';

/** Direct AKN children in reading order. Namespace prefixes need not be stable. */
export function children(node: Element | undefined, tag?: string): Element[] {
  if (!node) return [];
  return Array.from(node.children).filter((child) => !tag || child.localName === tag);
}

/** Descendants with the given local name, including Finlex metadata extensions. */
export function desc(node: Element | undefined, tag: string): Element[] {
  return node ? Array.from(node.getElementsByTagNameNS('*', tag)) : [];
}

/** First matching descendant in document order. */
export function first(node: Element | undefined, tag: string): Element | undefined {
  return node?.getElementsByTagNameNS('*', tag).item(0) ?? undefined;
}

/** Read a plain attribute or a Finlex extension attribute by namespace. */
export function attr(node: Element | undefined, name: string): string | undefined {
  if (!node) return undefined;
  return (
    (name.startsWith('finlex:')
      ? node.getAttributeNS(finlexNamespace, name.slice(7))
      : node.getAttribute(name)) ?? undefined
  );
}

/** Inline text with XML indentation folded into spaces. */
export function plain(node: Element | undefined): string {
  return (node?.textContent ?? '').replace(/[\t\r\n ]+/gu, ' ').trim();
}

/** Parse the single expression or the full sequence of manifestations in an AknXmlList. */
export function parseDocuments(xml: string): Element[] {
  if (/<!DOCTYPE\s/iu.test(xml))
    throw serializationError('Unexpected document type declaration in Finlex XML.', {
      reason: 'invalid_finlex_xml',
    });
  let root: Element | null;
  try {
    root = new DOMParser({ locator: false, onError: onWarningStopParsing }).parseFromString(
      xml,
      'application/xml',
    ).documentElement;
  } catch (cause) {
    throw serializationError(
      'Finlex returned malformed XML.',
      { reason: 'invalid_finlex_xml' },
      { cause },
    );
  }
  if (!root)
    throw serializationError('Finlex returned an empty XML document.', {
      reason: 'invalid_finlex_xml',
    });
  const results = children(root, 'Results')[0];
  const wrappers = root.localName === 'AknXmlList' && results ? children(results) : [root];
  return wrappers.map((wrapper) => {
    const document = children(wrapper)[0];
    if (
      wrapper.localName !== 'akomaNtoso' ||
      wrapper.namespaceURI !== aknNamespace ||
      !document?.localName ||
      !['act', 'doc', 'judgment'].includes(document.localName)
    ) {
      throw serializationError('Finlex returned an unrecognized legal document.', {
        reason: 'invalid_finlex_xml',
      });
    }
    return document;
  });
}

/** The expression URI identifies the language and adopted version. */
export function expressionUri(node: Element): string {
  const value = attr(first(first(node, 'FRBRExpression'), 'FRBRuri'), 'value');
  if (!value)
    throw serializationError('Finlex omitted the expression identifier.', {
      reason: 'missing_expression_uri',
    });
  return value;
}

/** Resolve AKN references and media without following links in source documents. */
export function sourceLink(href: string, expression: string): string | undefined {
  let url: URL;
  try {
    if (href.startsWith('/akn/fi/')) url = documentUrl(href);
    else {
      const base = documentUrl(expression).href;
      url = new URL(href, href.startsWith('#') ? base : `${base}/`);
    }
  } catch {
    return undefined;
  }
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? url.href
    : undefined;
}

function element(node: Node): node is Element {
  return node.nodeType === 1;
}

const blocks = new Set([
  'p',
  'block',
  'tblock',
  'hcontainer',
  'content',
  'section',
  'chapter',
  'paragraph',
  'subparagraph',
  'intro',
  'wrapUp',
  'li',
  'tr',
  'introduction',
  'background',
  'arguments',
  'motivation',
  'decision',
]);

function literalMarkdown(text: string): string {
  return text
    .replace(/[\\!*_~`|[\]<>]/gu, '\\$&')
    .replace(/&(?=(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z\d]*);)/gu, '\\&');
}

/** A marker where an amending act leaves out unchanged parts of a provision. */
export function isOmission(node: Element): boolean {
  return node.localName === 'hcontainer' && attr(node, 'name') === 'omission';
}

/**
 * A subsection's number: its printed `<num>`, else the number in its `eId`, else its position
 * when no omission precedes it in its section. Amending acts print a changed subsection after an
 * omission with neither, so its number is unknown.
 */
export function subsectionNumber(node: Element): number | undefined {
  const printed = /^\(?(\d+)(?=[\s).]|$)/u.exec(plain(children(node, 'num')[0]))?.[1];
  const identified = /(?:^|__)subsec_(\d+)(?:v\d{8})?$/u.exec(attr(node, 'eId') ?? '')?.[1];
  const stated = printed ?? identified;
  if (stated) return Number(stated);
  const siblings = children(node.parentElement ?? undefined);
  const preceding = siblings.slice(0, siblings.indexOf(node));
  if (preceding.some(isOmission)) return undefined;
  return preceding.filter((sibling) => sibling.localName === 'subsection').length + 1;
}

/** Label an implicitly numbered subsection with its number when the source establishes it. */
export function subsectionMarker(node: Element): string {
  const number = children(node, 'num').length ? undefined : subsectionNumber(node);
  return number === undefined ? '' : `(${number}) `;
}

/** Preserve mixed-content order, numbered structures, emphasis and source references. */
export function markdown(
  node: Element | undefined,
  expression: string,
  compareWording = false,
  omit?: (node: Element) => boolean,
): string {
  function render(current: Node): string {
    if (!element(current))
      return current.nodeType === 3 || current.nodeType === 4
        ? literalMarkdown((current.nodeValue ?? '').replace(/[\t\n\r ]+/gu, ' '))
        : '';
    if (omit?.(current)) return '';
    if (isOmission(current)) return '\n\n– – –\n\n';
    const tag = current.localName;
    const content = Array.from(current.childNodes, render).join('');
    const inner = content.trim();
    if (tag === 'br') return '\n';
    if (tag === 'i' || tag === 'em') return inner ? `*${inner}*` : '';
    if (tag === 'b' || tag === 'strong') return inner ? `**${inner}**` : '';
    if (tag === 'ref' || tag === 'a' || tag === 'img') {
      const href = attr(current, tag === 'img' ? 'src' : 'href');
      const target = href && sourceLink(href, expression);
      const label = inner || literalMarkdown(attr(current, 'alt') || href || '');
      if (compareWording && tag !== 'img') return label;
      return target ? `${tag === 'img' ? '!' : ''}[${label}](<${target}>)` : label;
    }
    if (tag === 'subsection') return `\n\n${subsectionMarker(current)}${inner}\n\n`;
    if (tag === 'heading' || tag === 'crossHeading' || tag === 'num') return `\n\n${inner}\n\n`;
    if (tag === 'td' || tag === 'th') return `${inner}  `;
    return tag && blocks.has(tag) ? `\n\n${inner}\n\n` : content;
  }
  // Block markers are only meaningful once XML layout has established Markdown line starts.
  return node
    ? render(node)
        .replace(/ *\n */gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim()
        .replace(
          /^(#{1,6}(?=[ \t]|$)|[+-](?=[ \t]|$)|=(?==*$)|-(?=(?:[ \t]*-)+[ \t]*$))/gmu,
          '\\$&',
        )
        .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/gmu, '$1\\$2')
    : '';
}
