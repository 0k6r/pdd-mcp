import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';

import type { PddConfig } from '../src/config.ts';
import { MAX_LINKED_ITEMS, createServer } from '../src/server.ts';
import { sign } from '../src/pdd/sign.ts';
import { FIXED_NOW, fakeFetch, jsonResponse, pddRouter, sampleGoods } from './helpers.ts';
import type { Responder } from './helpers.ts';

const CONFIG: PddConfig = {
  clientId: 'cid',
  clientSecret: 'secret',
  pid: '111_222',
  customParameters: '{"uid":"claude"}',
  timeoutMs: 5000,
  allowCreatePid: false,
  warnings: [],
};

async function connect(respond: Responder, config: Partial<PddConfig> = {}) {
  const { fetch, calls } = fakeFetch(respond);
  const server = createServer({ config: { ...CONFIG, ...config }, fetch, now: () => FIXED_NOW, retryDelayMs: 0 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientTransport);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text?: string }>;
    const text = content.find((c) => c.type === 'text')?.text ?? '';
    let json: Record<string, any> | undefined;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: res.isError === true, text, json: json as Record<string, any> };
  };
  return { client, call, calls, close: () => client.close() };
}

const goodsList = (n: number) => Array.from({ length: n }, (_, i) => ({ ...sampleGoods, goods_sign: `sign_${i}` }));

describe('MCP tools listing', () => {
  it('exposes four read-only tools with strict schemas by default', async () => {
    const { client, close } = await connect(() => jsonResponse({}));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['pdd_get_link', 'pdd_goods_detail', 'pdd_search', 'pdd_setup']);
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
      assert.equal((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties, false, tool.name);
    }
    const search = tools.find((t) => t.name === 'pdd_search')!;
    assert.deepEqual((search.inputSchema as { required?: string[] }).required, ['keyword']);
    await close();
  });

  it('adds pdd_create_pid only when allowed', async () => {
    const { client, close } = await connect(() => jsonResponse({}), { allowCreatePid: true });
    const { tools } = await client.listTools();
    const create = tools.find((t) => t.name === 'pdd_create_pid');
    assert.ok(create);
    assert.equal(create.annotations?.readOnlyHint, false);
    await close();
  });
});

