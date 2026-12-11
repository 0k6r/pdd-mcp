import type { FetchFn } from '../src/pdd/client.ts';

export interface RecordedCall {
  url: string;
  init: RequestInit;
  /** Parsed form body. */
  form: Record<string, string>;
}

export type Responder = (call: RecordedCall) => Response | Promise<Response>;

/** A fetch stub that records calls and answers through `respond`. */
export function fakeFetch(respond: Responder): { fetch: FetchFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
    const call = { url, init: init ?? {}, form };
    calls.push(call);
    return respond(call);
  }) as FetchFn;
  return { fetch, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Answers each PDD method with a canned payload under its response key. */
export function pddRouter(routes: Record<string, (form: Record<string, string>) => unknown>): Responder {
  return ({ form }) => {
    const handler = routes[form.type ?? ''];
    if (!handler) return jsonResponse({ error_response: { error_code: 10000, error_msg: `no route for ${form.type}` } });
    return jsonResponse(handler(form));
  };
}

export const FIXED_NOW = 1_700_000_000_000;

export const sampleGoods = {
  goods_sign: 'E9H2nTmPqWZ8_JQwvfDXF7fQ',
  goods_name: '蓝牙耳机 无线 降噪',
  goods_desc: '高品质蓝牙耳机',
  goods_thumbnail_url: 'https://img.pddpic.com/thumb.jpg',
  goods_image_url: 'https://img.pddpic.com/main.jpg',
  min_group_price: 5990,
  min_normal_price: 6990,
  has_coupon: true,
  coupon_discount: 1000,
  coupon_min_order_amount: 5000,
  coupon_remain_quantity: 1200,
  coupon_end_time: 1767225599,
  sales_tip: '10万+',
  mall_name: '某某旗舰店',
  merchant_type: 3,
  desc_txt: '高',
  lgst_txt: '中',
  serv_txt: '高',
  unified_tags: ['10元券', '近30天低价'],
  opt_name: '耳机',
  brand_name: 'BrandX',
  promotion_rate: 200,
};
