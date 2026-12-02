/**
 * @fileoverview Finlex transport and AKN parsing at the outbound HTTP boundary.
 * @module tests/integration/finlex-transport.int.test
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDocument, listDocuments, pageDocuments } from '@/services/finlex/client.js';
import { expressionUri, first, markdown, parseDocuments } from '@/services/finlex/xml.js';

const base = 'https://opendata.finlex.fi/finlex/avoindata/v1';
const proposals = '/akn/fi/doc/government-proposal';
const signal = new AbortController().signal;

function proposal(uri: string, format = 'xml', body = '<p>Perustelut.</p>'): string {
  return `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0">
    <doc name="main">
      <meta><identification source="#organization_fi.finlex">
        <FRBRExpression><FRBRuri value="${uri}"/></FRBRExpression>
        <FRBRManifestation><FRBRformat value="${format}"/></FRBRManifestation>
      </identification></meta>
      <mainBody>${body}</mainBody>
    </doc>
  </akomaNtoso>`;
}

function stubFetch(...responses: Response[]) {
  const http = vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected Finlex request');
    return response;
  });
  vi.stubGlobal('fetch', http);
  return http;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Finlex transport', () => {
  it('keeps both manifestations in source order and prefers the cached XML expression', async () => {
    const uri = `${proposals}/2025/199/fin@`;
    const pdf = proposal(uri, 'pdf', '<componentRef showAs="main.pdf" src="main.pdf"/>');
    const xml = proposal(uri);
    const http = stubFetch(
      new Response(`<AknXmlList><Results>${xml}${pdf}</Results></AknXmlList>`),
    );
    const nodes = await pageDocuments('government-proposal', { limit: 2 }, signal);
    expect(nodes.map(expressionUri)).toEqual([uri, uri]);
    expect(first(nodes[1], 'componentRef')?.getAttribute('src')).toBe('main.pdf');
    const cached = await getDocument(uri, signal);
    expect(markdown(first(cached, 'mainBody'), uri)).toBe('Perustelut.');
    expect(http).toHaveBeenCalledTimes(1);
    expect(http.mock.calls[0]?.[0]).toEqual(new URL(`${base + proposals}?limit=2`));
    expect(http.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'manual',
      headers: {
        Accept: 'application/xml',
        'Accept-Encoding': 'gzip',
        'User-Agent': expect.stringContaining('finland-law-mcp-server'),
      },
    });
  });

  it('keeps the exact upstream list boundary and never forwards the list-only filter to XML', async () => {
    const path = '/akn/fi/doc/government-proposal/2002/13/fin@';
    const exact = base + path;
    const http = stubFetch(
      Response.json([{ akn_uri: exact }]),
      Response.json([]),
      new Response('<AknXmlList><Results/></AknXmlList>'),
    );
    const options = { limit: 1, sortBy: 'number', documentNumber: '13' };
    const firstPage = await listDocuments('government-proposal', options, signal);
    expect(firstPage).toEqual([{ akn_uri: exact }]);
    const next = { ...options, lastSeen: firstPage[0]?.akn_uri };
    await expect(listDocuments('government-proposal', next, signal)).resolves.toEqual([]);
    await expect(pageDocuments('government-proposal', next, signal)).resolves.toEqual([]);
    expect(http.mock.calls.map(([url]) => String(url))).toEqual([
      `${base + proposals}/list?limit=1&sortBy=number&documentNumber=13`,
      `${base + proposals}/list?limit=1&sortBy=number&documentNumber=13&lastSeen=${encodeURIComponent(path)}`,
      `${base + proposals}?limit=1&sortBy=number&lastSeen=${encodeURIComponent(path)}`,
    ]);
  });

  it('binds latest to the resolved adoption label and expires it independently of exact routing', async () => {
    vi.useFakeTimers();
    const statute = '/akn/fi/act/statute-consolidated/2001/55/fin@';
    const latest = `${statute}latest`;
    const firstLabel = `${statute}20240248`;
    const nextLabel = `${statute}20250249`;
    const statuteXml = (uri: string) =>
      proposal(uri).replace('<doc ', '<act ').replace('</doc>', '</act>');
    const http = stubFetch(
      new Response(statuteXml(firstLabel)),
      new Response(statuteXml(nextLabel)),
    );
    const current = await getDocument(latest, signal);
    expect(current && expressionUri(current)).toBe(firstLabel);
    expect(await getDocument(firstLabel, signal)).toBe(current);
    vi.advanceTimersByTime(600_001);
    const updated = await getDocument(latest, signal);
    expect(updated && expressionUri(updated)).toBe(nextLabel);
    expect(http.mock.calls.map(([url]) => String(url))).toEqual([base + latest, base + latest]);
  });

  it('treats expression 404 as a miss and refuses malformed XML and list failures without retry', async () => {
    const uri = `${proposals}/2010/11/fin@`;
    const http = stubFetch(
      new Response(null, { status: 404 }),
      new Response('<akomaNtoso>'),
      new Response('<error>Unsupported filter</error>', { status: 400 }),
    );
    await expect(getDocument(uri, signal)).resolves.toBeUndefined();
    await expect(getDocument(uri, signal)).rejects.toMatchObject({
      data: { reason: 'invalid_finlex_xml' },
    });
    await expect(listDocuments('government-proposal', {}, signal)).rejects.toThrow();
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('rejects a malformed JSON list and a mismatched document identity without caching either', async () => {
    const requested = `${proposals}/2010/22/fin@`;
    const mismatched = `${proposals}/2010/23/fin@`;
    const http = stubFetch(
      new Response('[{"akn_uri":'),
      new Response(proposal(mismatched)),
      new Response(proposal(requested)),
    );
    await expect(listDocuments('government-proposal', {}, signal)).rejects.toThrow(
      'malformed document list',
    );
    await expect(getDocument(requested, signal)).rejects.toThrow('different expression');
    const doc = await getDocument(requested, signal);
    expect(doc && expressionUri(doc)).toBe(requested);
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('does not send unsupported routes, filters, or continuations to Finlex', async () => {
    const http = stubFetch();
    await expect(
      getDocument(`https://example.test${proposals}/2010/11/fin@`, signal),
    ).rejects.toThrow();
    await expect(
      listDocuments('government-proposal', { keyword: 'Tieto' }, signal),
    ).rejects.toThrow();
    await expect(
      listDocuments(
        'government-proposal',
        { lastSeen: '/akn/fi/act/statute/2001/55/fin@' },
        signal,
      ),
    ).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it('retries a 429 and a failed body read under one request', async () => {
    vi.useFakeTimers();
    const uri = `${proposals}/2011/12/fin@`;
    const unreadable = new ReadableStream({
      start(controller) {
        controller.error(new TypeError('Source connection closed'));
      },
    });
    const http = stubFetch(
      new Response(null, { status: 429, headers: { 'Retry-After': '2' } }),
      new Response(unreadable),
      new Response(proposal(uri)),
    );
    const assertion = expect(getDocument(uri, signal)).resolves.toBeDefined();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(http).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await assertion;
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('keeps cancellation of a pending document read isolated from another caller', async () => {
    const uri = `${proposals}/2012/13/fin@`;
    const firstCaller = new AbortController();
    const received = Promise.withResolvers<void>();
    const http = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        received.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      })
      .mockResolvedValueOnce(new Response(proposal(uri)));
    vi.stubGlobal('fetch', http);
    const cancelled = expect(getDocument(uri, firstCaller.signal)).rejects.toThrow(
      'First caller stopped',
    );
    await received.promise;
    const other = getDocument(uri, signal);
    firstCaller.abort(new DOMException('First caller stopped', 'AbortError'));
    await cancelled;
    const doc = await other;
    expect(doc && expressionUri(doc)).toBe(uri);
    expect(http).toHaveBeenCalledTimes(2);
  });
});

describe('Akoma Ntoso parsing', () => {
  it('retains reading order, numbered nested text, and source link targets', () => {
    const uri = `${proposals}/2013/13/fin@`;
    const raw =
      '<section><num>3 §</num><heading>Soveltaminen</heading><subsection><p>Ennen <i>korostusta</i> ja <ref href="/akn/fi/act/statute/2001/55/fin@">lakia</ref>.</p></subsection><subsection><p><b>Jälkeen</b><br/><img src="kuva.png" alt="Kuva"/></p></subsection></section>';
    const [doc] = parseDocuments(proposal(uri, 'xml', raw));
    expect(markdown(first(doc, 'mainBody'), uri)).toBe(
      `3 §\n\nSoveltaminen\n\n(1) Ennen *korostusta* ja [lakia](<${base}/akn/fi/act/statute/2001/55/fin@>).\n\n(2) **Jälkeen**\n![Kuva](<${base}${uri}/kuva.png>)`,
    );
  });

  it('rejects DTDs and drops non-web reference destinations', () => {
    expect(() => parseDocuments('<!DOCTYPE akomaNtoso><akomaNtoso/>')).toThrow('document type');
    const uri = `${proposals}/2014/13/fin@`;
    const [doc] = parseDocuments(
      proposal(uri, 'xml', '<p>Katso <ref href="file:///law.txt">asiakirja</ref>.</p>'),
    );
    expect(markdown(first(doc, 'mainBody'), uri)).toBe('Katso asiakirja.');
  });
});
