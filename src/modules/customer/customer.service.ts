import type { AuthUser } from '../../middlewares/auth.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import {
  ensureOrderIndexes,
  ordersCollection,
  type Order,
  type OrderResponse,
  type OrderStatus,
} from '../orders/orders.model.ts';
import { ordersService } from '../orders/orders.service.ts';

export interface CustomerOverview {
  totalOrders: number;
  pendingOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  recentOrders: OrderResponse[];
}

interface StatusGroupRow {
  _id: OrderStatus;
  count: number;
}

/**
 * Locked metric definitions: docs/decisions.md §12, docs/database.md §6.
 * - Pending: PENDING
 * - Completed: DELIVERED
 * - Cancelled: CANCELLED or REJECTED
 */
export const mapCustomerStatusGroups = (
  rows: StatusGroupRow[],
): Pick<CustomerOverview, 'totalOrders' | 'pendingOrders' | 'completedOrders' | 'cancelledOrders'> => {
  let totalOrders = 0;
  let pendingOrders = 0;
  let completedOrders = 0;
  let cancelledOrders = 0;

  for (const row of rows) {
    const count = Number(row.count) || 0;
    totalOrders += count;
    if (row._id === 'PENDING') pendingOrders += count;
    if (row._id === 'DELIVERED') completedOrders += count;
    if (row._id === 'CANCELLED' || row._id === 'REJECTED') cancelledOrders += count;
  }

  return { totalOrders, pendingOrders, completedOrders, cancelledOrders };
};

const getOverview = async (authUser: AuthUser): Promise<CustomerOverview> => {
  await ensureOrderIndexes();
  const customerId = parseObjectId(authUser.id, 'customerId');

  const [statusRows, recentOrders] = await Promise.all([
    ordersCollection
      .aggregate<StatusGroupRow>([
        { $match: { customerId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .toArray(),
    ordersCollection
      .find({ customerId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(5)
      .toArray(),
  ]);

  return {
    ...mapCustomerStatusGroups(statusRows),
    recentOrders: await ordersService.enrichOrders(recentOrders as Order[]),
  };
};

export const customerService = {
  getOverview,
};

export default customerService;
