import { serializeParams, sign } from './sign.ts';

export type FetchFn = typeof fetch;

/** Error returned by the gateway in an `error_response` envelope. */
export class PddApiError extends Error {
  readonly code: number | undefined;
  readonly subCode: string | undefined;
  readonly errorMsg: string | undefined;
  readonly subMsg: string | undefined;
  readonly requestId: string | undefined;
  readonly method: string;

  constructor(method: string, body: Record<string, unknown>) {
    const code = toOptionalNumber(body.error_code);
    const errorMsg = toOptionalString(body.error_msg);
    const subCode = toOptionalString(body.sub_code);
    const subMsg = toOptionalString(body.sub_msg);
    const parts = [`PDD API error in ${method}`];
    if (code !== undefined) parts.push(`code ${code}`);
    if (errorMsg) parts.push(errorMsg);
    if (subCode) parts.push(`sub_code ${subCode}`);
    if (subMsg) parts.push(subMsg);
    super(parts.join(': '));
    this.name = 'PddApiError';
    this.method = method;
    this.code = code;
    this.errorMsg = errorMsg;
    this.subCode = subCode;
    this.subMsg = subMsg;
    this.requestId = toOptionalString(body.request_id);
  }
}

export type TransportErrorKind = 'timeout' | 'cancelled' | 'network' | 'http' | 'parse';

/** The gateway could not be reached or answered with something that is not a PDD response. */
export class PddTransportError extends Error {
  readonly kind: TransportErrorKind;
  readonly method: string;
  readonly status: number | undefined;

  constructor(kind: TransportErrorKind, method: string, message: string, status?: number, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PddTransportError';
    this.kind = kind;
    this.method = method;
    this.status = status;
  }
}

export interface PddClientOptions {
  clientId: string;
  clientSecret: string;
  gatewayUrl: string;
  timeoutMs: number;
  fetch?: FetchFn;
  /** Milliseconds since epoch; injectable for tests. */
  now?: () => number;
  /** Base pause before the network retry (a random jitter of the same size is added). Default 500. */
  retryDelayMs?: number;
}

export interface CallOptions {
  /** Retry once on a network failure. Disable for calls with side effects. Default true. */
  retryOnNetworkError?: boolean;
  /** Caller cancellation (e.g. the MCP request was cancelled). */
  signal?: AbortSignal;
}

const MAX_BODY_PREVIEW = 200;

export class PddClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly gatewayUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly retryDelayMs: number;

  constructor(options: PddClientOptions) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.gatewayUrl = options.gatewayUrl;
    this.timeoutMs = options.timeoutMs;
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.retryDelayMs = options.retryDelayMs ?? 500;
  }

  /** Builds the signed form body for a call. Exposed for tests. */
  buildBody(method: string, params: Record<string, unknown>): URLSearchParams {
    const serialized = serializeParams({
      ...params,
      type: method,
      client_id: this.clientId,
      timestamp: Math.floor(this.now() / 1000),
      data_type: 'JSON',
    });
    serialized.sign = sign(serialized, this.clientSecret);
    return new URLSearchParams(serialized);
  }

  /**
   * Calls a gateway method and returns the payload under `responseKey`
   * (e.g. "goods_search_response"). Throws PddApiError / PddTransportError.
   */
  async call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    responseKey: string,
    options: CallOptions = {},
  ): Promise<T> {
    const attempts = options.retryOnNetworkError === false ? 1 : 2;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1 && this.retryDelayMs > 0) {
        await sleep(this.retryDelayMs + Math.random() * this.retryDelayMs, options.signal).catch(() => {});
      }
      if (options.signal?.aborted) throw new PddTransportError('cancelled', method, 'Request was cancelled');
      try {
        return await this.callOnce<T>(method, params, responseKey, options.signal);
      } catch (error) {
        lastError = error;
        if (!(error instanceof PddTransportError && error.kind === 'network')) throw error;
      }
    }
    throw lastError;
  }

  private async callOnce<T>(method: string, params: Record<string, unknown>, responseKey: string, cancel?: AbortSignal): Promise<T> {
    // Re-signed on every attempt so the timestamp stays fresh.
    const body = this.buildBody(method, params);
    let response: Response;
    try {
      response = await this.fetchFn(this.gatewayUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
          Accept: 'application/json',
        },
        body: body.toString(),
        // A redirect would re-POST the signed body to another host: refuse it.
        redirect: 'error',
        signal: cancel ? AbortSignal.any([cancel, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (cancel?.aborted) throw new PddTransportError('cancelled', method, 'Request was cancelled', undefined, error);
      if (isTimeout(error)) {
        throw new PddTransportError('timeout', method, `PDD gateway did not respond within ${this.timeoutMs} ms`, undefined, error);
      }
      throw new PddTransportError('network', method, `Network error while calling PDD gateway: ${describe(error)}`, undefined, error);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (cancel?.aborted) throw new PddTransportError('cancelled', method, 'Request was cancelled', response.status, error);
      if (isTimeout(error)) {
        throw new PddTransportError('timeout', method, `PDD gateway did not respond within ${this.timeoutMs} ms`, response.status, error);
      }
      throw new PddTransportError('network', method, `Failed to read PDD gateway response: ${describe(error)}`, response.status, error);
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      if (!response.ok) {
        throw new PddTransportError('http', method, `PDD gateway returned HTTP ${response.status}`, response.status, error);
      }
      throw new PddTransportError('parse', method, `PDD gateway returned non-JSON response: ${preview(text)}`, response.status, error);
    }

    if (isRecord(json) && isRecord(json.error_response)) {
      throw new PddApiError(method, json.error_response);
    }
    if (!response.ok) {
      throw new PddTransportError('http', method, `PDD gateway returned HTTP ${response.status}`, response.status);
    }
    if (!isRecord(json) || !isRecord(json[responseKey])) {
      const keys = isRecord(json) ? Object.keys(json).join(', ') : typeof json;
      throw new PddTransportError('parse', method, `Unexpected PDD response: expected "${responseKey}", got [${keys}]`, response.status);
    }
    return json[responseKey] as T;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    const causeText = cause instanceof Error ? ` (${cause.message})` : '';
    return `${error.message}${causeText}`;
  }
  return String(error);
}

function preview(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_BODY_PREVIEW ? `${trimmed.slice(0, MAX_BODY_PREVIEW)}…` : trimmed;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function toOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (typeof value === 'number') return String(value);
  return undefined;
}