describe('pdd_search', () => {
  it('sends a signed search with PID, custom_parameters, sort and both price bounds', async () => {
    const { call, calls, close } = await connect(
      pddRouter({
        'pdd.ddk.goods.search': () => ({
          goods_search_response: { goods_list: goodsList(2), total_count: 2, list_id: 'L1', search_id: 'S1' },
        }),
      }),
    );
    const res = await call('pdd_search', { keyword: '蓝牙耳机', sort: 'price_asc', min_price_yuan: 30, shop_types: ['flagship', 'flagship'] });
    assert.equal(res.isError, false, res.text);

    const form = calls[0]!.form;
    assert.equal(form.type, 'pdd.ddk.goods.search');
    assert.equal(form.keyword, '蓝牙耳机');
    assert.equal(form.pid, '111_222');
    assert.equal(form.custom_parameters, '{"uid":"claude"}');
    assert.equal(form.sort_type, '3');
    assert.equal(form.page, '1');
    assert.equal(form.page_size, '20');
    assert.equal(form.range_list, '[{"range_id":0,"range_from":3000,"range_to":100000000}]');
    assert.equal(form.merchant_type_list, '[3]');
    assert.equal(form.with_coupon, undefined);
    const { sign: sent, ...rest } = form;
    assert.equal(sent, sign(rest, 'secret'));

    assert.equal(res.json.total_count, 2);
    assert.equal(res.json.list_id, 'L1');
    assert.equal(res.json.search_id, 'S1');
    assert.equal(res.json.items.length, 2);
    assert.equal(res.json.items[0].price_after_coupon_yuan, 49.9);
    assert.equal(res.json.items[0].link, undefined);
    assert.equal(res.json.note, undefined);
    await close();
  });

  it('filters by the price after coupon when asked', async () => {
    const { call, calls, close } = await connect(
      pddRouter({ 'pdd.ddk.goods.search': () => ({ goods_search_response: { goods_list: [] } }) }),
    );
    await call('pdd_search', { keyword: 'x', max_price_yuan: 99.9, price_filter_after_coupon: true, only_with_coupon: true });
    assert.equal(calls[0]!.form.range_list, '[{"range_id":1,"range_from":0,"range_to":9990}]');
    assert.equal(calls[0]!.form.with_coupon, 'true');
    await close();
  });

  it('rejects unknown arguments instead of silently dropping them', async () => {
    const { client, calls, close } = await connect(() => jsonResponse({}));
    const outcome = await client
      .callTool({ name: 'pdd_search', arguments: { keyword: 'x', sort_type: 3 } })
      .then((r) => r.isError === true, () => true);
    assert.equal(outcome, true);
    assert.equal(calls.length, 0);
    await close();
  });

  it('rejects min_price above max_price', async () => {
    const { client, calls, close } = await connect(() => jsonResponse({}));
    const outcome = await client
      .callTool({ name: 'pdd_search', arguments: { keyword: 'x', min_price_yuan: 50, max_price_yuan: 10 } })
      .then((r) => r.isError === true, () => true);
    assert.equal(outcome, true);
    assert.equal(calls.length, 0);
    await close();
  });

  it('adds short links with with_links, for the first items only', async () => {
    const { call, calls, close } = await connect(
      pddRouter({
        'pdd.ddk.goods.search': () => ({ goods_search_response: { goods_list: goodsList(25), search_id: 'S1' } }),
        'pdd.ddk.goods.promotion.url.generate': (form) => {
          const signs = JSON.parse(form.goods_sign_list!) as string[];
          return {
            goods_promotion_url_generate_response: {
              goods_promotion_url_list: [{ url: `https://p.pinduoduo.com/long/${signs[0]}`, short_url: `https://p.pinduoduo.com/${signs[0]}` }],
            },
          };
        },
      }),
    );
    const res = await call('pdd_search', { keyword: 'x', page_size: 30, with_links: true });
    assert.equal(res.isError, false, res.text);
    const linkCalls = calls.filter((c) => c.form.type === 'pdd.ddk.goods.promotion.url.generate');
    assert.equal(linkCalls.length, MAX_LINKED_ITEMS);
    assert.equal(linkCalls[0]!.form.p_id, '111_222');
    assert.equal(linkCalls[0]!.form.search_id, 'S1');
    assert.equal(res.json.items[0].link, 'https://p.pinduoduo.com/sign_0');
    assert.equal(res.json.items[MAX_LINKED_ITEMS].link, undefined);
    assert.match(res.json.links_note, /first 20/);
    assert.match(res.json.note, /affiliate/);
    await close();
  });

  it('stops generating links after a systemic error and reports it once', async () => {
    const { call, calls, close } = await connect(
      pddRouter({
        'pdd.ddk.goods.search': () => ({ goods_search_response: { goods_list: goodsList(20) } }),
        'pdd.ddk.goods.promotion.url.generate': () => ({ error_response: { error_code: 50001, sub_code: '60001', sub_msg: '推广位未备案' } }),
      }),
    );
    const res = await call('pdd_search', { keyword: 'x', with_links: true });
    assert.equal(res.isError, false);
    const linkCalls = calls.filter((c) => c.form.type === 'pdd.ddk.goods.promotion.url.generate');
    assert.ok(linkCalls.length <= 5, `expected at most one wave of calls, got ${linkCalls.length}`);
    assert.equal(res.json.links_error.error.category, 'pid_not_authorized');
    assert.match(res.json.links_error.hint, /authorize_link/);
    assert.ok(res.json.items.every((i: Record<string, unknown>) => i.link_error === undefined));
    assert.equal(res.json.note, undefined);
    await close();
  });

  it('returns isError with a hint for API errors', async () => {
    const { call, close } = await connect(
      pddRouter({ 'pdd.ddk.goods.search': () => ({ error_response: { error_code: 20004, error_msg: 'sign check failed' } }) }),
    );
    const res = await call('pdd_search', { keyword: 'x' });
    assert.equal(res.isError, true);
    assert.equal(res.json.error.error_code, 20004);
    assert.match(res.json.hint, /PDD_CLIENT_SECRET/);
    assert.ok(!res.text.includes('secret"'), 'must not leak the secret');
    await close();
  });

  it('explains missing configuration without calling the API', async () => {
    const { call, calls, close } = await connect(() => jsonResponse({}), { clientId: undefined, pid: undefined });
    const res = await call('pdd_search', { keyword: 'x' });
    assert.equal(res.isError, true);
    assert.deepEqual(res.json.error.missing, ['PDD_CLIENT_ID', 'PDD_PID']);
    assert.equal(calls.length, 0);
    await close();
  });
});

