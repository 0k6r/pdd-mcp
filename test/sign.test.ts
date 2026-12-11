import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { serializeParams, sign } from '../src/pdd/sign.ts';

describe('serializeParams', () => {
  it('keeps strings, stringifies numbers and booleans', () => {
    assert.deepEqual(serializeParams({ a: 'x', b: 1, c: 0, d: true, e: false, f: 12.5 }), {
      a: 'x',
      b: '1',
      c: '0',
      d: 'true',
      e: 'false',
      f: '12.5',
    });
  });

  it('JSON-encodes arrays and objects', () => {
    assert.deepEqual(
      serializeParams({
        goods_sign_list: ['a', 'b'],
        custom_parameters: { uid: 'mcp' },
        range_list: [{ range_id: 0, range_from: 1000 }],
      }),
      {
        goods_sign_list: '["a","b"]',
        custom_parameters: '{"uid":"mcp"}',
        range_list: '[{"range_id":0,"range_from":1000}]',
      },
    );
  });

  it('drops undefined, null and empty strings', () => {
    assert.deepEqual(serializeParams({ a: undefined, b: null, c: '', d: 'ok' }), { d: 'ok' });
  });

  it('rejects non-finite numbers', () => {
    assert.throws(() => serializeParams({ page: Number.NaN }), /finite/);
    assert.throws(() => serializeParams({ page: Number.POSITIVE_INFINITY }), /finite/);
  });
});

describe('sign', () => {
  // Vector built from the algorithm shared by three independent SDKs
  // (bububa/openpdd, dtapps/go-library, aspxdiyer/pddclient).
  const params = serializeParams({
    type: 'pdd.ddk.goods.search',
    client_id: 'test_client_id',
    timestamp: 1700000000,
    data_type: 'JSON',
    keyword: '蓝牙耳机',
    page: 1,
    page_size: 20,
    pid: '1234567_7654321',
    with_coupon: false,
    custom_parameters: { uid: 'mcp' },
    range_list: [{ range_id: 0, range_from: 1000, range_to: 5000 }],
  });

  it('matches the reference vector', () => {
    assert.equal(sign(params, 'test_secret'), '601B1DB907D181701F73133E994B5E2B');
  });

  it('is MD5(secret + sorted key/value pairs + secret) in upper case', () => {
    const base =
      'test_secret' +
      'client_idtest_client_id' +
      'custom_parameters{"uid":"mcp"}' +
      'data_typeJSON' +
      'keyword蓝牙耳机' +
      'page1' +
      'page_size20' +
      'pid1234567_7654321' +
      'range_list[{"range_id":0,"range_from":1000,"range_to":5000}]' +
      'timestamp1700000000' +
      'typepdd.ddk.goods.search' +
      'with_couponfalse' +
      'test_secret';
    const expected = createHash('md5').update(base, 'utf8').digest('hex').toUpperCase();
    assert.equal(sign(params, 'test_secret'), expected);
  });

  it('ignores an existing sign parameter and key order', () => {
    const shuffled = Object.fromEntries(Object.entries(params).reverse());
    assert.equal(sign({ ...shuffled, sign: 'WHATEVER' }, 'test_secret'), sign(params, 'test_secret'));
  });

  it('changes when any value or the secret changes', () => {
    const base = sign(params, 'test_secret');
    assert.notEqual(sign({ ...params, version: 'V1' }, 'test_secret'), base);
    assert.notEqual(sign({ ...params, page: '2' }, 'test_secret'), base);
    assert.notEqual(sign(params, 'other_secret'), base);
  });
});
