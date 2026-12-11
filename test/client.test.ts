import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PddApiError, PddClient, PddTransportError } from '../src/pdd/client.ts';
import type { FetchFn } from '../src/pdd/client.ts';
import { sign } from '../src/pdd/sign.ts';
import { FIXED_NOW, fakeFetch, jsonResponse } from './helpers.ts';

const SECRET = 'test_secret';
const GATEWAY = 'https://gw-api.pinduoduo.com/api/router';

function makeClient(fetch: FetchFn, timeoutMs = 5000): PddClient {
  return new PddClient({ clientId: 'cid', clientSecret: SECRET, gatewayUrl: GATEWAY, timeoutMs, fetch, now: () => FIXED_NOW, retryDelayMs: 0 });
}

describe('PddClient request', () => {
  it('POSTs a signed form to the gateway', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({ goods_search_response: { goods_list: [] } }));
    await makeClient(fetch).call('pdd.ddk.goods.search', { keyword: '耳机', page: 1, with_coupon: true, range_list: [{ range_id: 0, range_from: 100 }] }, 'goods_search_response');

    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, GATEWAY);
    assert.equal(call.init.method, 'POST');
    assert.match(String((call.init.headers as Record<string, string>)['Content-Type']), /application\/x-www-form-urlencoded/);
    assert.ok(call.init.signal instanceof AbortSignal);
    assert.equal(call.init.redirect, 'error');

    const { sign: sent, ...rest } = call.form;
    assert.deepEqual(rest, {
      keyword: '耳机',
      page: '1',
      with_coupon: 'true',
      range_list: '[{"range_id":0,"range_from":100}]',
      type: 'pdd.ddk.goods.search',
      client_id: 'cid',
      timestamp: String(FIXED_NOW / 1000),
      data_type: 'JSON',
    });
    assert.equal(sent, sign(rest, SECRET));
  });

  it('does not send undefined parameters', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({ r: {} }));
    await makeClient(fetch).call('m', { a: undefined, b: '', c: 'x' }, 'r');
    assert.equal('a' in calls[0]!.form, false);
    assert.equal('b' in calls[0]!.form, false);
    assert.equal(calls[0]!.form.c, 'x');
  });

  it('never puts the client secret on the wire', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({ r: {} }));
    await makeClient(fetch).call('m', { q: 'x' }, 'r');
    assert.equal(String(calls[0]!.init.body).includes(SECRET), false);
  });
});

describe('PddClient responses', () => {
  it('returns the payload under the response key', async () => {
    const { fetch } = fakeFetch(() => jsonResponse({ goods_search_response: { total_count: 3 } }));
    assert.deepEqual(await makeClient(fetch).call('m', {}, 'goods_search_response'), { total_count: 3 });
  });

  it('throws PddApiError for error_response, even with HTTP 200', async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        error_response: { error_code: 50001, error_msg: '业务服务错误', sub_code: '60001', sub_msg: '推广位未备案', request_id: 'req-1' },
      }),
    );
    await assert.rejects(makeClient(fetch).call('pdd.ddk.goods.search', {}, 'goods_search_response'), (err: unknown) => {
      assert.ok(err instanceof PddApiError);
      assert.equal(err.code, 50001);
      assert.equal(err.subCode, '60001');
      assert.equal(err.subMsg, '推广位未备案');
      assert.equal(err.requestId, 'req-1');
      assert.equal(err.method, 'pdd.ddk.goods.search');
      return true;
    });
  });

  it('prefers error_response over the HTTP status', async () => {
    const { fetch } = fakeFetch(() => jsonResponse({ error_response: { error_code: 20004, error_msg: 'sign error' } }, 400));
    await assert.rejects(makeClient(fetch).call('m', {}, 'r'), PddApiError);
  });

  it('reports HTTP errors without a PDD body', async () => {
    const { fetch } = fakeFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await assert.rejects(makeClient(fetch).call('m', {}, 'r'), (err: unknown) => {
      assert.ok(err instanceof PddTransportError);
      assert.equal(err.kind, 'http');
      assert.equal(err.status, 502);
      return true;
    });
  });

  it('reports non-JSON bodies', async () => {
    const { fetch } = fakeFetch(() => new Response('not json', { status: 200 }));
    await assert.rejects(makeClient(fetch).call('m', {}, 'r'), (err: unknown) => err instanceof PddTransportError && err.kind === 'parse');
  });

  it('reports an unexpected response shape', async () => {
    const { fetch } = fakeFetch(() => jsonResponse({ other_response: {} }));
    await assert.rejects(makeClient(fetch).call('m', {}, 'goods_search_response'), (err: unknown) => {
      assert.ok(err instanceof PddTransportError);
      assert.equal(err.kind, 'parse');
      assert.match(err.message, /other_response/);
      return true;
    });
  });
});

