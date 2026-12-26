import type { ObjectId } from 'mongodb';
import db from '../../config/db.ts';
import { BETTER_AUTH_USER_COLLECTION } from '../../config/env.ts';
import { ensureOrderIndexes, ordersCollection } from '../orders/orders.model.ts';
import { paymentsCollection, type Payment, type PaymentStatus } from '../payments/payments.model.ts';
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

export interface TransactionSummary {
  paymentId: string;
  transactionId: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName?: string;
  customerEmail?: string;
  amountMinor: number;
  currency: string;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  createdAt: Date;
  verifiedAt: Date | null;
}

interface ListTransactionsQuery {
  status: PaymentStatus | undefined;
  from: Date | undefined;
  to: Date | undefined;
  page: number;
  limit: number;
}

interface ListTransactionsMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
}

const listTransactions = async (
  parsed: ListTransactionsQuery,
): Promise<{
  transactions: TransactionSummary[];
  meta: ListTransactionsMeta;
}> => {
  const filter: Record<string, unknown> = {};

  if (parsed.status) {
    filter.status = parsed.status;
  }

  if (parsed.from || parsed.to) {
    filter.createdAt = {};
    if (parsed.from) {
      ;(filter.createdAt as Record<string, unknown>).$gte = parsed.from;
    }
    if (parsed.to) {
      ;(filter.createdAt as Record<string, unknown>).$lte = parsed.to;
    }
  }

  const totalItems = await paymentsCollection.countDocuments(filter);
  const effectiveLimit = Math.min(parsed.limit, 50);
  const skip = (parsed.page - 1) * effectiveLimit;

  const transactions = await paymentsCollection
    .find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(effectiveLimit)
    .toArray();

  const totalPages = Math.ceil(totalItems / effectiveLimit);

  const orderIds = transactions.map((payment) => payment.orderId);
  const customerIds = [
    ...new Map(
      transactions.map((payment) => [payment.customerId.toHexString(), payment.customerId]),
    ).values(),
  ];

  const [orders, customers] = await Promise.all([
    orderIds.length > 0
      ? ordersCollection
          .find(
            { _id: { $in: orderIds } },
            { projection: { orderNumber: 1, customerId: 1, paymentMethod: 1 } },
          )
          .toArray()
      : Promise.resolve([]),
    customerIds.length > 0
      ? db
          .collection<{ _id: ObjectId; name?: unknown; email?: unknown }>(
            BETTER_AUTH_USER_COLLECTION(),
          )
          .find({ _id: { $in: customerIds } }, { projection: { name: 1, email: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  const orderMap = new Map(orders.map((order) => [order._id.toHexString(), order]));
  const customerMap = new Map(
    customers.map((customer) => [customer._id.toHexString(), customer]),
  );

  const transactionSummaries: TransactionSummary[] = transactions.map((payment) => {
    const order = orderMap.get(payment.orderId.toHexString());
    const customerId = order?.customerId ?? payment.customerId;
    const customer = customerMap.get(customerId.toHexString());

    return {
      paymentId: payment._id.toHexString(),
      transactionId: payment.transactionId,
      orderId: payment.orderId.toHexString(),
      orderNumber: order?.orderNumber ?? '',
      customerId: customerId.toHexString(),
      ...(typeof customer?.name === 'string' && customer.name
        ? { customerName: customer.name }
        : {}),
      ...(typeof customer?.email === 'string' && customer.email
        ? { customerEmail: customer.email }
        : {}),
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      paymentStatus: payment.status,
      ...(order?.paymentMethod ? { paymentMethod: order.paymentMethod } : {}),
      createdAt: payment.createdAt,
      verifiedAt: payment.verifiedAt ?? null,
    };
  });

  const meta: ListTransactionsMeta = {
    page: parsed.page,
    limit: effectiveLimit,
    totalItems,
    totalPages,
  };

  return {
    transactions: transactionSummaries,
    meta,
  };
};

export const adminService = {
  getOverview,
  listTransactions,
};

export default adminService;
