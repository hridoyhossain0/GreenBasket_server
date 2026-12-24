import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapCustomerStatusGroups,
} from '../../src/modules/customer/customer.service.ts';
import {
  normalizeManagerOrderCounts,
  normalizeProductStockCounts,
} from '../../src/modules/manager/manager.service.ts';
import {
  normalizeAdminOrderCounts,
  normalizeRevenueMinor,
} from '../../src/modules/admin/admin.service.ts';

test('customer status groups follow locked dashboard definitions', () => {
  const result = mapCustomerStatusGroups([
    { _id: 'PENDING', count: 2 },
    { _id: 'CONFIRMED', count: 3 },
    { _id: 'PROCESSING', count: 1 },
    { _id: 'DELIVERED', count: 4 },
    { _id: 'CANCELLED', count: 2 },
    { _id: 'REJECTED', count: 1 },
  ]);

  assert.deepEqual(result, {
    totalOrders: 13,
    pendingOrders: 2,
    completedOrders: 4,
    cancelledOrders: 3,
  });
});

test('customer status groups return zeros for empty dataset', () => {
  assert.deepEqual(mapCustomerStatusGroups([]), {
    totalOrders: 0,
    pendingOrders: 0,
    completedOrders: 0,
    cancelledOrders: 0,
  });
});

test('manager stock count normalization handles missing aggregation row', () => {
  assert.deepEqual(normalizeProductStockCounts(undefined), {
    totalProducts: 0,
    availableProducts: 0,
    lowStockProducts: 0,
    outOfStockProducts: 0,
  });
});

test('manager order count normalization preserves integer minor units', () => {
  assert.deepEqual(
    normalizeManagerOrderCounts({
      totalOrders: 6,
      pendingOrders: 2,
      completedOrders: 3,
      totalSalesMinor: 125_000,
    }),
    {
      totalOrders: 6,
      pendingOrders: 2,
      completedOrders: 3,
      totalSalesMinor: 125_000,
    },
  );
  assert.deepEqual(normalizeManagerOrderCounts(undefined), {
    totalOrders: 0,
    pendingOrders: 0,
    completedOrders: 0,
    totalSalesMinor: 0,
  });
});

test('admin order counts and revenue normalization handle empty datasets', () => {
  assert.deepEqual(normalizeAdminOrderCounts(undefined), {
    totalOrders: 0,
    pendingOrders: 0,
    deliveredOrders: 0,
  });
  assert.equal(normalizeRevenueMinor(undefined), 0);
  assert.equal(normalizeRevenueMinor(450_500), 450_500);
});
