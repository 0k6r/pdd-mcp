import { createHash } from 'node:crypto';

/**
 * Converts request parameters to the exact string form they are sent (and signed) in.
 *
 * - strings are kept as-is, numbers via String(), booleans as "true"/"false";
 * - arrays and objects are JSON-encoded (this is how the PDD gateway expects
 *   goods_sign_list, range_list, p_id_list, custom_parameters, ...);
 * - undefined, null and empty strings are dropped: they are neither sent nor signed.
 */
export function serializeParams(params: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    let str: string;
    if (typeof value === 'string') {
      str = value;
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new TypeError(`Parameter "${key}" is not a finite number`);
      str = String(value);
    } else if (typeof value === 'bigint') {
      str = value.toString();
    } else if (typeof value === 'boolean') {
      str = value ? 'true' : 'false';
    } else if (typeof value === 'object') {
      str = JSON.stringify(value);
    } else {
      throw new TypeError(`Parameter "${key}" has unsupported type ${typeof value}`);
    }
    if (str === '') continue;
    out[key] = str;
  }
  return out;
}

/**
 * Pinduoduo Open Platform request signature:
 * MD5(secret + k1 + v1 + k2 + v2 + ... + secret), keys sorted ascending, "sign" excluded,
 * hex digest in upper case.
 */
export function sign(params: Record<string, string>, clientSecret: string): string {
  const keys = Object.keys(params)
    .filter((key) => key !== 'sign')
    .sort();
  let base = clientSecret;
  for (const key of keys) base += key + params[key];
  base += clientSecret;
  return createHash('md5').update(base, 'utf8').digest('hex').toUpperCase();
}
