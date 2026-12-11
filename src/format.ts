import type { PromotionUrl, RawGoods } from './pdd/api.ts';

/** merchant_type codes from the 多多进宝 docs. */
const MERCHANT_TYPES: Record<number, string> = {
  1: 'individual',
  2: 'enterprise',
  3: 'flagship',
  4: 'exclusive',
  5: 'specialty',
  6: 'regular',
};

export const SHOP_TYPE_CODES: Record<string, number> = Object.fromEntries(
  Object.entries(MERCHANT_TYPES).map(([code, name]) => [name, Number(code)]),
);

// Seller-controlled text goes back to the model: keep it short and strip invisible characters.
const LIMITS = { name: 200, short: 100, tag: 50, tags: 10, description: 500, url: 2000 } as const;
const MAX_GALLERY = 5;

export interface Coupon {
  discount_yuan: number;
  min_order_yuan?: number;
  /** false when the coupon is used up, expired or not started yet. */
  active: boolean;
  /** false when the cheapest SKU price is below the coupon threshold. */
  applies_to_item_price: boolean;
  remain?: number;
  starts_at?: string;
  ends_at?: string;
}

export interface FormattedGoods {
  goods_sign: string;
  name?: string;
  price_yuan?: number;
  single_price_yuan?: number;
  coupon?: Coupon;
  price_after_coupon_yuan?: number;
  sales?: string;
  shop?: { name?: string; type?: string };
  ratings?: { description?: string; logistics?: string; service?: string };
  tags?: string[];
  brand?: string;
  category?: string;
  image?: string;
}

export interface FormattedGoodsDetail extends FormattedGoods {
  description?: string;
  gallery?: string[];
  video?: string;
  has_shop_coupon?: boolean;
}

export interface FormattedLink {
  url?: string;
  short_url?: string;
  mobile_url?: string;
  mobile_short_url?: string;
  /** pinduoduo:// deep link that opens the app. */
  app_url?: string;
}

/** Parses a number that may come as a JSON number or a numeric string. */
export function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** fen (1/100 CNY) → yuan, rounded to 2 decimals. */
export function fenToYuan(value: unknown): number | undefined {
  const fen = toNumber(value);
  if (fen === undefined) return undefined;
  return Math.round(fen) / 100;
}

/** yuan → fen, for request filters. */
export function yuanToFen(yuan: number): number {
  return Math.round(yuan * 100);
}

function toBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

/**
 * Untrusted text → single line without control / format (bidi, zero-width) characters,
 * cut to `max` characters.
 */
export function cleanText(value: unknown, max: number): string | undefined {
  let text: string;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
  else return undefined;
  text = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Only https:// URLs (or the given extra schemes) without credentials pass. */
export function safeUrl(value: unknown, extraSchemes: string[] = []): string | undefined {
  if (typeof value !== 'string' || value.length > LIMITS.url) return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && !extraSchemes.includes(url.protocol)) return undefined;
  if (url.username || url.password) return undefined;
  return url.href;
}

function urlList(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.map((v) => safeUrl(v)).filter((v): v is string => v !== undefined).slice(0, max);
  return list.length > 0 ? list : undefined;
}

function tagList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value
    .map((v) => cleanText(v, LIMITS.tag))
    .filter((v): v is string => v !== undefined)
    .slice(0, LIMITS.tags);
  return list.length > 0 ? list : undefined;
}

/** UNIX seconds → ISO 8601 timestamp in UTC. */
export function secondsToIso(value: unknown): string | undefined {
  const seconds = toNumber(value);
  if (seconds === undefined || seconds <= 0) return undefined;
  return new Date(seconds * 1000).toISOString();
}

/** Removes undefined fields and empty nested objects so the model sees compact JSON. */
export function compact<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const nested = compact(value as Record<string, unknown>);
      if (Object.keys(nested).length === 0) continue;
      out[key] = nested;
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

