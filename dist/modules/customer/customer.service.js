import { parseObjectId } from '../../utils/objectId.js';
import { ensureOrderIndexes, ordersCollection, } from '../orders/orders.model.js';
import { ordersService } from '../orders/orders.service.js';
/**
 * Locked metric definitions: docs/decisions.md §12, docs/database.md §6.
 * - Pending: PENDING
 * - Completed: DELIVERED
 * - Cancelled: CANCELLED or REJECTED
 */
export const mapCustomerStatusGroups = (rows) => {
    let totalOrders = 0;
    let pendingOrders = 0;
    let completedOrders = 0;
    let cancelledOrders = 0;
    for (const row of rows) {
        const count = Number(row.count) || 0;
        totalOrders += count;
        if (row._id === 'PENDING')
            pendingOrders += count;
        if (row._id === 'DELIVERED')
            completedOrders += count;
        if (row._id === 'CANCELLED' || row._id === 'REJECTED')
            cancelledOrders += count;
    }
    return { totalOrders, pendingOrders, completedOrders, cancelledOrders };
};
const getOverview = async (authUser) => {
    await ensureOrderIndexes();
    const customerId = parseObjectId(authUser.id, 'customerId');
    const [statusRows, recentOrders] = await Promise.all([
        ordersCollection
            .aggregate([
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
        recentOrders: await ordersService.enrichOrders(recentOrders),
    };
};
export const customerService = {
    getOverview,
};
export default customerService;
