import type { CallOptions, PddClient } from './client.ts';

export interface ApiCallOptions {
  signal?: AbortSignal;
}

/**
 * Thin typed wrappers over the 多多进宝 (pdd.ddk.*) methods this server uses.
 * Field names follow the Open Platform docs; all money amounts are in fen (1/100 CNY).
 * Response objects are loosely typed on purpose: the gateway may add or drop fields.
 */

export type RawGoods = Record<string, unknown>;

export interface RangeItem {
  /** 0 = min group price, 1 = price after coupon, 2 = commission rate, 3 = coupon amount, 5 = sales, ... */
  range_id: number;
  range_from?: number;
  range_to?: number;
}

export interface SearchParams {
  keyword: string;
  page?: number;
  page_size?: number;
  sort_type?: number;
  with_coupon?: boolean;
  range_list?: RangeItem[];
  merchant_type_list?: number[];
  is_brand_goods?: boolean;
  list_id?: string;
}

export interface SearchResult {
  goods_list?: RawGoods[];
  list_id?: string;
  search_id?: string;
  total_count?: number;
}

export interface PromotionUrl {
  url?: string;
  short_url?: string;
  mobile_url?: string;
  mobile_short_url?: string;
  schema_url?: string;
  we_app_web_view_url?: string;
  we_app_web_view_short_url?: string;
  [key: string]: unknown;
}

export interface PidInfo {
  p_id?: string;
  pid_name?: string;
  create_time?: number;
  status?: number;
  [key: string]: unknown;
}

/** Account context shared by every promoting call: the PID and its 备案 custom_parameters. */
export interface PromotionContext {
  pid: string;
  customParameters?: string;
}

export class PddApi {
  private readonly client: PddClient;
  private readonly ctx: PromotionContext;

  constructor(client: PddClient, ctx: PromotionContext) {
    this.client = client;
    this.ctx = ctx;
  }

  searchGoods(params: SearchParams, opts: ApiCallOptions = {}): Promise<SearchResult> {
    return this.client.call<SearchResult>(
      'pdd.ddk.goods.search',
      { ...params, pid: this.ctx.pid, custom_parameters: this.ctx.customParameters },
      'goods_search_response',
      callOptions(opts),
    );
  }

  async goodsDetail(goodsSign: string, searchId?: string, opts: ApiCallOptions = {}): Promise<RawGoods | undefined> {
    const res = await this.client.call<{ goods_details?: RawGoods[] }>(
      'pdd.ddk.goods.detail',
      {
        goods_sign: goodsSign,
        search_id: searchId,
        pid: this.ctx.pid,
        custom_parameters: this.ctx.customParameters,
      },
      'goods_detail_response',
      callOptions(opts),
    );
    return res.goods_details?.[0];
  }

  /** One goods_sign per call: the response list carries no goods_sign to match items by. */
  async promotionUrl(goodsSign: string, searchId?: string, opts: ApiCallOptions = {}): Promise<PromotionUrl | undefined> {
    const res = await this.client.call<{ goods_promotion_url_list?: PromotionUrl[] }>(
      'pdd.ddk.goods.promotion.url.generate',
      {
        p_id: this.ctx.pid,
        goods_sign_list: [goodsSign],
        search_id: searchId,
        custom_parameters: this.ctx.customParameters,
        generate_short_url: true,
        generate_schema_url: true,
      },
      'goods_promotion_url_generate_response',
      callOptions(opts),
    );
    return res.goods_promotion_url_list?.[0];
  }

  /** 1 = the PID (+ custom_parameters) is bound / 备案 done, 0 = not yet. */
  async memberAuthority(opts: ApiCallOptions = {}): Promise<number | undefined> {
    const res = await this.client.call<{ bind?: number | string }>(
      'pdd.ddk.member.authority.query',
      { pid: this.ctx.pid, custom_parameters: this.ctx.customParameters },
      'authority_query_response',
      callOptions(opts),
    );
    if (res.bind === undefined) return undefined;
    const bind = Number(res.bind);
    return Number.isFinite(bind) ? bind : undefined;
  }

  /** channel_type 10 = link that walks the user through binding (备案) the PID. */
  async authorizationLink(opts: ApiCallOptions = {}): Promise<PromotionUrl | undefined> {
    const res = await this.client.call<{ url_list?: PromotionUrl[] }>(
      'pdd.ddk.rp.prom.url.generate',
      {
        channel_type: 10,
        p_id_list: [this.ctx.pid],
        custom_parameters: this.ctx.customParameters,
        generate_short_url: true,
      },
      'rp_promotion_url_generate_response',
      callOptions(opts),
    );
    return res.url_list?.[0];
  }

  pidQuery(page: number, pageSize: number, opts: ApiCallOptions = {}): Promise<{ p_id_list?: PidInfo[]; total_count?: number }> {
    return this.client.call('pdd.ddk.goods.pid.query', { page, page_size: pageSize }, 'p_id_query_response', callOptions(opts));
  }

  /** Creates a new PID in the account: has a side effect, so it is never retried. */
  pidGenerate(name: string, opts: ApiCallOptions = {}): Promise<{ p_id_list?: PidInfo[]; remain_pid_count?: number }> {
    return this.client.call(
      'pdd.ddk.goods.pid.generate',
      { number: 1, p_id_name_list: [name] },
      'p_id_generate_response',
      { ...callOptions(opts), retryOnNetworkError: false },
    );
  }
}

/** Methods that change the account: a failed call may still have taken effect. */
export const SIDE_EFFECT_METHODS = new Set(['pdd.ddk.goods.pid.generate']);

/** Methods whose errors can mean the PID itself is not authorized (备案). */
export const PID_METHODS = new Set([
  'pdd.ddk.goods.search',
  'pdd.ddk.goods.detail',
  'pdd.ddk.goods.promotion.url.generate',
  'pdd.ddk.member.authority.query',
  'pdd.ddk.rp.prom.url.generate',
]);

function callOptions(opts: ApiCallOptions): CallOptions {
  return opts.signal ? { signal: opts.signal } : {};
}
