import { cleanText } from './format.ts';
import { PID_METHODS, SIDE_EFFECT_METHODS } from './pdd/api.ts';
import { PddApiError, PddTransportError } from './pdd/client.ts';

/** Required settings are missing; the message lists them. */
export class ConfigError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`Missing settings: ${missing.join(', ')}`);
    this.name = 'ConfigError';
    this.missing = missing;
  }
}

export type ErrorCategory =
  | 'config'
  | 'pid_not_authorized'
  | 'signature'
  | 'rate_limit'
  | 'client_access'
  | 'api'
  | 'timeout'
  | 'cancelled'
  | 'network'
  | 'http'
  | 'parse'
  | 'internal';

export interface ExplainedError {
  error: Record<string, unknown>;
  hint: string;
}

const MAX_MESSAGE = 300;

// Error texts are not documented reliably, so codes are checked first and texts second.
const PID_AUTH_PATTERN = /备案|推广位.{0,10}(未|没有|无).{0,4}(授权|绑定)|(未|没有).{0,4}(授权|绑定).{0,10}推广位|\bpid\b.{0,20}(not|un)\s*(authori[sz]ed|bound)/i;
const SIGN_PATTERN = /签名|\bsign\b|signature/i;
const RATE_PATTERN = /频繁|限流|too many|rate limit|frequen/i;
const CLIENT_PATTERN = /client_id|应用|无权限|权限不足|没有.{0,4}授权访问|未授权访问|未绑定|permission|forbidden/i;

/** Which kind of failure this is. Everything except "api" is not specific to one product. */
export function classifyError(err: unknown): ErrorCategory {
  if (err instanceof ConfigError) return 'config';
  if (err instanceof PddTransportError) return err.kind;
  if (err instanceof PddApiError) {
    const text = [err.errorMsg, err.subMsg].filter(Boolean).join(' ');
    if (PID_METHODS.has(err.method) && (err.subCode === '60001' || PID_AUTH_PATTERN.test(text))) return 'pid_not_authorized';
    if (err.code === 20004 || SIGN_PATTERN.test(text)) return 'signature';
    if (err.code === 70031 || RATE_PATTERN.test(text)) return 'rate_limit';
    if (err.code === 10016 || CLIENT_PATTERN.test(text)) return 'client_access';
    return 'api';
  }
  return 'internal';
}

/** True when the same call for other products would fail the same way. */
export function isSystemicError(err: unknown): boolean {
  return classifyError(err) !== 'api';
}

/** Turns any thrown error into a compact payload with a hint on what to do next. */
export function explainError(err: unknown): ExplainedError {
  const category = classifyError(err);

  if (err instanceof ConfigError) {
    return {
      error: { type: 'config', missing: err.missing },
      hint:
        `Server is not configured: ${err.missing.join(', ')} not set. ` +
        'Call pdd_setup (action "status") for setup instructions.',
    };
  }

  if (err instanceof PddApiError) {
    const error: Record<string, unknown> = {
      type: 'api',
      category,
      method: err.method,
      error_code: err.code,
      error_msg: cleanText(err.errorMsg, MAX_MESSAGE),
      sub_code: cleanText(err.subCode, 50),
      sub_msg: cleanText(err.subMsg, MAX_MESSAGE),
      request_id: cleanText(err.requestId, 100),
    };
    for (const key of Object.keys(error)) if (error[key] === undefined) delete error[key];
    return { error, hint: hintFor(category) };
  }

  if (err instanceof PddTransportError) {
    const error: Record<string, unknown> = { type: err.kind, method: err.method, message: cleanText(err.message, MAX_MESSAGE) };
    if (err.status !== undefined) error.status = err.status;
    let hint = hintFor(category, err.status);
    if (SIDE_EFFECT_METHODS.has(err.method) && (err.kind === 'timeout' || err.kind === 'network' || err.kind === 'http')) {
      hint =
        'The request may still have been executed by Pinduoduo. Do NOT retry blindly: first check with pdd_setup ' +
        'action "list_pids" whether the PID was created.';
    }
    return { error, hint };
  }

  const message = err instanceof Error ? err.message : String(err);
  return { error: { type: 'internal', message: cleanText(message, MAX_MESSAGE) }, hint: hintFor('internal') };
}

function hintFor(category: ErrorCategory, status?: number): string {
  switch (category) {
    case 'pid_not_authorized':
      return (
        'The PID is not authorized (备案) for this account. Call pdd_setup with action "authorize_link", ' +
        'open the returned link on a phone with the Pinduoduo app (or WeChat), confirm, then check pdd_setup "status".'
      );
    case 'signature':
      return (
        'Signature rejected: check PDD_CLIENT_SECRET (no extra spaces or quotes) and that the computer clock is correct ' +
        '(the gateway rejects timestamps more than ~10 minutes off).'
      );
    case 'rate_limit':
      return 'Rate limited by Pinduoduo. Wait a minute and retry; avoid with_links on large pages.';
    case 'client_access':
      return (
        'The app has no access to this method: check that client_id is correct, the app is of type 多多客联盟 and approved, ' +
        'and that it is bound to the 多多进宝 account at jinbao.pinduoduo.com.'
      );
    case 'api':
      return 'Pinduoduo rejected the request. Show error_msg / sub_msg to the user; they explain the cause.';
    case 'timeout':
      return 'Pinduoduo gateway timed out. Retry later; if it keeps happening, check the network/VPN or raise PDD_TIMEOUT_MS.';
    case 'cancelled':
      return 'The request was cancelled.';
    case 'network':
      return 'Could not reach gw-api.pinduoduo.com. Check the internet connection, VPN or proxy.';
    case 'http':
      return `Gateway answered HTTP ${status ?? '?'}. Usually temporary: retry later.`;
    case 'parse':
      return 'Gateway answered with an unexpected format. The API may have changed or a proxy intercepted the request.';
    case 'config':
      return 'Call pdd_setup (action "status") for setup instructions.';
    case 'internal':
      return 'Unexpected error inside pdd-mcp.';
  }
}
