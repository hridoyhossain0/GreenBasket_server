import db from '../../config/db.ts';
import { BETTER_AUTH_USER_COLLECTION } from '../../config/env.ts';
import { ensureOrderIndexes, ordersCollection } from '../orders/orders.model.ts';
import { paymentsCollection } from '../payments/payments.model.ts';
import { ensureProductIndexes, productsCollection } from '../products/products.model.ts';
import { storesCollection } from '../stores/stores.model.ts';

export interface AdminOverview {
  totalCustomers: number;
  totalStoreManagers: number;
  totalStores: number;
  totalProducts: number;
  totalOrders: number;
  pendingOrders: number;
  deliveredOrders: number;
  revenueMinor: number;
}

interface AdminUserDocument {
  role?: unknown;
}

interface AdminOrderCounts {
  totalOrders: number;
  pendingOrders: number;
  deliveredOrders: number;
}

export const normalizeAdminOrderCounts = (row?: AdminOrderCounts): AdminOrderCounts => ({
  totalOrders: Number(row?.totalOrders) || 0,
  pendingOrders: Number(row?.pendingOrders) || 0,
  deliveredOrders: Number(row?.deliveredOrders) || 0,
});

export const normalizeRevenueMinor = (value?: number): number => Number(value) || 0;

const getUsersCollection = () => db.collection<AdminUserDocument>(BETTER_AUTH_USER_COLLECTION());

const getOverview = async (): Promise<AdminOverview> => {
  await Promise.all([ensureProductIndexes(), ensureOrderIndexes()]);
  const usersCollection = getUsersCollection();

  const [totalCustomers, totalStoreManagers, totalStores, totalProducts] = await Promise.all([
    usersCollection.countDocuments({ role: 'CUSTOMER' }),
    usersCollection.countDocuments({ role: 'STORE_MANAGER' }),
    storesCollection.countDocuments({}),
    productsCollection.countDocuments({}),
  ]);

  // Locked metric definitions: docs/decisions.md §12, docs/database.md §6.
  // Pending: PENDING; delivered: DELIVERED.
  const [orderRow] = await ordersCollection.aggregate<AdminOrderCounts>([
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        pendingOrders: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
        deliveredOrders: { $sum: { $cond: [{ $eq: ['$status', 'DELIVERED'] }, 1, 0] } },
      },
    },
  ]).toArray();

  // Verified PAID payments only; one payment document per attempt, callback events are embedded.
  const [revenueRow] = await paymentsCollection.aggregate<{ revenueMinor: number }>([
    { $match: { status: 'PAID' } },
    { $group: { _id: null, revenueMinor: { $sum: '$amountMinor' } } },
  ]).toArray();

  return {
    totalCustomers,
    totalStoreManagers,
    totalStores,
    totalProducts,
    ...normalizeAdminOrderCounts(orderRow),
    revenueMinor: normalizeRevenueMinor(revenueRow?.revenueMinor),
  };
};

export const adminService = {
  getOverview,
};

export default adminService;
