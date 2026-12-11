import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { DEFAULT_TIMEOUT_MS, loadConfig, missingSettings } from '../src/config.ts';

const dir = mkdtempSync(join(tmpdir(), 'pdd-mcp-config-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const NO_FILE = join(dir, 'does-not-exist.env');

function writeEnv(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, body, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

describe('loadConfig', () => {
  it('reads values from env with defaults', () => {
    const config = loadConfig({
      env: { PDD_CLIENT_ID: ' cid ', PDD_CLIENT_SECRET: 'sec', PDD_PID: '1_2' },
      defaultEnvFile: NO_FILE,
    });
    assert.equal(config.clientId, 'cid');
    assert.equal(config.clientSecret, 'sec');
    assert.equal(config.pid, '1_2');
    assert.equal(config.customParameters, '{"uid":"claude"}');
    assert.equal(config.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(config.envFile, undefined);
    assert.equal(config.allowCreatePid, false);
    assert.deepEqual(config.warnings, []);
  });

  it('treats empty values as missing', () => {
    const config = loadConfig({ env: { PDD_CLIENT_ID: '', PDD_CLIENT_SECRET: '   ' }, defaultEnvFile: NO_FILE });
    assert.equal(config.clientId, undefined);
    assert.equal(config.clientSecret, undefined);
    assert.deepEqual(missingSettings(config, true), ['PDD_CLIENT_ID', 'PDD_CLIENT_SECRET', 'PDD_PID']);
    assert.deepEqual(missingSettings(config, false), ['PDD_CLIENT_ID', 'PDD_CLIENT_SECRET']);
  });

  it('reads the default env file when present', () => {
    const file = writeEnv('default.env', 'PDD_CLIENT_ID=file_id\nPDD_CLIENT_SECRET="file secret"\nPDD_PID=9_9\n');
    const config = loadConfig({ env: {}, defaultEnvFile: file });
    assert.equal(config.clientId, 'file_id');
    assert.equal(config.clientSecret, 'file secret');
    assert.equal(config.pid, '9_9');
    assert.equal(config.envFile, file);
  });

  it('lets explicit env override the file', () => {
    const file = writeEnv('override.env', 'PDD_CLIENT_ID=file_id\nPDD_PID=9_9\n');
    const config = loadConfig({ env: { PDD_ENV_FILE: file, PDD_CLIENT_ID: 'env_id' } });
    assert.equal(config.clientId, 'env_id');
    assert.equal(config.pid, '9_9');
  });

  it('falls back to the file when an env value is empty', () => {
    const file = writeEnv('fallback.env', 'PDD_CLIENT_SECRET=from_file\nPDD_UID=\n');
    const config = loadConfig({ env: { PDD_ENV_FILE: file, PDD_CLIENT_SECRET: '' } });
    assert.equal(config.clientSecret, 'from_file');
    // PDD_UID is the exception: an explicit empty value in the file disables custom_parameters.
    assert.equal(config.customParameters, undefined);
  });

  it('warns when the env file is readable by others', { skip: process.platform === 'win32' }, () => {
    const file = writeEnv('open.env', 'PDD_CLIENT_ID=x\n');
    chmodSync(file, 0o644);
    const config = loadConfig({ env: { PDD_ENV_FILE: file } });
    assert.equal(config.clientId, 'x');
    assert.match(config.warnings[0]!, /chmod 600/);
  });

  it('enables pdd_create_pid only with PDD_ALLOW_CREATE_PID=1', () => {
    assert.equal(loadConfig({ env: { PDD_ALLOW_CREATE_PID: '1' }, defaultEnvFile: NO_FILE }).allowCreatePid, true);
    assert.equal(loadConfig({ env: { PDD_ALLOW_CREATE_PID: 'yes' }, defaultEnvFile: NO_FILE }).allowCreatePid, false);
  });

  it('warns when an explicit PDD_ENV_FILE cannot be read', () => {
    const config = loadConfig({ env: { PDD_ENV_FILE: NO_FILE } });
    assert.equal(config.envFile, undefined);
    assert.equal(config.warnings.length, 1);
    assert.match(config.warnings[0]!, /Could not read env file/);
  });

  it('disables custom_parameters with an empty PDD_UID', () => {
    assert.equal(loadConfig({ env: { PDD_UID: '' }, defaultEnvFile: NO_FILE }).customParameters, undefined);
    assert.equal(loadConfig({ env: { PDD_UID: 'me' }, defaultEnvFile: NO_FILE }).customParameters, '{"uid":"me"}');
  });

  it('rejects a PDD_UID that does not fit in 64 bytes', () => {
    const config = loadConfig({ env: { PDD_UID: 'x'.repeat(60) }, defaultEnvFile: NO_FILE });
    assert.equal(config.customParameters, undefined);
    assert.match(config.warnings[0]!, /too long/);
  });

  it('validates PDD_TIMEOUT_MS', () => {
    assert.equal(loadConfig({ env: { PDD_TIMEOUT_MS: '30000' }, defaultEnvFile: NO_FILE }).timeoutMs, 30000);
    const bad = loadConfig({ env: { PDD_TIMEOUT_MS: 'soon' }, defaultEnvFile: NO_FILE });
    assert.equal(bad.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(bad.warnings.length, 1);
  });
});
