import assert from 'node:assert/strict';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import { toUserResponse } from '../../src/modules/users/users.service.ts';
import {
  parseAccountStatusUpdateRequest,
  parseUserIdParam,
} from '../../src/modules/users/users.validation.ts';

test('parseAccountStatusUpdateRequest accepts documented statuses', () => {
  for (const status of ['ACTIVE', 'INACTIVE', 'SUSPENDED'] as const) {
    assert.deepEqual(parseAccountStatusUpdateRequest({ status }), { status });
  }
});

test('parseAccountStatusUpdateRequest rejects invalid payloads', () => {
  const invalid: unknown[] = [
    undefined,
    null,
    [],
    'ACTIVE',
    {},
    { status: 'active' },
    { status: 'DELETED' },
    { status: 1 },
    { status: 'ACTIVE', role: 'ADMIN' },
    { status: 'ACTIVE', $set: { role: 'ADMIN' } },
  ];
  for (const body of invalid) {
    assert.throws(() => parseAccountStatusUpdateRequest(body), /VALIDATION_ERROR|must|unsupported/i);
  }
});

test('parseUserIdParam enforces strict 24-hex ObjectId', () => {
  const id = new ObjectId().toHexString();
  assert.equal(parseUserIdParam(id), id);

  const invalid: unknown[] = [
    undefined,
    null,
    123,
    {},
    { $ne: null },
    'not-an-object-id',
    'abcdefghijkl', // accepted by ObjectId.isValid (12 bytes) but not by OpenAPI pattern.
    `${id}extra`,
  ];
  for (const value of invalid) {
    assert.throws(() => parseUserIdParam(value), /userId must be a valid ObjectId/);
  }
});

test('toUserResponse maps BA user document to exact OpenAPI User shape', () => {
  const id = new ObjectId();
  const storeId = new ObjectId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const updatedAt = new Date('2026-01-02T00:00:00.000Z');

  const response = toUserResponse({
    _id: id,
    name: 'Manager One',
    email: 'manager@example.com',
    image: null,
    role: 'STORE_MANAGER',
    status: 'INACTIVE',
    assignedStoreId: storeId,
    createdAt,
    updatedAt,
    passwordHash: 'should-not-leak',
  } as never);

  assert.deepEqual(response, {
    id: id.toHexString(),
    name: 'Manager One',
    email: 'manager@example.com',
    image: null,
    role: 'STORE_MANAGER',
    status: 'INACTIVE',
    assignedStoreId: storeId.toHexString(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
});

test('toUserResponse handles string assignedStoreId, ISO timestamps, and authUser fallback', () => {
  const id = new ObjectId();
  const storeId = new ObjectId().toHexString();

  const response = toUserResponse(
    {
      _id: id,
      name: 'Manager Two',
      email: 'manager2@example.com',
      image: 'https://example.com/avatar.png',
      assignedStoreId: storeId,
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
    },
    { role: 'STORE_MANAGER', status: 'ACTIVE', assignedStoreId: null },
  );

  assert.equal(response.role, 'STORE_MANAGER');
  assert.equal(response.status, 'ACTIVE');
  assert.equal(response.assignedStoreId, storeId);
  assert.equal(response.image, 'https://example.com/avatar.png');
  assert.equal(response.createdAt, '2026-02-01T00:00:00.000Z');
  assert.equal(response.updatedAt, '2026-02-02T00:00:00.000Z');
});
