import db from '../../config/db.js';
import { BETTER_AUTH_USER_COLLECTION } from '../../config/env.js';
import { ensureOrderIndexes, ordersCollection } from '../orders/orders.model.js';
import { paymentsCollection } from '../payments/payments.model.js';
import { ensureProductIndexes, productsCollection } from '../products/products.model.js';
import { storesCollection } from '../stores/stores.model.js';
export const normalizeAdminOrderCounts = (row) => ({
    totalOrders: Number(row?.totalOrders) || 0,
    pendingOrders: Number(row?.pendingOrders) || 0,
    deliveredOrders: Number(row?.deliveredOrders) || 0,
});
export const normalizeRevenueMinor = (value) => Number(value) || 0;
const getUsersCollection = () => db.collection(BETTER_AUTH_USER_COLLECTION());
const getOverview = async () => {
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
    const [orderRow] = await ordersCollection.aggregate([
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
    const [revenueRow] = await paymentsCollection.aggregate([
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
const listTransactions = async (parsed) => {
    const filter = {};
    if (parsed.status) {
        filter.status = parsed.status;
    }
    if (parsed.from || parsed.to) {
        filter.createdAt = {};
        if (parsed.from) {
            ;
            filter.createdAt.$gte = parsed.from;
        }
        if (parsed.to) {
            ;
            filter.createdAt.$lte = parsed.to;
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
        ...new Map(transactions.map((payment) => [payment.customerId.toHexString(), payment.customerId])).values(),
    ];
    const [orders, customers] = await Promise.all([
        orderIds.length > 0
            ? ordersCollection
                .find({ _id: { $in: orderIds } }, { projection: { orderNumber: 1, customerId: 1, paymentMethod: 1 } })
                .toArray()
            : Promise.resolve([]),
        customerIds.length > 0
            ? db
                .collection(BETTER_AUTH_USER_COLLECTION())
                .find({ _id: { $in: customerIds } }, { projection: { name: 1, email: 1 } })
                .toArray()
            : Promise.resolve([]),
    ]);
    const orderMap = new Map(orders.map((order) => [order._id.toHexString(), order]));
    const customerMap = new Map(customers.map((customer) => [customer._id.toHexString(), customer]));
    const transactionSummaries = transactions.map((payment) => {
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
    const meta = {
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