describe('PddClient failures and retries', () => {
  it('maps a timeout', async () => {
    const fetch = (async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as FetchFn;
    await assert.rejects(makeClient(fetch, 1234).call('m', {}, 'r'), (err: unknown) => {
      assert.ok(err instanceof PddTransportError);
      assert.equal(err.kind, 'timeout');
      assert.match(err.message, /1234 ms/);
      return true;
    });
  });

  it('times out a hanging request via AbortSignal', async () => {
    const fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as FetchFn;
    await assert.rejects(makeClient(fetch, 20).call('m', {}, 'r'), (err: unknown) => err instanceof PddTransportError && err.kind === 'timeout');
  });

  it('retries once on a network error and re-signs', async () => {
    let attempt = 0;
    const { fetch, calls } = fakeFetch(() => {
      attempt++;
      if (attempt === 1) throw new TypeError('fetch failed');
      return jsonResponse({ r: { ok: 1 } });
    });
    assert.deepEqual(await makeClient(fetch).call('m', {}, 'r'), { ok: 1 });
    assert.equal(calls.length, 2);
  });

  it('gives up after the second network error', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await assert.rejects(makeClient(fetch).call('m', {}, 'r'), (err: unknown) => err instanceof PddTransportError && err.kind === 'network');
    assert.equal(calls.length, 2);
  });

  it('does not retry when retryOnNetworkError is false', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await assert.rejects(makeClient(fetch).call('m', {}, 'r', { retryOnNetworkError: false }), PddTransportError);
    assert.equal(calls.length, 1);
  });

  it('reports cancellation by the caller and does not retry it', async () => {
    const controller = new AbortController();
    const fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        controller.abort();
      })) as FetchFn;
    await assert.rejects(
      makeClient(fetch).call('m', {}, 'r', { signal: controller.signal }),
      (err: unknown) => err instanceof PddTransportError && err.kind === 'cancelled',
    );
  });

  it('does not start a call with an already aborted signal', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({ r: {} }));
    await assert.rejects(makeClient(fetch).call('m', {}, 'r', { signal: AbortSignal.abort() }), PddTransportError);
    assert.equal(calls.length, 0);
  });

  it('waits before the network retry', async () => {
    let attempt = 0;
    const { fetch } = fakeFetch(() => {
      attempt++;
      if (attempt === 1) throw new TypeError('fetch failed');
      return jsonResponse({ r: {} });
    });
    const client = new PddClient({ clientId: 'c', clientSecret: 's', gatewayUrl: GATEWAY, timeoutMs: 5000, fetch, retryDelayMs: 40 });
    const started = Date.now();
    await client.call('m', {}, 'r');
    assert.ok(Date.now() - started >= 35, 'retry should be delayed');
  });

  it('does not retry API errors', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({ error_response: { error_code: 70031, error_msg: '调用太频繁' } }));
    await assert.rejects(makeClient(fetch).call('m', {}, 'r'), PddApiError);
    assert.equal(calls.length, 1);
  });
});
