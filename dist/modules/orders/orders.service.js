import { ObjectId } from 'mongodb';
import { mongoClient } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { parseObjectId } from '../../utils/objectId.js';
import { cartsService } from '../carts/carts.service.js';
import { cartsCollection, ensureCartIndexes } from '../carts/carts.model.js';
import { productsCollection } from '../products/products.model.js';
import { storesCollection } from '../stores/stores.model.js';
import { ADMIN_ONLY_TRANSITIONS, ALLOWED_ORDER_TRANSITIONS, MAX_ORDER_NUMBER_RETRIES, NON_FULFILLED_TERMINAL_STATUSES, calculateDeliveryFeeMinor, auditLogsCollection, ensureOrderIndexes, generateOrderNumber, getPaymentPendingTimeoutMinutes, ordersCollection, toOrderResponse, } from './orders.model.js';
import { paymentsCollection } from '../payments/payments.model.js';
import { checkoutIdempotencyKeysCollection, hashIdempotencyPayload, IDEMPOTENCY_RETENTION_HOURS, } from '../checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.js';
const getUsersCollection = () => {
    const collectionName = process.env.BETTER_AUTH_USER_COLLECTION || 'user';
    return mongoClient
        .db(process.env.MONGODB_DB_NAME || 'GreenBasket')
        .collection(collectionName);
};
const isDuplicateKeyError = (error) => typeof error === 'object' && error !== null && error.code === 11000;
const isOrderNumberDuplicateError = (error) => {
    if (!isDuplicateKeyError(error))
        return false;
    const mongoError = error;
    return Object.keys(mongoError.keyPattern ?? {}).includes('orderNumber');
};
const loadEnrichmentMaps = async (orders, session) => {
    const customerIds = [...new Set(orders.map((order) => order.customerId.toHexString()))];
    const storeIds = [...new Set(orders.map((order) => order.storeId.toHexString()))];
    const options = session ? { session } : undefined;
    const [users, stores] = await Promise.all([
        customerIds.length > 0
            ? getUsersCollection()
                .find({ _id: { $in: customerIds.map((id) => new ObjectId(id)) } }, { ...options, projection: { name: 1 } })
                .toArray()
            : Promise.resolve([]),
        storeIds.length > 0
            ? storesCollection
                .find({ _id: { $in: storeIds.map((id) => new ObjectId(id)) } }, { ...options, projection: { name: 1 } })
                .toArray()
            : Promise.resolve([]),
    ]);
    return {
        customerNames: new Map(users.map((user) => [user._id.toHexString(), user.name ?? ''])),
        storeNames: new Map(stores.map((store) => [store._id.toHexString(), store.name])),
    };
};
const enrichOrders = async (orders, session) => {
    if (orders.length === 0)
        return [];
    const maps = await loadEnrichmentMaps(orders, session);
    return orders.map((order) => toOrderResponse(order, {
        customerName: maps.customerNames.get(order.customerId.toHexString()),
        storeName: maps.storeNames.get(order.storeId.toHexString()),
    }));
};
const appendAuditLog = async (entry, session) => {
    await auditLogsCollection.insertOne({
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        action: entry.action,
        targetType: 'order',
        targetId: entry.targetId,
        ...(entry.safeMetadata ? { safeMetadata: entry.safeMetadata } : {}),
        createdAt: new Date(),
    }, session ? { session } : undefined);
};
/** Dual-ownership + active-store guard matching stores.service.ts and products.service.ts. */
const assertManagerStoreAccess = async (authUser) => {
    await ensureOrderIndexes();
    if (!authUser.assignedStoreId) {
        throw new ApiError(403, 'NO_STORE_ASSIGNED', 'No store is assigned to this store manager.');
    }
    const storeObjectId = parseObjectId(authUser.assignedStoreId, 'assignedStoreId');
    const managerObjectId = parseObjectId(authUser.id, 'userId');
    const store = await storesCollection.findOne({ _id: storeObjectId });
    if (!store) {
        throw new ApiError(403, 'NO_STORE_ASSIGNED', 'The assigned store could not be found. Contact an administrator.');
    }
    const canonicalManagerId = store.managerId?.toHexString() ?? null;
    if (canonicalManagerId !== managerObjectId.toHexString()) {
        throw new ApiError(403, 'NO_STORE_ASSIGNED', 'Store assignment is invalid. Contact an administrator.');
    }
    if (store.status !== 'ACTIVE') {
        throw new ApiError(403, 'STORE_STATUS_INVALID', 'The assigned store is not active.', {
            storeId: store._id.toHexString(),
            status: store.status,
        });
    }
    return storeObjectId;
};
/** Restocks each order line exactly once, guarded by an order-level marker. */
const releaseOrderStockOnce = async (order, session) => {
    if (order.stockReleasedAt)
        return;
    for (const item of order.items) {
        await productsCollection.updateOne({ _id: item.productId }, { $inc: { stockQuantity: item.quantity }, $set: { updatedAt: new Date() } }, { session });
    }
    const marked = await ordersCollection.updateOne({ _id: order._id, stockReleasedAt: null }, { $set: { stockReleasedAt: new Date() } }, { session });
    if (marked.matchedCount === 0) {
        throw new ApiError(409, 'ORDER_STATUS_CONFLICT', 'Stock release was already recorded for this order.');
    }
};
const buildCheckoutQuote = (view) => {
    const deliveryFeeMinor = calculateDeliveryFeeMinor(view.subtotalMinor, view.discountMinor);
    return {
        currency: 'BDT',
        storeId: view.storeId ? view.storeId.toHexString() : null,
        items: view.items,
        subtotalMinor: view.subtotalMinor,
        discountMinor: view.discountMinor,
        deliveryFeeMinor,
        totalMinor: view.subtotalMinor - view.discountMinor + deliveryFeeMinor,
    };
};
const getCheckoutQuote = async (customerId, _input) => {
    await ensureOrderIndexes();
    const view = await cartsService.getCartView(customerId);
    if (view.items.length === 0) {
        throw new ApiError(409, 'CART_EMPTY', 'Your cart is empty.');
    }
    return buildCheckoutQuote(view);
};
const createOrderFromCart = async (authUser, input, idempotencyKey) => {
    await ensureOrderIndexes();
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(authUser.id, 'customerId');
    const payloadHash = hashIdempotencyPayload(input);
    const existing = await checkoutIdempotencyKeysCollection.findOne({
        customerId: customerObjectId,
        scope: 'CHECKOUT_ORDER',
        key: idempotencyKey,
    });
    if (existing) {
        if (existing.payloadHash !== payloadHash) {
            throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different payload.', {
                field: 'Idempotency-Key',
            });
        }
        return existing.result;
    }
    const session = mongoClient.startSession();
    try {
        const result = await session.withTransaction(async () => {
            const existingInTxn = await checkoutIdempotencyKeysCollection.findOne({ customerId: customerObjectId, scope: 'CHECKOUT_ORDER', key: idempotencyKey }, { session });
            if (existingInTxn) {
                if (existingInTxn.payloadHash !== payloadHash) {
                    throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different payload.', {
                        field: 'Idempotency-Key',
                    });
                }
                return existingInTxn.result;
            }
            const cart = await cartsCollection.findOne({ customerId: customerObjectId }, { session });
            if (!cart || cart.items.length === 0) {
                throw new ApiError(409, 'CART_EMPTY', 'Your cart is empty.');
            }
            const products = await productsCollection
                .find({ _id: { $in: cart.items.map((line) => line.productId) } }, { session })
                .toArray();
            const productMap = new Map(products.map((product) => [product._id.toHexString(), product]));
            const lineProducts = [];
            for (const line of cart.items) {
                const product = productMap.get(line.productId.toHexString());
                if (!product || !product.isActive) {
                    throw new ApiError(409, 'PRODUCT_UNAVAILABLE', 'This product is currently unavailable.', {
                        productId: line.productId.toHexString(),
                    });
                }
                lineProducts.push({ product, quantity: line.quantity });
            }
            const storeId = lineProducts[0].product.storeId;
            for (const { product } of lineProducts) {
                if (!product.storeId.equals(storeId)) {
                    throw new ApiError(409, 'CART_STORE_CONFLICT', 'A cart can only contain products from one store.', {
                        cartStoreId: storeId.toHexString(),
                        productStoreId: product.storeId.toHexString(),
                    });
                }
            }
            const store = await storesCollection.findOne({ _id: storeId, status: 'ACTIVE' }, { session });
            if (!store) {
                throw new ApiError(409, 'PRODUCT_UNAVAILABLE', 'The store for this cart is currently unavailable.', {
                    storeId: storeId.toHexString(),
                });
            }
            const now = new Date();
            const items = [];
            let subtotalMinor = 0;
            let discountMinor = 0;
            for (const { product, quantity } of lineProducts) {
                if (quantity > product.stockQuantity) {
                    throw new ApiError(409, 'INSUFFICIENT_STOCK', 'Requested quantity is no longer available.', {
                        productId: product._id.toHexString(),
                        availableQuantity: product.stockQuantity,
                    });
                }
                const decremented = await productsCollection.findOneAndUpdate({ _id: product._id, isActive: true, stockQuantity: { $gte: quantity } }, { $inc: { stockQuantity: -quantity }, $set: { updatedAt: now } }, { session, returnDocument: 'after' });
                if (!decremented) {
                    throw new ApiError(409, 'STOCK_CONFLICT', 'Stock changed during checkout. Please review your cart.', {
                        productId: product._id.toHexString(),
                    });
                }
                const unitPriceMinor = product.discountedPriceMinor ?? product.regularPriceMinor;
                const lineSubtotalMinor = product.regularPriceMinor * quantity;
                const lineDiscountMinor = (product.regularPriceMinor - unitPriceMinor) * quantity;
                const lineTotalMinor = lineSubtotalMinor - lineDiscountMinor;
                subtotalMinor += lineSubtotalMinor;
                discountMinor += lineDiscountMinor;
                items.push({
                    productId: product._id,
                    productName: product.name,
                    imageUrl: product.image.url,
                    unit: product.unit,
                    quantity,
                    unitPriceMinor,
                    lineSubtotalMinor,
                    discountMinor: lineDiscountMinor,
                    lineTotalMinor,
                });
            }
            const deliveryFeeMinor = calculateDeliveryFeeMinor(subtotalMinor, discountMinor);
            const totalMinor = subtotalMinor - discountMinor + deliveryFeeMinor;
            let createdOrder = null;
            for (let attempt = 0; attempt < MAX_ORDER_NUMBER_RETRIES; attempt += 1) {
                const candidate = {
                    _id: new ObjectId(),
                    orderNumber: generateOrderNumber(now),
                    checkoutGroupId: null,
                    customerId: customerObjectId,
                    storeId,
                    items,
                    delivery: input.delivery,
                    subtotalMinor,
                    discountMinor,
                    deliveryFeeMinor,
                    totalMinor,
                    paymentMethod: input.paymentMethod,
                    paymentStatus: input.paymentMethod === 'COD' ? 'UNPAID' : 'PENDING',
                    status: 'PENDING',
                    statusHistory: [
                        { status: 'PENDING', changedBy: authUser.id, changedAt: now, note: null },
                    ],
                    createdAt: now,
                    updatedAt: now,
                    cancelledAt: null,
                    stockReleasedAt: null,
                };
                const orderNumberTaken = await ordersCollection.findOne({ orderNumber: candidate.orderNumber }, { session, projection: { _id: 1 } });
                if (orderNumberTaken)
                    continue;
                try {
                    await ordersCollection.insertOne(candidate, { session });
                    createdOrder = candidate;
                    break;
                }
                catch (error) {
                    if (isOrderNumberDuplicateError(error))
                        continue;
                    throw error;
                }
            }
            if (!createdOrder) {
                throw new ApiError(409, 'CHECKOUT_FAILED', 'An order number could not be generated. Please retry.');
            }
            await cartsService.clearCart(authUser.id, session);
            const [orderResponse] = await enrichOrders([createdOrder], session);
            const checkoutResult = { order: orderResponse, payment: null };
            await checkoutIdempotencyKeysCollection.insertOne({
                customerId: customerObjectId,
                key: idempotencyKey,
                scope: 'CHECKOUT_ORDER',
                payloadHash,
                result: checkoutResult,
                createdAt: now,
                expiresAt: new Date(now.getTime() + IDEMPOTENCY_RETENTION_HOURS * 60 * 60 * 1000),
            }, { session });
            await appendAuditLog({
                actorId: authUser.id,
                actorRole: 'CUSTOMER',
                action: 'ORDER_CREATED',
                targetId: createdOrder._id.toHexString(),
                safeMetadata: {
                    orderNumber: createdOrder.orderNumber,
                    storeId: storeId.toHexString(),
                    paymentMethod: input.paymentMethod,
                    totalMinor,
                },
            }, session);
            return checkoutResult;
        });
        return result;
    }
    catch (error) {
        if (isDuplicateKeyError(error)) {
            throw new ApiError(409, 'CHECKOUT_FAILED', 'Checkout is already being processed for this Idempotency-Key. Retry with the same key.');
        }
        throw error;
    }
    finally {
        await session.endSession();
    }
};
const listCustomerOrders = async (authUser, status, page, limit) => {
    await ensureOrderIndexes();
    const customerId = parseObjectId(authUser.id, 'customerId');
    const filter = { customerId, ...(status ? { status } : {}) };
    const [orders, totalItems] = await Promise.all([
        ordersCollection
            .find(filter)
            .sort({ createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .toArray(),
        ordersCollection.countDocuments(filter),
    ]);
    return {
        items: await enrichOrders(orders),
        meta: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) },
    };
};
const getOrderForActor = async (authUser, orderId) => {
    await ensureOrderIndexes();
    const _id = parseObjectId(orderId, 'orderId');
    const order = await ordersCollection.findOne({ _id });
    if (!order) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested order was not found.', { orderId });
    }
    if (authUser.role === 'CUSTOMER') {
        if (!order.customerId.equals(authUser.id)) {
            throw new ApiError(404, 'ORDER_ACCESS_DENIED', 'The requested order was not found.', { orderId });
        }
    }
    else if (authUser.role === 'STORE_MANAGER') {
        const storeId = await assertManagerStoreAccess(authUser);
        if (!order.storeId.equals(storeId)) {
            throw new ApiError(404, 'ORDER_ACCESS_DENIED', 'The requested order was not found.', { orderId });
        }
    }
    const [response] = await enrichOrders([order]);
    return response;
};
const listManagerOrders = async (authUser, status, page, limit) => {
    await ensureOrderIndexes();
    const storeId = await assertManagerStoreAccess(authUser);
    const filter = { storeId, ...(status ? { status } : {}) };
    const [orders, totalItems] = await Promise.all([
        ordersCollection
            .find(filter)
            .sort({ createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .toArray(),
        ordersCollection.countDocuments(filter),
    ]);
    return {
        items: await enrichOrders(orders),
        meta: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) },
    };
};
const computeNextPaymentStatus = (order, nextStatus, actorRole) => {
    if (nextStatus === 'DELIVERED' && order.paymentMethod === 'COD')
        return 'PAID';
    if (NON_FULFILLED_TERMINAL_STATUSES.includes(nextStatus)) {
        if (order.paymentMethod === 'COD' && order.paymentStatus !== 'REFUNDED')
            return 'CANCELLED';
        // Admin cancellation of a PAID online order follows a completed manual gateway refund.
        if (order.paymentMethod === 'SSLCOMMERZ' && order.paymentStatus === 'PAID' && actorRole === 'ADMIN') {
            return 'REFUNDED';
        }
    }
    return order.paymentStatus;
};
const assertTransitionAllowed = (order, nextStatus, actorRole) => {
    const allowed = ALLOWED_ORDER_TRANSITIONS[order.status];
    if (!allowed.includes(nextStatus)) {
        throw new ApiError(409, 'INVALID_ORDER_TRANSITION', 'The requested order status transition is not allowed.', {
            fromStatus: order.status,
            toStatus: nextStatus,
            allowedTransitions: allowed,
        });
    }
    const transitionKey = `${order.status}>${nextStatus}`;
    if (ADMIN_ONLY_TRANSITIONS.has(transitionKey) && actorRole !== 'ADMIN') {
        throw new ApiError(403, 'FORBIDDEN', 'Only an administrator can perform this order status transition.');
    }
    if (NON_FULFILLED_TERMINAL_STATUSES.includes(nextStatus) &&
        order.paymentMethod === 'SSLCOMMERZ' &&
        order.paymentStatus === 'PAID' &&
        actorRole !== 'ADMIN') {
        throw new ApiError(409, 'ORDER_NOT_CANCELLABLE', 'A paid online order cannot be cancelled by this action.');
    }
};
const transitionOrderStatus = async (authUser, orderId, input) => {
    await ensureOrderIndexes();
    const _id = parseObjectId(orderId, 'orderId');
    const actorRole = authUser.role;
    if (actorRole !== 'STORE_MANAGER' && actorRole !== 'ADMIN') {
        throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to update order status.');
    }
    const managerStoreId = actorRole === 'STORE_MANAGER' ? await assertManagerStoreAccess(authUser) : null;
    const session = mongoClient.startSession();
    try {
        const updatedOrder = await session.withTransaction(async () => {
            const order = await ordersCollection.findOne({ _id }, { session });
            if (!order) {
                throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested order was not found.', { orderId });
            }
            if (managerStoreId && !order.storeId.equals(managerStoreId)) {
                throw new ApiError(404, 'ORDER_ACCESS_DENIED', 'The requested order was not found.', { orderId });
            }
            assertTransitionAllowed(order, input.status, actorRole);
            const now = new Date();
            const isTerminalCancellation = NON_FULFILLED_TERMINAL_STATUSES.includes(input.status);
            const nextPaymentStatus = computeNextPaymentStatus(order, input.status, actorRole);
            const historyEntry = {
                status: input.status,
                changedBy: authUser.id,
                changedAt: now,
                ...(input.note !== undefined ? { note: input.note } : {}),
            };
            const updated = await ordersCollection.findOneAndUpdate({ _id, status: order.status }, {
                $set: {
                    status: input.status,
                    paymentStatus: nextPaymentStatus,
                    statusHistory: [...order.statusHistory, historyEntry],
                    updatedAt: now,
                    ...(isTerminalCancellation ? { cancelledAt: now } : {}),
                },
            }, { session, returnDocument: 'after' });
            if (!updated) {
                throw new ApiError(409, 'ORDER_STATUS_CONFLICT', 'Order status changed concurrently. Refresh and retry.');
            }
            let stockReleased = false;
            if (isTerminalCancellation) {
                await releaseOrderStockOnce(updated, session);
                stockReleased = true;
            }
            await appendAuditLog({
                actorId: authUser.id,
                actorRole,
                action: actorRole === 'ADMIN' ? 'ADMIN_ORDER_STATUS_OVERRIDE' : 'ORDER_STATUS_CHANGED',
                targetId: _id.toHexString(),
                safeMetadata: {
                    orderNumber: updated.orderNumber,
                    fromStatus: order.status,
                    toStatus: input.status,
                    fromPaymentStatus: order.paymentStatus,
                    toPaymentStatus: nextPaymentStatus,
                    stockReleased,
                },
            }, session);
            return updated;
        });
        const [response] = await enrichOrders([updatedOrder]);
        return response;
    }
    finally {
        await session.endSession();
    }
};
const cancelOrderByCustomer = async (authUser, orderId) => {
    await ensureOrderIndexes();
    const _id = parseObjectId(orderId, 'orderId');
    const customerId = parseObjectId(authUser.id, 'customerId');
    const session = mongoClient.startSession();
    try {
        const updatedOrder = await session.withTransaction(async () => {
            const order = await ordersCollection.findOne({ _id }, { session });
            if (!order) {
                throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested order was not found.', { orderId });
            }
            if (!order.customerId.equals(customerId)) {
                throw new ApiError(404, 'ORDER_ACCESS_DENIED', 'The requested order was not found.', { orderId });
            }
            const eligibleStatus = order.status === 'PENDING' || order.status === 'CONFIRMED';
            const eligiblePayment = order.paymentMethod === 'COD' ||
                order.paymentStatus === 'UNPAID' ||
                order.paymentStatus === 'PENDING';
            if (!eligibleStatus || !eligiblePayment) {
                throw new ApiError(409, 'ORDER_NOT_CANCELLABLE', 'This order can no longer be cancelled.');
            }
            const now = new Date();
            const nextPaymentStatus = order.paymentMethod === 'COD' || order.paymentStatus !== 'PAID' ? 'CANCELLED' : order.paymentStatus;
            const updated = await ordersCollection.findOneAndUpdate({ _id, status: order.status, customerId }, {
                $set: {
                    status: 'CANCELLED',
                    paymentStatus: nextPaymentStatus,
                    cancelledAt: now,
                    updatedAt: now,
                    statusHistory: [
                        ...order.statusHistory,
                        { status: 'CANCELLED', changedBy: authUser.id, changedAt: now, note: 'Cancelled by customer' },
                    ],
                },
            }, { session, returnDocument: 'after' });
            if (!updated) {
                throw new ApiError(409, 'ORDER_NOT_CANCELLABLE', 'This order can no longer be cancelled.');
            }
            await releaseOrderStockOnce(updated, session);
            await appendAuditLog({
                actorId: authUser.id,
                actorRole: 'CUSTOMER',
                action: 'ORDER_CANCELLED_BY_CUSTOMER',
                targetId: _id.toHexString(),
                safeMetadata: {
                    orderNumber: updated.orderNumber,
                    fromStatus: order.status,
                    toStatus: 'CANCELLED',
                    fromPaymentStatus: order.paymentStatus,
                    toPaymentStatus: nextPaymentStatus,
                    stockReleased: true,
                },
            }, session);
            return updated;
        });
        const [response] = await enrichOrders([updatedOrder]);
        return response;
    }
    finally {
        await session.endSession();
    }
};
/** Shared helper for the future payments/timeout job: cancel one expired unpaid online order. */
const cancelExpiredUnpaidOnlineOrder = async (orderId) => {
    await ensureOrderIndexes();
    const _id = parseObjectId(orderId, 'orderId');
    const session = mongoClient.startSession();
    try {
        const updatedOrder = await session.withTransaction(async () => {
            const order = await ordersCollection.findOne({ _id }, { session });
            if (!order)
                return null;
            const now = new Date();
            const timeoutMs = getPaymentPendingTimeoutMinutes() * 60 * 1000;
            const isExpiredUnpaidOnline = order.paymentMethod === 'SSLCOMMERZ' &&
                order.status === 'PENDING' &&
                (order.paymentStatus === 'PENDING' || order.paymentStatus === 'UNPAID') &&
                now.getTime() - order.createdAt.getTime() >= timeoutMs;
            if (!isExpiredUnpaidOnline)
                return null;
            const updated = await ordersCollection.findOneAndUpdate({ _id, status: 'PENDING', paymentStatus: order.paymentStatus }, {
                $set: {
                    status: 'CANCELLED',
                    paymentStatus: 'CANCELLED',
                    cancelledAt: now,
                    updatedAt: now,
                    statusHistory: [
                        ...order.statusHistory,
                        { status: 'CANCELLED', changedBy: 'SYSTEM', changedAt: now, note: 'Unpaid online order timed out' },
                    ],
                },
            }, { session, returnDocument: 'after' });
            if (!updated)
                return null;
            // Keep payment record in sync (one payment attempt per order).
            await paymentsCollection.updateMany({
                orderId: _id,
                status: { $in: ['INITIATED', 'PENDING'] },
            }, {
                $set: { status: 'CANCELLED', updatedAt: now },
                $push: {
                    callbackEvents: {
                        eventType: 'CANCEL',
                        receivedAt: now,
                        verificationResult: 'EXPIRED_TIMEOUT',
                    },
                },
            }, { session });
            await releaseOrderStockOnce(updated, session);
            await appendAuditLog({
                actorId: 'SYSTEM',
                actorRole: 'SYSTEM',
                action: 'ORDER_EXPIRED_UNPAID_ONLINE',
                targetId: _id.toHexString(),
                safeMetadata: {
                    orderNumber: updated.orderNumber,
                    fromStatus: order.status,
                    toStatus: 'CANCELLED',
                    stockReleased: true,
                },
            }, session);
            return updated;
        });
        if (!updatedOrder)
            return null;
        const [response] = await enrichOrders([updatedOrder]);
        return response;
    }
    finally {
        await session.endSession();
    }
};
export const ordersService = {
    getCheckoutQuote,
    createOrderFromCart,
    listCustomerOrders,
    getOrderForActor,
    listManagerOrders,
    transitionOrderStatus,
    cancelOrderByCustomer,
    cancelExpiredUnpaidOnlineOrder,
    releaseOrderStockOnce,
    enrichOrders,
};
export default ordersService;
