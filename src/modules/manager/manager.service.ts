import type { AuthUser } from '../../middlewares/auth.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import { ensureOrderIndexes, ordersCollection } from '../orders/orders.model.ts';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  ensureProductIndexes,
  productsCollection,
} from '../products/products.model.ts';
import { storesService } from '../stores/stores.service.ts';

export interface ManagerOverview {
  storeId: string;
  totalProducts: number;
  availableProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  totalOrders: number;
  pendingOrders: number;
  completedOrders: number;
  totalSalesMinor: number;
}

interface ProductStockCounts {
  totalProducts: number;
  availableProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
}

interface ManagerOrderCounts {
  totalOrders: number;
  pendingOrders: number;
  completedOrders: number;
  totalSalesMinor: number;
}

export const normalizeProductStockCounts = (
  row?: ProductStockCounts,
): ProductStockCounts => ({
  totalProducts: Number(row?.totalProducts) || 0,
  availableProducts: Number(row?.availableProducts) || 0,
  lowStockProducts: Number(row?.lowStockProducts) || 0,
  outOfStockProducts: Number(row?.outOfStockProducts) || 0,
});

export const normalizeManagerOrderCounts = (
  row?: ManagerOrderCounts,
): ManagerOrderCounts => ({
  totalOrders: Number(row?.totalOrders) || 0,
  pendingOrders: Number(row?.pendingOrders) || 0,
  completedOrders: Number(row?.completedOrders) || 0,
  totalSalesMinor: Number(row?.totalSalesMinor) || 0,
});

const getOverview = async (authUser: AuthUser): Promise<ManagerOverview> => {
  // Reuse the dual-ownership + active-store guard used by manager product/order endpoints.
  const store = await storesService.getStoreForManager(authUser.id, authUser.assignedStoreId);
  const storeId = parseObjectId(store.id, 'storeId');

  await Promise.all([ensureProductIndexes(), ensureOrderIndexes()]);

  // Product classification locked in docs/decisions.md §...:
  // outOfStock: stockQuantity = 0; lowStock: 1 <= stockQuantity <= lowStockThreshold (default 5);
  // available: stockQuantity > lowStockThreshold. Total includes all active products for the store.
  const [productRow] = await productsCollection.aggregate<ProductStockCounts>([
    { $match: { storeId, isActive: true } },
    {
      $group: {
        _id: null,
        totalProducts: { $sum: 1 },
        outOfStockProducts: { $sum: { $cond: [{ $eq: ['$stockQuantity', 0] }, 1, 0] } },
        lowStockProducts: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $gt: ['$stockQuantity', 0] },
                  {
                    $lte: [
                      '$stockQuantity',
                      { $ifNull: ['$lowStockThreshold', DEFAULT_LOW_STOCK_THRESHOLD] },
                    ],
                  },
                ],
              },
              1,
              0,
            ],
          },
        },
        availableProducts: {
          $sum: {
            $cond: [
              {
                $gt: [
                  '$stockQuantity',
                  { $ifNull: ['$lowStockThreshold', DEFAULT_LOW_STOCK_THRESHOLD] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]).toArray();

  // Locked metric definitions: docs/decisions.md §12, docs/database.md §6.
  // Pending: PENDING; completed/delivered: DELIVERED;
  // totalSalesMinor: sum of totalMinor for assigned-store DELIVERED orders.
  const [orderRow] = await ordersCollection.aggregate<ManagerOrderCounts>([
    { $match: { storeId } },
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        pendingOrders: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
        completedOrders: { $sum: { $cond: [{ $eq: ['$status', 'DELIVERED'] }, 1, 0] } },
        totalSalesMinor: {
          $sum: { $cond: [{ $eq: ['$status', 'DELIVERED'] }, '$totalMinor', 0] },
        },
      },
    },
  ]).toArray();

  return {
    storeId: store.id,
    ...normalizeProductStockCounts(productRow),
    ...normalizeManagerOrderCounts(orderRow),
  };
};

export const managerService = {
  getOverview,
};

export default managerService;
