import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../../../utils/apiError.ts';
import { parseIdempotencyKey } from '../checkoutIdempotencyKeys.validation.ts';
import { hashIdempotencyPayload } from '../checkoutIdempotencyKeys.model.ts';

const assertApiError = (
  fn: () => unknown,
  expected: { statusCode: number; code: string },
) => {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.statusCode, expected.statusCode);
    assert.equal(error.code, expected.code);
    return true;
  });
};

test('parseIdempotencyKey accepts a valid trimmed key', () => {
  assert.equal(parseIdempotencyKey('  idem-key-12345  '), 'idem-key-12345');
});

test('parseIdempotencyKey rejects missing key with IDEMPOTENCY_KEY_REQUIRED', async () => {
  assertApiError(() => parseIdempotencyKey(undefined), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_REQUIRED',
  });
  assertApiError(() => parseIdempotencyKey(''), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_REQUIRED',
  });
  assertApiError(() => parseIdempotencyKey('   '), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_REQUIRED',
  });
});

test('parseIdempotencyKey rejects too-short key with IDEMPOTENCY_KEY_INVALID', async () => {
  assertApiError(() => parseIdempotencyKey('short'), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_INVALID',
  });
});

test('parseIdempotencyKey rejects too-long key with IDEMPOTENCY_KEY_INVALID', async () => {
  assertApiError(() => parseIdempotencyKey('a'.repeat(129)), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_INVALID',
  });
});

test('parseIdempotencyKey rejects control-character key with IDEMPOTENCY_KEY_INVALID', async () => {
  assertApiError(() => parseIdempotencyKey('valid-key-\n-123'), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_INVALID',
  });
  assertApiError(() => parseIdempotencyKey('valid-key-\u0000-123'), {
    statusCode: 400,
    code: 'IDEMPOTENCY_KEY_INVALID',
  });
});

test('hashIdempotencyPayload is stable for equivalent objects with different key order', () => {
  const a = { orderId: 'ord_1', amount: 100, nested: { b: 2, a: 1 } };
  const b = { nested: { a: 1, b: 2 }, amount: 100, orderId: 'ord_1' };

  const hashA = hashIdempotencyPayload(a);
  const hashB = hashIdempotencyPayload(b);

  assert.equal(hashA, hashB);
  assert.match(hashA, /^[a-f0-9]{64}$/);
});

test('hashIdempotencyPayload produces different hashes for different payloads', () => {
  const hashA = hashIdempotencyPayload({ orderId: 'order-a' });
  const hashB = hashIdempotencyPayload({ orderId: 'order-b' });

  assert.notEqual(hashA, hashB);
});

test('hashIdempotencyPayload handles JSON-compatible edge cases supported by current implementation', () => {
  const payload = {
    string: 'value',
    number: 42,
    zero: 0,
    boolTrue: true,
    boolFalse: false,
    nil: null,
    arr: [1, 'two', false, null, { z: 1, a: 2 }],
    nested: { b: [3, 2, 1], a: { d: 'x', c: 'y' } },
  };
  const reordered = {
    nested: { a: { c: 'y', d: 'x' }, b: [3, 2, 1] },
    arr: [1, 'two', false, null, { a: 2, z: 1 }],
    nil: null,
    boolFalse: false,
    boolTrue: true,
    zero: 0,
    number: 42,
    string: 'value',
  };

  const hash = hashIdempotencyPayload(payload);
  assert.equal(hash, hashIdempotencyPayload(reordered));
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, hashIdempotencyPayload({ ...payload, number: 43 }));
});