export function formatCoupon(raw: RawGoods, nowMs: number = Date.now()): Coupon | undefined {
  const discountFen = toNumber(raw.coupon_discount);
  if (!toBool(raw.has_coupon) || discountFen === undefined || discountFen <= 0) return undefined;

  const priceFen = toNumber(raw.min_group_price);
  const minOrderFen = toNumber(raw.coupon_min_order_amount);
  const remain = toNumber(raw.coupon_remain_quantity);
  const startSec = toNumber(raw.coupon_start_time);
  const endSec = toNumber(raw.coupon_end_time ?? raw.coupon_end);
  const nowSec = nowMs / 1000;

  const active =
    (remain === undefined || remain > 0) &&
    (startSec === undefined || startSec <= 0 || startSec <= nowSec) &&
    (endSec === undefined || endSec <= 0 || nowSec < endSec);
  const applies = priceFen === undefined || minOrderFen === undefined || priceFen >= minOrderFen;

  return compact({
    discount_yuan: Math.round(discountFen) / 100,
    min_order_yuan: fenToYuan(minOrderFen),
    active,
    applies_to_item_price: applies,
    remain,
    starts_at: secondsToIso(startSec),
    ends_at: secondsToIso(endSec),
  });
}

export function formatGoods(raw: RawGoods, nowMs: number = Date.now()): FormattedGoods {
  const coupon = formatCoupon(raw, nowMs);
  const priceFen = toNumber(raw.min_group_price);
  let priceAfterCoupon: number | undefined;
  if (priceFen !== undefined) {
    const usable = coupon !== undefined && coupon.active && coupon.applies_to_item_price;
    const discountFen = usable ? (toNumber(raw.coupon_discount) ?? 0) : 0;
    priceAfterCoupon = Math.max(0, Math.round(priceFen) - Math.round(discountFen)) / 100;
  }
  const merchantType = toNumber(raw.merchant_type);
  return compact({
    goods_sign: cleanText(raw.goods_sign, LIMITS.short) ?? '',
    name: cleanText(raw.goods_name, LIMITS.name),
    price_yuan: fenToYuan(raw.min_group_price),
    single_price_yuan: fenToYuan(raw.min_normal_price),
    coupon,
    price_after_coupon_yuan: priceAfterCoupon,
    sales: cleanText(raw.sales_tip, LIMITS.tag),
    shop: {
      name: cleanText(raw.mall_name, LIMITS.short),
      type: merchantType === undefined ? undefined : MERCHANT_TYPES[merchantType],
    },
    ratings: {
      description: cleanText(raw.desc_txt, LIMITS.tag),
      logistics: cleanText(raw.lgst_txt, LIMITS.tag),
      service: cleanText(raw.serv_txt, LIMITS.tag),
    },
    tags: tagList(raw.unified_tags),
    brand: cleanText(raw.brand_name, LIMITS.short),
    category: cleanText(raw.opt_name, LIMITS.short) ?? cleanText(raw.category_name, LIMITS.short),
    image: safeUrl(raw.goods_thumbnail_url) ?? safeUrl(raw.goods_image_url),
  });
}

export function formatGoodsDetail(raw: RawGoods, nowMs: number = Date.now()): FormattedGoodsDetail {
  const base = formatGoods(raw, nowMs);
  return compact({
    ...base,
    image: safeUrl(raw.goods_image_url) ?? base.image,
    description: cleanText(raw.goods_desc, LIMITS.description),
    gallery: urlList(raw.goods_gallery_urls, MAX_GALLERY),
    video: urlList(raw.video_urls, 1)?.[0],
    // Shop-coupon amounts have no documented units yet, so only the fact is reported.
    has_shop_coupon: toBool(raw.has_mall_coupon) ? true : undefined,
  });
}

/** All link variants returned by the API (https / pinduoduo:// only). */
export function formatLink(raw: PromotionUrl | undefined): FormattedLink | undefined {
  if (!raw) return undefined;
  const link = compact({
    url: safeUrl(raw.url),
    short_url: safeUrl(raw.short_url),
    mobile_url: safeUrl(raw.mobile_url),
    mobile_short_url: safeUrl(raw.mobile_short_url),
    app_url: safeUrl(raw.schema_url, ['pinduoduo:']),
  });
  return Object.keys(link).length > 0 ? link : undefined;
}

/** The single link to show a user: short H5 link first. */
export function bestLink(link: FormattedLink | undefined): string | undefined {
  if (!link) return undefined;
  return link.short_url ?? link.url ?? link.mobile_short_url ?? link.mobile_url;
}
