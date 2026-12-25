/**
 * @fileoverview Finlex transport and AKN parsing at the outbound HTTP boundary.
 * @module tests/integration/finlex-transport.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { getDocument, listDocuments, pageDocuments } from '@/services/finlex/client.js';
import {
  children,
  expressionUri,
  first,
  isNoteAuthorial,
  isProvenAlternativeGroup,
  markdown,
  parseDocuments,
  plain,
  prefixSubsectionMarker,
} from '@/services/finlex/xml.js';
import { expectTextParity } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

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
});

describe('Finlex transport', () => {
  it('admits a bounded queue and tells an overloaded caller when to retry', async () => {
    vi.setTimerTickMode('manual');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => Response.json([])),
    );
    const admitted = Promise.all(
      Array.from({ length: 58 }, () => listDocuments('government-proposal', {}, signal)),
    );
    const overflow = runToolContract(searchGovernmentProposalsTool, {});
    await vi.runAllTimersAsync();
    expect(await admitted).toEqual(Array.from({ length: 58 }, () => []));
    const failure = await overflow;
    expect(failure).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.RateLimited,
          data: { reason: 'pacer_shed', shedKind: 'queue_full', retryAfter: expect.any(Number) },
        },
      },
    });
    expect(JSON.stringify(failure.content)).toContain('queue is full');
  });

  it('terminates an oversized expression read with actionable source coverage on both surfaces', async () => {
    const uri = `${proposals}/2017/18/fin@`;
    const prefix = new TextEncoder().encode(
      proposal(uri).replace('</doc>\n  </akomaNtoso>', '<!--'),
    );
    const padding = new Uint8Array(8 * 1024 * 1024).fill(32);
    const suffix = new TextEncoder().encode('--></doc></akomaNtoso>');
    const cancelled = vi.fn();
    let chunk = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const value = [prefix, padding, suffix][chunk++];
        if (value) controller.enqueue(value);
        else controller.close();
      },
      cancel: cancelled,
    });
    const http = stubFetch(new Response(stream, { headers: { 'Content-Length': '40' } }));
    const result = await runToolContract(lookupCitationTool, { citations: ['HE 18/2017'] });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.SerializationError,
          data: {
            reason: 'finlex_response_too_large',
            limitBytes: 8 * 1024 * 1024,
            retryable: false,
          },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('Open the original document in Finlex');
    expect(cancelled).toHaveBeenCalledOnce();
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('reads an exact-limit JSON list and rejects the next byte before parsing', async () => {
    const limit = 256 * 1024;
    const exact = '[]'.padEnd(limit, ' ');
    const http = stubFetch(new Response(exact), new Response(`${exact} `));
    const accepted = await runToolContract(searchGovernmentProposalsTool, {});
    expectTextParity(accepted);
    expect(accepted.structuredContent).toMatchObject({ items: [], limit: 5 });
    const oversized = await runToolContract(searchGovernmentProposalsTool, {});
    expect(oversized).toMatchObject({
      isError: true,
      structuredContent: {
        error: { data: { reason: 'finlex_response_too_large', limitBytes: limit } },
      },
    });
    expect(JSON.stringify(oversized.content)).toContain('narrow the search filters');
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('hydrates an oversized full XML page from its complete list without dropping rows or continuation', async () => {
    const uris = Array.from({ length: 10 }, (_, index) => `${proposals}/2016/${index + 1}/fin@`);
    const suffix = uris.map((uri) => proposal(uri)).join('');
    const http = stubFetch(
      Response.json(uris.map((akn_uri) => ({ akn_uri }))),
      new Response(
        `<AknXmlList><!--${' '.repeat(16 * 1024 * 1024)}--><Results>${suffix}</Results></AknXmlList>`,
      ),
      ...uris.map((uri) => new Response(proposal(uri))),
      Response.json([]),
    );
    const first = await runToolContract(searchGovernmentProposalsTool, { limit: 10 });
    expectTextParity(first);
    const payload = searchGovernmentProposalsTool.output.parse(first.structuredContent);
    expect(payload.items.map((item) => item.uri)).toEqual(uris);
    expect(payload.next_cursor).toEqual(expect.any(String));
    expect(http).toHaveBeenCalledTimes(12);
    const next = await runToolContract(searchGovernmentProposalsTool, {
      limit: 10,
      cursor: payload.next_cursor,
    });
    expectTextParity(next);
    expect(next.structuredContent).toMatchObject({ items: [], limit: 10 });
    expect(http).toHaveBeenCalledTimes(13);
  });

  it('paces a full search and continuation before releasing a 25-citation batch through a shared cooldown', async () => {
    vi.setTimerTickMode('manual');
    const list = Array.from({ length: 10 }, (_, index) => `${proposals}/2019/${index + 1}/fin@`);
    const citations = Array.from({ length: 25 }, (_, index) => `HE ${index + 1}/2020`);
    const started: number[] = [];
    let blockedUntil = 0;
    let retryAfterIssued = false;
    const http = vi.fn<typeof fetch>(async (input) => {
      const now = Date.now();
      const previous = started.at(-1);
      started.push(now);
      if ((previous !== undefined && now - previous < 1_000) || now < blockedUntil) {
        return new Response(null, { status: 429, headers: { 'Retry-After': '3' } });
      }
      const url = new URL(String(input));
      if (url.pathname.endsWith('/list')) {
        return Response.json(
          url.searchParams.has('lastSeen') ? [] : list.map((akn_uri) => ({ akn_uri })),
        );
      }
      if (url.pathname === base.slice('https://opendata.finlex.fi'.length) + proposals) {
        return new Response(
          `<AknXmlList><Results>${list.map((uri) => proposal(uri)).join('')}</Results></AknXmlList>`,
        );
      }
      if (!retryAfterIssued) {
        retryAfterIssued = true;
        blockedUntil = now + 3_000;
        return new Response(null, { status: 429, headers: { 'Retry-After': '3' } });
      }
      return new Response(proposal(url.pathname.slice(url.pathname.indexOf('/akn/'))));
    });
    vi.stubGlobal('fetch', http);
    const first = runToolContract(searchGovernmentProposalsTool, { limit: 10 });
    await vi.runAllTimersAsync();
    const page = await first;
    expectTextParity(page);
    const payload = searchGovernmentProposalsTool.output.parse(page.structuredContent);
    expect(payload.items.map((item) => item.uri)).toEqual(list);
    expect(payload.next_cursor).toEqual(expect.any(String));

    const next = runToolContract(searchGovernmentProposalsTool, {
      limit: 10,
      cursor: payload.next_cursor,
    });
    await vi.runAllTimersAsync();
    const continuation = await next;
    expectTextParity(continuation);
    expect(continuation.structuredContent).toMatchObject({ items: [], limit: 10 });
    expect(
      searchGovernmentProposalsTool.output.parse(continuation.structuredContent).next_cursor,
    ).toBeUndefined();
    const read = runToolContract(lookupCitationTool, { citations });
    await vi.runAllTimersAsync();
    const result = await read;
    expectTextParity(result);
    expect(lookupCitationTool.output.parse(result.structuredContent).results).toMatchObject(
      citations.map((citation, index) => ({
        citation,
        status: 'found',
        uri: `${proposals}/2020/${index + 1}/fin@`,
      })),
    );
    expect(started.slice(1).map((now, index) => now - (started[index] ?? now))).toEqual([
      1_000,
      1_000,
      1_000,
      3_000,
      ...Array(24).fill(1_000),
    ]);
  });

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
    expect(cached?.ownerDocument).not.toBe(nodes[0]?.ownerDocument);
    expect(cached?.ownerDocument?.documentElement).toBe(cached);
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

  it('bounds the shared cooldown when Finlex asks the throttled caller to wait longer', async () => {
    vi.setTimerTickMode('manual');
    const uri = `${proposals}/2021/17/fin@`;
    const start = Date.now();
    const started: number[] = [];
    const http = vi.fn<typeof fetch>(async (input) => {
      started.push(Date.now() - start);
      if (String(input) === base + uri) return new Response(proposal(uri));
      return new Response(null, { status: 429, headers: { 'Retry-After': '99' } });
    });
    vi.stubGlobal('fetch', http);

    const throttled = runToolContract(searchGovernmentProposalsTool, {});
    const queued = runToolContract(lookupCitationTool, { citations: ['HE 17/2021'] });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(started).toEqual([0]);
    const failure = await throttled;
    expect(failure).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.RateLimited, data: { retryAfter: '99' } },
      },
    });
    expect(JSON.stringify(failure.content)).toContain('429');
    await vi.advanceTimersByTimeAsync(1);
    const batch = await queued;
    expectTextParity(batch);
    expect(batch.structuredContent).toMatchObject({ results: [{ status: 'found', uri }] });
    expect(started).toEqual([0, 10_000]);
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
    vi.setTimerTickMode('manual');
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

  it('leaves plain() text extraction and statute noteAuthorial hcontainers intact', () => {
    const uri = '/akn/fi/act/statute-consolidated/2014/1015/fin@';
    const [doc] = parseDocuments(
      proposal(
        uri,
        'xml',
        '<section><num>1 §</num><subsection><content><p>10<sup>24</sup> ja CO<sub>2</sub>.</p></content></subsection><hcontainer name="noteAuthorial"><content><p>Aiempi sanamuoto kuuluu:</p></content></hcontainer></section>',
      ),
    );
    const body = first(doc, 'mainBody');
    expect(plain(first(body, 'p'))).toBe('1024 ja CO2.');
    expect(markdown(first(body, 'hcontainer'), uri)).toBe('Aiempi sanamuoto kuuluu:');
  });

  it('renders non-empty sup and sub as inline HTML in prose, emphasis, and compareWording (#66)', () => {
    const uri = '/akn/fi/act/statute-consolidated/2014/1015/fin@';
    const raw = `<section>
      <subsection><content><p>
        Dalton on 1/12 sen atomin massasta, jonka ytimenä on
        <sup>12</sup>
        C nuklidi. Lämpötila <i>T<sub>0</sub></i> ja <i>T</i>
        <sub>0</sub> = 273,15 K. Arvo 10<sup>5 </sup> ja tyhjä <sup>   </sup><sub/>.
      </p></content></subsection>
      <subsection><content><p>Ehto a &lt; b ja <sup>x &lt; y</sup> sekä <ref href="/akn/fi/act/statute/2001/55/fin@">10<sup>-6</sup></ref>.</p></content></subsection>
    </section>`;
    const [doc] = parseDocuments(proposal(uri, 'xml', raw));
    const body = first(doc, 'mainBody');
    expect(markdown(body, uri)).toBe(
      [
        '(1) Dalton on 1/12 sen atomin massasta, jonka ytimenä on <sup>12</sup> C nuklidi. Lämpötila *T<sub>0</sub>* ja *T* <sub>0</sub> = 273,15 K. Arvo 10<sup>5</sup> ja tyhjä .',
        `(2) Ehto a \\< b ja <sup>x \\< y</sup> sekä [10<sup>-6</sup>](<${base}/akn/fi/act/statute/2001/55/fin@>).`,
      ].join('\n\n'),
    );
    expect(markdown(body, uri, true)).toBe(
      [
        '(1) Dalton on 1/12 sen atomin massasta, jonka ytimenä on <sup>12</sup> C nuklidi. Lämpötila *T<sub>0</sub>* ja *T* <sub>0</sub> = 273,15 K. Arvo 10<sup>5</sup> ja tyhjä .',
        '(2) Ehto a \\< b ja <sup>x \\< y</sup> sekä 10<sup>-6</sup>.',
      ].join('\n\n'),
    );
    const [left] = parseDocuments(proposal(uri, 'xml', '<p>10<sup>2</sup>3</p>'));
    const [right] = parseDocuments(proposal(uri, 'xml', '<p>102<sup>3</sup></p>'));
    expect(markdown(first(left, 'mainBody'), uri, true)).not.toBe(
      markdown(first(right, 'mainBody'), uri, true),
    );
  });

  it('renders tables with captions, empty cells, spans, ragged headers, and subsection markers (#67)', () => {
    const uri = '/akn/fi/act/statute-consolidated/2014/1015/fin@';
    // 1015/2014 2:4 caption + 3:7 leading/middle empty cells & <ref> + 3:9 sup in cell
    const statuteTables = `<section>
      <subsection><content><table>
        <caption>Taulukko 1.</caption>
        <tr><td><p>Suure</p></td><td><p>Yksikkö</p></td><td><p>Tunnus</p></td><td><p>Selitys</p></td></tr>
        <tr><td><p>aika</p></td><td><p>minuutti</p></td><td><p>min</p></td><td><p>1 min = 60 s</p></td></tr>
        <tr><td><p/></td><td><p>tunti</p></td><td><p>h</p></td><td><p>1 h = 60 min</p></td></tr>
        <tr><td><p>tasokulma</p></td><td><p>kierros</p></td><td><p/></td><td><p>1 ″ = <ref href="/akn/fi/act/statute/1960/1">(1/60)</ref>′</p></td></tr>
        <tr><td><p>etuliite</p></td><td><p>jotta</p></td><td><p>Y</p></td><td><p>10<sup>24</sup> ja 10<sup>-19 </sup></p></td></tr>
      </table></content></subsection>
      <subsection><content><table>
        <tr><td><p>Suure</p></td><td><p>Yksikkö</p></td></tr>
        <tr><td><p/></td><td><p>tunti</p></td></tr>
      </table></content></subsection>
    </section>`;
    const [doc1] = parseDocuments(proposal(uri, 'xml', statuteTables));
    const body1 = first(doc1, 'mainBody');
    expect(markdown(body1, uri)).toBe(
      [
        '(1) Taulukko 1.',
        [
          '| Suure | Yksikkö | Tunnus | Selitys |',
          '| --- | --- | --- | --- |',
          '| aika | minuutti | min | 1 min = 60 s |',
          '| | tunti | h | 1 h = 60 min |',
          `| tasokulma | kierros | | 1 ″ = [(1/60)](<${base}/akn/fi/act/statute/1960/1>)′ |`,
          '| etuliite | jotta | Y | 10<sup>24</sup> ja 10<sup>-19</sup> |',
        ].join('\n'),
        '(2)',
        ['| Suure | Yksikkö |', '| --- | --- |', '| | tunti |'].join('\n'),
      ].join('\n\n'),
    );
    expect(markdown(body1, uri, true)).toContain('| tasokulma | kierros | | 1 ″ = (1/60)′ |');

    // 378/1940 14 § intro paragraph before table + NBSP inside numbers
    const [taxDoc] = parseDocuments(
      proposal(
        '/akn/fi/act/statute-consolidated/1940/378/fin@',
        'xml',
        `<subsection><content>
          <p>Perintöveroa maksetaan I veroluokassa seuraavan asteikon mukaan:</p>
          <table>
            <tr><td><p>Verotettavan osuuden arvo euroina</p></td><td><p>Veron vakioerä</p></td><td><p>Veroprosentti</p></td></tr>
            <tr><td><p>30\u00A0000–40\u00A0000</p></td><td><p>100</p></td><td><p>7</p></td></tr>
          </table>
        </content></subsection>`,
      ),
    );
    expect(
      markdown(first(taxDoc, 'mainBody'), '/akn/fi/act/statute-consolidated/1940/378/fin@'),
    ).toBe(
      [
        '(1) Perintöveroa maksetaan I veroluokassa seuraavan asteikon mukaan:',
        [
          '| Verotettavan osuuden arvo euroina | Veron vakioerä | Veroprosentti |',
          '| --- | --- | --- |',
          '| 30\u00A0000–40\u00A0000 | 100 | 7 |',
        ].join('\n'),
      ].join('\n\n'),
    );

    // 1281/2003 colspan="2" and HE 107/2024 ragged 2-cell header over 3-cell rows
    const [colspanDoc] = parseDocuments(
      proposal(
        uri,
        'xml',
        `<table>
          <tr><td><p>Auton CO2-päästöt</p></td><td colspan="2"><p>Veron määrä</p></td></tr>
          <tr><td><p>g/km</p></td><td><p>senttiä/päivä</p></td><td><p>euroa/365 päivää</p></td></tr>
        </table>
        <table>
          <tr><td><p>Auton CO2-päästöt</p></td><td><p>Veron määrä</p></td></tr>
          <tr><td><p>g/km</p></td><td><p>senttiä/päivä</p></td><td><p>euroa/365 päivää</p></td></tr>
        </table>`,
      ),
    );
    const expectedThreeCol = [
      '| Auton CO2-päästöt | Veron määrä | |',
      '| --- | --- | --- |',
      '| g/km | senttiä/päivä | euroa/365 päivää |',
    ].join('\n');
    expect(markdown(first(colspanDoc, 'mainBody'), uri)).toBe(
      `${expectedThreeCol}\n\n${expectedThreeCol}`,
    );

    // rowspan (clamped to row group without inventing rows), thead/tbody/tfoot, multi-<p>/<br>/literal pipe, nested table
    const [complexTable] = parseDocuments(
      proposal(
        uri,
        'xml',
        `<table>
          <thead><tr><th><p>Ryhmä</p></th><th><p>Selite</p></th><th><p>Arvo</p></th></tr></thead>
          <tbody>
            <tr><td rowspan="5"><p><b>A</b></p></td><td><p>Rivi 1</p><p>Rivi 2<br/>a | b</p></td><td><p>1</p></td></tr>
            <tr><td><p><i>Toinen</i></p></td><td><table><tr><td><p>Sisä 1</p></td><td><p>Sisä 2</p></td></tr></table></td></tr>
          </tbody>
          <tfoot><tr><td colspan="2"><p>Yhteensä</p></td><td><p>2</p></td></tr></tfoot>
        </table>`,
      ),
    );
    expect(markdown(first(complexTable, 'mainBody'), uri)).toBe(
      [
        '| Ryhmä | Selite | Arvo |',
        '| --- | --- | --- |',
        '| **A** | Rivi 1<br>Rivi 2<br>a \\| b | 1 |',
        '| | *Toinen* | Sisä 1 Sisä 2 |',
        '| Yhteensä | | 2 |',
      ].join('\n'),
    );

    // Direct <tr> rowspan + colspan combined, clamped past last row, and column-shift detection in compareWording
    const [spanDoc] = parseDocuments(
      proposal(
        uri,
        'xml',
        `<table>
          <tr><td colspan="2" rowspan="4"><p>Otsikko</p></td><td><p>Huom</p></td></tr>
          <tr><td><p>Rivi</p></td></tr>
        </table>`,
      ),
    );
    expect(markdown(first(spanDoc, 'mainBody'), uri)).toBe(
      ['| Otsikko | | Huom |', '| --- | --- | --- |', '| | | Rivi |'].join('\n'),
    );
    const [colA] = parseDocuments(
      proposal(
        uri,
        'xml',
        '<table><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p/></td><td><p>X</p></td></tr></table>',
      ),
    );
    const [colB] = parseDocuments(
      proposal(
        uri,
        'xml',
        '<table><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p>X</p></td><td><p/></td></tr></table>',
      ),
    );
    expect(markdown(first(colA, 'mainBody'), uri, true)).not.toBe(
      markdown(first(colB, 'mainBody'), uri, true),
    );
  });

  it('keeps citing sentences intact and flushes authorialNote footnotes in order (#68)', () => {
    const uri = `${proposals}/2025/199/fin@`;
    // HE 199/2025 heading-4 + note with <a>
    const [he199] = parseDocuments(
      proposal(
        uri,
        'xml',
        `<p>
          Sosiaali- ja terveysministeriön työryhmä on esittänyt 18.3.2025 julkaistussa muistiossaan
          <authorialNote marker="1" placement="bottom">
            <p> Työelämän tasa-arvo ja perhevapaat -työryhmän muistio. Julkaistu osoitteessa:http://urn.fi/URN:ISBN:978-952-00-4400-8.</p>
          </authorialNote>
           toimia raskaus- ja perhevapaasyrjinnän vähentämiseksi.
        </p>
        <p>
          Palkanmaksuvelvoite jatkuu.
          <authorialNote marker="45" placement="bottom">
            <p>
              Lomautusmenettelystä:
              <a href="https://www.nav.no/arbeidsgiver/permittere">Permittere - nav.no</a>
            </p>
          </authorialNote>
        </p>`,
      ),
    );
    expect(markdown(first(he199, 'mainBody'), uri)).toBe(
      [
        'Sosiaali- ja terveysministeriön työryhmä on esittänyt 18.3.2025 julkaistussa muistiossaan<sup>1</sup> toimia raskaus- ja perhevapaasyrjinnän vähentämiseksi.',
        '<sup>1</sup> Työelämän tasa-arvo ja perhevapaat -työryhmän muistio. Julkaistu osoitteessa:http://urn.fi/URN:ISBN:978-952-00-4400-8.',
        'Palkanmaksuvelvoite jatkuu.<sup>45</sup>',
        '<sup>45</sup> Lomautusmenettelystä: [Permittere - nav.no](<https://www.nav.no/arbeidsgiver/permittere>)',
      ].join('\n\n'),
    );

    // HE 158/2025 multi-footnote paragraph with <ref> and pre-punctuation markers
    const uri158 = `${proposals}/2025/158/fin@`;
    const [he158] = parseDocuments(
      proposal(
        uri158,
        'xml',
        `<p>
          Työsopimuslaki rakentuu työntekijän suojelun periaatteelle
          <authorialNote marker="1" placement="bottom">
            <p>
              <ref href="/akn/fi/doc/government-proposal/2000/157">HE 157/2000 vp</ref>, s. 47–48.
            </p>
          </authorialNote>. Periaatetta on pidetty keskeisenä
          <authorialNote marker="2" placement="bottom">
            <p>
              <ref href="/akn/fi/doc/government-proposal/2000/157">HE 157/2000 vp</ref>, s. 6.
            </p>
          </authorialNote>.
        </p>`,
      ),
    );
    expect(markdown(first(he158, 'mainBody'), uri158)).toBe(
      [
        'Työsopimuslaki rakentuu työntekijän suojelun periaatteelle<sup>1</sup>. Periaatetta on pidetty keskeisenä<sup>2</sup>.',
        `<sup>1</sup> [HE 157/2000 vp](<${base}/akn/fi/doc/government-proposal/2000/157>), s. 47–48.`,
        `<sup>2</sup> [HE 157/2000 vp](<${base}/akn/fi/doc/government-proposal/2000/157>), s. 6.`,
      ].join('\n\n'),
    );
    expect(markdown(first(he158, 'mainBody'), uri158, true)).toBe(
      [
        'Työsopimuslaki rakentuu työntekijän suojelun periaatteelle<sup>1</sup>. Periaatetta on pidetty keskeisenä<sup>2</sup>.',
        '<sup>1</sup> HE 157/2000 vp, s. 47–48.',
        '<sup>2</sup> HE 157/2000 vp, s. 6.',
      ].join('\n\n'),
    );

    // Edge cases: multi-<p> note with sup/sub/emphasis, escaped marker, missing marker, standalone note, table-cell + caption notes
    const [edgeDoc] = parseDocuments(
      proposal(
        uri,
        'xml',
        `<p>
          Tekstiä
          <authorialNote marker="*">
            <p>Ensimmäinen <i>kappale</i> 10<sup>2</sup>.</p>
            <p>Toinen kappale CO<sub>2</sub>.</p>
          </authorialNote>
           ja merkitön
          <authorialNote>
            <p>Merkitön huomautus.</p>
          </authorialNote>.
        </p>
        <p>
          Sana
          <authorialNote marker="  "><p>Tyhjä merkki.</p></authorialNote>
           seuraava.
        </p>
        <authorialNote marker="9"><p>Itsenäinen alaviite.</p></authorialNote>
        <table>
          <caption>Taulukko <authorialNote marker="2"><p>Otsikon alaviite.</p></authorialNote></caption>
          <tr><td><p>Sarake</p></td><td><p>Arvo</p></td></tr>
          <tr><td><p>Rivi
            <authorialNote marker="3"><p>Taulukon alaviite.</p></authorialNote>
          </p></td><td><p>42</p></td></tr>
        </table>`,
      ),
    );
    expect(markdown(first(edgeDoc, 'mainBody'), uri)).toBe(
      [
        'Tekstiä<sup>\\*</sup> ja merkitön.',
        '<sup>\\*</sup> Ensimmäinen *kappale* 10<sup>2</sup>.',
        'Toinen kappale CO<sub>2</sub>.',
        'Merkitön huomautus.',
        'Sana seuraava.',
        'Tyhjä merkki.',
        '<sup>9</sup> Itsenäinen alaviite.',
        'Taulukko<sup>2</sup>',
        ['| Sarake | Arvo |', '| --- | --- |', '| Rivi<sup>3</sup> | 42 |'].join('\n'),
        '<sup>2</sup> Otsikon alaviite.',
        '<sup>3</sup> Taulukon alaviite.',
      ].join('\n\n'),
    );
    // Direct standalone root call on <authorialNote>
    const standalone = first(first(edgeDoc, 'mainBody'), 'authorialNote');
    expect(markdown(standalone, uri)).toBe(
      '<sup>\\*</sup> Ensimmäinen *kappale* 10<sup>2</sup>.\n\nToinen kappale CO<sub>2</sub>.',
    );
  });

  it('exports table-aware subsection prefixing, noteAuthorial predicate, and intervening-note callback', () => {
    expect(prefixSubsectionMarker('(4) ', '| Suure | Yksikkö |\n| --- | --- |')).toBe(
      '(4)\n\n| Suure | Yksikkö |\n| --- | --- |',
    );
    expect(prefixSubsectionMarker('(4)', '| | tunti |')).toBe('(4)\n\n| | tunti |');
    expect(prefixSubsectionMarker('(4) ', 'Taulukko 1.\n\n| Suure | Yksikkö |')).toBe(
      '(4) Taulukko 1.\n\n| Suure | Yksikkö |',
    );
    expect(prefixSubsectionMarker('(4)', 'Tavallinen teksti.')).toBe('(4) Tavallinen teksti.');
    expect(prefixSubsectionMarker('', '| Suure | Yksikkö |')).toBe('| Suure | Yksikkö |');
    expect(prefixSubsectionMarker('(4) ', '')).toBe('(4)');

    const uri = '/akn/fi/act/statute-consolidated/1992/1535/fin@';
    const [doc] = parseDocuments(
      `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex">
        <act name="main">
          <meta><identification source="#organization_fi.finlex">
            <FRBRExpression><FRBRuri value="${uri}"/></FRBRExpression>
          </identification></meta>
          <body>
            <section eId="sec_9av20240500" finlex:originalVersion="@20240500"><num>9 a §</num><content><p>Uusi.</p></content></section>
            <hcontainer eId="note_3" name="noteAuthorial"><content><p>9 a § on väliaikaisesti voimassa.</p></content></hcontainer>
            <section eId="sec_9av20230100" finlex:originalVersion="@20230100"><num>9 a §</num><content><p>Vanha.</p></content></section>
            <hcontainer name="omission"/>
            <authorialNote marker="1"><p>Alaviite.</p></authorialNote>
          </body>
        </act>
      </akomaNtoso>`,
    );
    const body = first(doc, 'body');
    const bodyChildren = children(body);
    const [secNew, noteEl, secOld, omissionEl, footnoteEl] = bodyChildren;
    expect(noteEl && isNoteAuthorial(noteEl)).toBe(true);
    expect(omissionEl && isNoteAuthorial(omissionEl)).toBe(false);
    expect(footnoteEl && isNoteAuthorial(footnoteEl)).toBe(false);

    expect(secNew && secOld ? isProvenAlternativeGroup([secNew, secOld], () => false) : false).toBe(
      false,
    );
    expect(
      secNew && secOld
        ? isProvenAlternativeGroup([secNew, secOld], (_current, _next, between) =>
            between.some((el) => plain(el).includes('väliaikaisesti voimassa')),
          )
        : false,
    ).toBe(true);
  });

  it('scales linearly when rendering large text, tables, and footnotes', { timeout: 0 }, () => {
    const uri = `${proposals}/2025/199/fin@`;
    const parsed = new Map<string, ReturnType<typeof first>>();
    const makeNode = (build: (size: number) => string) => (size: number) => {
      const body = build(size);
      if (!parsed.has(body)) {
        const [doc] = parseDocuments(proposal(uri, 'xml', body));
        parsed.set(body, first(doc, 'mainBody'));
      }
      return body;
    };
    const renderParsed = (body: string) => markdown(parsed.get(body), uri);

    expectLinearScan(
      makeNode((size) => `<p>${'§1 x'.repeat(Math.ceil(size / 4))}\ny</p>`),
      renderParsed,
    );
    expectLinearScan(
      makeNode((size) => `<p>${'  \r\n'.repeat(Math.ceil(size / 4))}x</p>`),
      renderParsed,
    );
    expectLinearScan(
      makeNode((size) => `<p>${'a '.repeat(Math.ceil(size / 2))}<sup>1</sup></p>`),
      renderParsed,
    );
    expectLinearScan(
      makeNode((size) => {
        const count = Math.max(1, Math.floor(size / 60));
        return `<p>${'sana <authorialNote marker="1"><p>note</p></authorialNote> '.repeat(count)}</p>`;
      }),
      renderParsed,
    );
    expectLinearScan(
      makeNode((size) => {
        const rows = Math.max(1, Math.floor(size / 45));
        return `<table>${'<tr><td><p>a</p></td><td><p>b</p></td></tr>'.repeat(rows)}</table>`;
      }),
      renderParsed,
    );
  });
});
