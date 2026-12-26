import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseListCustomerOrdersQuery,
  parseListManagerOrdersQuery,
} from '../../src/modules/orders/orders.validation.ts';

const expectValidationError = (fn: () => unknown) => {
  assert.throws(fn, (error: unknown) => {
    const value = error as { statusCode?: number; code?: string };
    assert.equal(value.statusCode, 400);
    assert.equal(value.code, 'VALIDATION_ERROR');
    return true;
  });
};

test('parseListCustomerOrdersQuery accepts defaults, status, page and limit', () => {
  assert.deepEqual(parseListCustomerOrdersQuery({}), { page: 1, limit: 12 });
  assert.deepEqual(parseListCustomerOrdersQuery({ status: 'PENDING' }), {
    status: 'PENDING',
    page: 1,
    limit: 12,
  });
  assert.deepEqual(
    parseListCustomerOrdersQuery({ status: 'DELIVERED', page: '2', limit: '8' }),
    { status: 'DELIVERED', page: 2, limit: 8 },
  );
  assert.deepEqual(parseListCustomerOrdersQuery({ status: 'REJECTED', limit: '50' }), {
    status: 'REJECTED',
    page: 1,
    limit: 50,
  });
});

test('parseListCustomerOrdersQuery rejects invalid status and pagination', () => {
  expectValidationError(() => parseListCustomerOrdersQuery({ status: 'SHIPPED' }));
  expectValidationError(() => parseListCustomerOrdersQuery({ status: ['PENDING', 'CONFIRMED'] }));
  expectValidationError(() => parseListCustomerOrdersQuery({ status: '' }));
  expectValidationError(() => parseListCustomerOrdersQuery({ page: '0' }));
  expectValidationError(() => parseListCustomerOrdersQuery({ limit: '51' }));
});

test('manager and customer list query parsers share the same status whitelist', () => {
  const query = { status: 'PROCESSING', page: '3', limit: '5' };
  assert.deepEqual(parseListManagerOrdersQuery(query), parseListCustomerOrdersQuery(query));
  expectValidationError(() => parseListManagerOrdersQuery({ status: 'PAID' }));
});