describe('pdd_goods_detail', () => {
  const routes = pddRouter({
    'pdd.ddk.goods.detail': (form) =>
      form.goods_sign === 'bad'
        ? { error_response: { error_code: 50001, sub_msg: 'goods_sign无效' } }
        : { goods_detail_response: { goods_details: [{ ...sampleGoods, goods_sign: form.goods_sign, goods_desc: '描述' }] } },
    'pdd.ddk.goods.promotion.url.generate': () => ({
      goods_promotion_url_generate_response: { goods_promotion_url_list: [{ short_url: 'https://p.pinduoduo.com/x' }] },
    }),
  });

  it('returns details and links, keeping per-item failures', async () => {
    const { call, calls, close } = await connect(routes);
    const res = await call('pdd_goods_detail', { goods_signs: ['good', 'bad'], search_id: 'S1' });
    assert.equal(res.isError, false, res.text);
    const [good, bad] = res.json.items;
    assert.equal(good.goods_sign, 'good');
    assert.equal(good.description, '描述');
    assert.equal(good.link, 'https://p.pinduoduo.com/x');
    assert.equal(bad.failed, true);
    assert.equal(bad.error.sub_msg, 'goods_sign无效');
    // No link is requested for the item whose details failed.
    const linkCalls = calls.filter((c) => c.form.type === 'pdd.ddk.goods.promotion.url.generate');
    assert.equal(linkCalls.length, 1);
    assert.equal(calls.find((c) => c.form.type === 'pdd.ddk.goods.detail')!.form.search_id, 'S1');
    await close();
  });

  it('is an error when every item fails', async () => {
    const { call, close } = await connect(routes);
    const res = await call('pdd_goods_detail', { goods_signs: ['bad'] });
    assert.equal(res.isError, true);
    assert.equal(res.json.items.length, 1);
    assert.ok(res.json.hint);
    await close();
  });
});

describe('pdd_get_link', () => {
  it('returns the best link and all variants', async () => {
    const { call, close } = await connect(
      pddRouter({
        'pdd.ddk.goods.promotion.url.generate': () => ({
          goods_promotion_url_generate_response: {
            goods_promotion_url_list: [{ url: 'https://a.example/long', short_url: 'https://a.example/s', schema_url: 'pinduoduo://x/y' }],
          },
        }),
      }),
    );
    const res = await call('pdd_get_link', { goods_sign: 'g' });
    assert.equal(res.isError, false, res.text);
    assert.equal(res.json.link, 'https://a.example/s');
    assert.equal(res.json.variants.app_url, 'pinduoduo://x/y');
    await close();
  });

  it('is an error when no link comes back', async () => {
    const { call, close } = await connect(
      pddRouter({ 'pdd.ddk.goods.promotion.url.generate': () => ({ goods_promotion_url_generate_response: { goods_promotion_url_list: [] } }) }),
    );
    const res = await call('pdd_get_link', { goods_sign: 'g' });
    assert.equal(res.isError, true);
    assert.equal(res.json.error.type, 'empty');
    await close();
  });
});

