import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * The gateway is fixed on purpose: an overridable URL would let anyone who can edit the
 * env file redirect signed requests (and affiliate links) to another host.
 */
export const GATEWAY_URL = 'https://gw-api.pinduoduo.com/api/router';
export const DEFAULT_UID = 'claude';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_ENV_FILE = join(homedir(), '.config', 'pdd-mcp', '.env');
/** custom_parameters is limited to 64 bytes by the API. */
const MAX_CUSTOM_PARAMETERS_BYTES = 64;

export interface PddConfig {
  clientId?: string;
  clientSecret?: string;
  pid?: string;
  /** JSON string sent as custom_parameters, or undefined when disabled (PDD_UID=""). */
  customParameters?: string;
  timeoutMs: number;
  /** PDD_ALLOW_CREATE_PID=1 registers the pdd_create_pid tool (it changes the account). */
  allowCreatePid: boolean;
  /** Env file the values were read from, if any. */
  envFile?: string;
  /** Problems found while loading; reported by pdd_setup and logged to stderr. */
  warnings: string[];
}

export interface LoadConfigOptions {
  env?: Record<string, string | undefined>;
  /** Used when PDD_ENV_FILE is not set and the file exists. */
  defaultEnvFile?: string;
}

/**
 * Reads settings from process env and, optionally, an env file.
 * Non-empty environment variables win over the file; an empty one (e.g. an unset
 * "${VAR}" in the Claude config) falls back to the file. The file is PDD_ENV_FILE or
 * ~/.config/pdd-mcp/.env when that exists, so secrets need not live in the Claude config.
 */
export function loadConfig(options: LoadConfigOptions = {}): PddConfig {
  const env = options.env ?? process.env;
  const warnings: string[] = [];

  let fileVars: Record<string, string | undefined> = {};
  let envFile: string | undefined;
  const explicitFile = nonEmpty(env.PDD_ENV_FILE);
  const candidate = explicitFile ?? options.defaultEnvFile ?? DEFAULT_ENV_FILE;
  if (explicitFile || existsSync(candidate)) {
    try {
      fileVars = parseEnv(readFileSync(candidate, 'utf8'));
      envFile = candidate;
      const mode = statSync(candidate).mode;
      if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
        warnings.push(`Env file ${candidate} is readable by other users; run: chmod 600 "${candidate}"`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push(`Could not read env file ${candidate}: ${reason}`);
    }
  }

  /** Non-empty env value, else non-empty file value. */
  const get = (name: string): string | undefined => nonEmpty(env[name]) ?? nonEmpty(fileVars[name]);

  const clientId = get('PDD_CLIENT_ID');
  const clientSecret = get('PDD_CLIENT_SECRET');
  const pid = get('PDD_PID');

  // PDD_UID is the one setting where an explicit empty value means "off".
  const uidRaw = env.PDD_UID !== undefined ? env.PDD_UID : fileVars.PDD_UID;
  const uid = uidRaw === undefined ? DEFAULT_UID : uidRaw.trim();
  let customParameters: string | undefined;
  if (uid !== '') {
    customParameters = JSON.stringify({ uid });
    if (Buffer.byteLength(customParameters, 'utf8') > MAX_CUSTOM_PARAMETERS_BYTES) {
      warnings.push(`PDD_UID is too long: custom_parameters must fit in ${MAX_CUSTOM_PARAMETERS_BYTES} bytes; it is not sent.`);
      customParameters = undefined;
    }
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const timeoutRaw = get('PDD_TIMEOUT_MS');
  if (timeoutRaw !== undefined) {
    const parsed = Number(timeoutRaw);
    if (Number.isInteger(parsed) && parsed >= 1000 && parsed <= 120_000) timeoutMs = parsed;
    else warnings.push(`PDD_TIMEOUT_MS must be an integer 1000..120000; using ${DEFAULT_TIMEOUT_MS}.`);
  }

  const allowCreatePid = get('PDD_ALLOW_CREATE_PID') === '1';

  return { clientId, clientSecret, pid, customParameters, timeoutMs, allowCreatePid, envFile, warnings };
}

/** Which required settings are absent for an operation. */
export function missingSettings(config: PddConfig, needPid: boolean): string[] {
  const missing: string[] = [];
  if (!config.clientId) missing.push('PDD_CLIENT_ID');
  if (!config.clientSecret) missing.push('PDD_CLIENT_SECRET');
  if (needPid && !config.pid) missing.push('PDD_PID');
  return missing;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}
