import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConfigError, classifyError, explainError, isSystemicError } from '../src/errors.ts';
import { PddApiError, PddTransportError } from '../src/pdd/client.ts';

function apiError(body: Record<string, unknown>, method = 'pdd.ddk.goods.search'): PddApiError {
  return new PddApiError(method, body);
}

describe('explainError', () => {
  it('explains missing settings', () => {
    const { error, hint } = explainError(new ConfigError(['PDD_PID']));
    assert.deepEqual(error, { type: 'config', missing: ['PDD_PID'] });
    assert.match(hint, /pdd_setup/);
  });

  it('keeps the raw API error fields and drops absent ones', () => {
    const { error } = explainError(apiError({ error_code: 50001, error_msg: 'x', request_id: 'r1' }));
    assert.deepEqual(error, { type: 'api', category: 'api', method: 'pdd.ddk.goods.search', error_code: 50001, error_msg: 'x', request_id: 'r1' });
  });

  it('points an unauthorized PID to authorize_link', () => {
    assert.match(explainError(apiError({ error_code: 50001, sub_code: '60001' })).hint, /authorize_link/);
    assert.match(explainError(apiError({ error_code: 50001, sub_msg: '该推广位未备案' })).hint, /authorize_link/);
  });

  it('does not blame the PID for app-level authorization errors', () => {
    const appError = apiError({ error_code: 50001, error_msg: '用户没有授权访问此接口' }, 'pdd.ddk.goods.pid.query');
    assert.equal(classifyError(appError), 'client_access');
    assert.doesNotMatch(explainError(appError).hint, /authorize_link/);
    // Same text on a PID method is still not a PID problem.
    assert.equal(classifyError(apiError({ error_code: 50001, error_msg: '用户没有授权访问此接口' })), 'client_access');
    // A 60001 on a method that does not use the PID is not a PID problem either.
    assert.notEqual(classifyError(apiError({ sub_code: '60001' }, 'pdd.ddk.goods.pid.query')), 'pid_not_authorized');
  });

  it('cleans and limits API messages', () => {
    const { error } = explainError(apiError({ error_code: 1, error_msg: `bad\u202E${'x'.repeat(1000)}` }));
    assert.equal(String(error.error_msg).length, 301);
    assert.ok(!String(error.error_msg).includes('\u202E'));
  });

  it('explains a signature error', () => {
    assert.match(explainError(apiError({ error_code: 20004, error_msg: 'x' })).hint, /PDD_CLIENT_SECRET/);
    assert.match(explainError(apiError({ error_code: 1, error_msg: '签名错误' })).hint, /PDD_CLIENT_SECRET/);
  });

  it('does not mistake goods_sign messages for signature errors', () => {
    assert.doesNotMatch(explainError(apiError({ error_code: 50001, sub_msg: 'goods_sign无效' })).hint, /PDD_CLIENT_SECRET/);
  });

  it('explains rate limits and client_id problems', () => {
    assert.match(explainError(apiError({ error_code: 70031 })).hint, /Rate limited/);
    assert.match(explainError(apiError({ error_code: 10016 })).hint, /client_id/);
  });

  it('falls back to a generic hint', () => {
    assert.match(explainError(apiError({ error_code: 12345, error_msg: '未知' })).hint, /error_msg/);
  });

  it('explains transport errors', () => {
    const timeout = explainError(new PddTransportError('timeout', 'm', 'slow'));
    assert.equal(timeout.error.type, 'timeout');
    assert.match(timeout.hint, /timed out/);
    const http = explainError(new PddTransportError('http', 'm', 'bad', 503));
    assert.equal(http.error.status, 503);
    assert.match(http.hint, /503/);
    assert.match(explainError(new PddTransportError('network', 'm', 'x')).hint, /gw-api\.pinduoduo\.com/);
    assert.match(explainError(new PddTransportError('parse', 'm', 'x')).hint, /unexpected format/);
  });

  it('warns against blind retries of side-effect calls', () => {
    const hint = explainError(new PddTransportError('timeout', 'pdd.ddk.goods.pid.generate', 'slow')).hint;
    assert.match(hint, /Do NOT retry/);
    assert.match(hint, /list_pids/);
  });

  it('explains cancellation', () => {
    assert.match(explainError(new PddTransportError('cancelled', 'm', 'x')).hint, /cancelled/);
  });

  it('tells systemic failures from item-specific ones', () => {
    assert.equal(isSystemicError(apiError({ sub_code: '60001' })), true);
    assert.equal(isSystemicError(apiError({ error_code: 70031 })), true);
    assert.equal(isSystemicError(new PddTransportError('network', 'm', 'x')), true);
    assert.equal(isSystemicError(new ConfigError(['PDD_PID'])), true);
    assert.equal(isSystemicError(apiError({ error_code: 50001, sub_msg: 'goods_sign无效' })), false);
  });

  it('wraps unknown errors', () => {
    assert.deepEqual(explainError(new Error('boom')).error, { type: 'internal', message: 'boom' });
    assert.deepEqual(explainError('boom').error, { type: 'internal', message: 'boom' });
  });
});