describe('pdd_setup', () => {
  it('returns the setup guide when settings are missing', async () => {
    const { call, calls, close } = await connect(() => jsonResponse({}), { clientId: undefined, clientSecret: undefined, pid: undefined });
    const res = await call('pdd_setup');
    assert.equal(res.isError, false);
    assert.equal(res.json.ready, false);
    assert.deepEqual(res.json.missing, ['PDD_CLIENT_ID', 'PDD_CLIENT_SECRET', 'PDD_PID']);
    assert.ok(Array.isArray(res.json.setup_guide));
    assert.equal(res.json.settings.PDD_CLIENT_SECRET, false);
    assert.equal(calls.length, 0);
    await close();
  });

  it('reports an authorized PID', async () => {
    const { call, calls, close } = await connect(
      pddRouter({ 'pdd.ddk.member.authority.query': () => ({ authority_query_response: { bind: 1 } }) }),
    );
    const res = await call('pdd_setup', { action: 'status' });
    assert.equal(res.json.ready, true);
    assert.equal(res.json.pid_authorized, true);
    assert.equal(calls[0]!.form.pid, '111_222');
    assert.equal(calls[0]!.form.custom_parameters, '{"uid":"claude"}');
    assert.ok(!res.text.includes('"secret"'));
    await close();
  });

  it('suggests authorize_link for an unbound PID', async () => {
    const { call, close } = await connect(
      pddRouter({ 'pdd.ddk.member.authority.query': () => ({ authority_query_response: { bind: 0 } }) }),
    );
    const res = await call('pdd_setup');
    assert.equal(res.json.pid_authorized, false);
    assert.match(res.json.next_step, /authorize_link/);
    await close();
  });

  it('does not claim "not authorized" when bind is missing', async () => {
    const { call, close } = await connect(pddRouter({ 'pdd.ddk.member.authority.query': () => ({ authority_query_response: {} }) }));
    const res = await call('pdd_setup');
    assert.equal(res.json.pid_authorized, null);
    assert.ok(res.json.check_failed);
    await close();
  });

  it('builds the authorization link with channel_type 10', async () => {
    const { call, calls, close } = await connect(
      pddRouter({
        'pdd.ddk.rp.prom.url.generate': () => ({ rp_promotion_url_generate_response: { url_list: [{ short_url: 'https://p.pinduoduo.com/auth' }] } }),
      }),
    );
    const res = await call('pdd_setup', { action: 'authorize_link' });
    assert.equal(res.json.link, 'https://p.pinduoduo.com/auth');
    assert.equal(calls[0]!.form.channel_type, '10');
    assert.equal(calls[0]!.form.p_id_list, '["111_222"]');
    await close();
  });

  it('lists PIDs with readable status', async () => {
    const { call, close } = await connect(
      pddRouter({
        'pdd.ddk.goods.pid.query': () => ({
          p_id_query_response: { total_count: 60, p_id_list: [{ p_id: '1_1', pid_name: 'a', status: 0 }, { p_id: '1_2', pid_name: 'b', status: 1 }] },
        }),
      }),
    );
    const res = await call('pdd_setup', { action: 'list_pids' });
    assert.deepEqual(res.json.pids, [
      { p_id: '1_1', name: 'a', status: 'active' },
      { p_id: '1_2', name: 'b', status: 'banned' },
    ]);
    assert.equal(res.json.truncated, true);
    await close();
  });

  it('does not accept create_pid as a setup action', async () => {
    const { client, calls, close } = await connect(() => jsonResponse({}));
    const outcome = await client
      .callTool({ name: 'pdd_setup', arguments: { action: 'create_pid' } })
      .then((r) => r.isError === true, () => true);
    assert.equal(outcome, true);
    assert.equal(calls.length, 0);
    await close();
  });
});

describe('pdd_create_pid', () => {
  it('creates a PID without retrying', async () => {
    const { call, calls, close } = await connect(
      pddRouter({ 'pdd.ddk.goods.pid.generate': () => ({ p_id_generate_response: { p_id_list: [{ p_id: '9_9', pid_name: 'mine' }], remain_pid_count: 10 } }) }),
      { allowCreatePid: true },
    );
    const res = await call('pdd_create_pid', { name: 'mine' });
    assert.equal(res.json.created_pid, '9_9');
    assert.equal(calls[0]!.form.number, '1');
    assert.equal(calls[0]!.form.p_id_name_list, '["mine"]');
    await close();
  });

  it('is an error when no PID comes back', async () => {
    const { call, close } = await connect(pddRouter({ 'pdd.ddk.goods.pid.generate': () => ({ p_id_generate_response: { p_id_list: [] } }) }), {
      allowCreatePid: true,
    });
    const res = await call('pdd_create_pid', { name: 'mine' });
    assert.equal(res.isError, true);
    assert.match(res.json.hint, /list_pids/);
    await close();
  });

  it('never retries pid.generate on a network error', async () => {
    const { call, calls, close } = await connect(
      () => {
        throw new TypeError('fetch failed');
      },
      { allowCreatePid: true },
    );
    const res = await call('pdd_create_pid', { name: 'mine' });
    assert.equal(res.isError, true);
    assert.equal(calls.length, 1);
    assert.match(res.json.hint, /Do NOT retry/);
    await close();
  });
});
