import { ObjectId } from 'mongodb';
import { ApiError } from '../../utils/apiError.js';
import { parseObjectId } from '../../utils/objectId.js';
import { productsCollection, getEffectivePriceMinor } from '../products/products.model.js';
import { productsService } from '../products/products.service.js';
import { storesCollection } from '../stores/stores.model.js';
import { ensureCartIndexes, cartsCollection, toCartResponse, } from './carts.model.js';
import { parseCartItemIdParam } from './carts.validation.js';
const MAX_ADD_RETRIES = 3;
const isDuplicateKeyError = (error) => typeof error === 'object' && error !== null && error.code === 11000;
const insufficientStockError = (product) => new ApiError(409, 'INSUFFICIENT_STOCK', 'Requested quantity is no longer available.', {
    productId: product._id.toHexString(),
    availableQuantity: product.stockQuantity,
});
const assertSingleStore = async (cart, product) => {
    if (!cart || cart.items.length === 0)
        return;
    const existingProducts = await productsCollection
        .find({ _id: { $in: cart.items.map((line) => line.productId) } }, { projection: { storeId: 1 } })
        .toArray();
    for (const existing of existingProducts) {
        if (!existing.storeId.equals(product.storeId)) {
            throw new ApiError(409, 'CART_STORE_CONFLICT', 'A cart can only contain products from one store.', {
                cartStoreId: existing.storeId.toHexString(),
                productStoreId: product.storeId.toHexString(),
            });
        }
    }
};
/**
 * Recomputes every cart line from current product/store data. Stale or archived
 * products remain visible with their current stock so the customer can remove
 * or adjust them; checkout revalidates availability atomically.
 */
const buildCartView = async (cart, customerObjectId) => {
    const updatedAt = cart?.updatedAt ?? new Date();
    if (!cart || cart.items.length === 0) {
        return {
            customerId: customerObjectId,
            storeId: null,
            storeName: null,
            items: [],
            pricedLines: [],
            itemCount: 0,
            subtotalMinor: 0,
            discountMinor: 0,
            updatedAt,
        };
    }
    const products = await productsCollection
        .find({ _id: { $in: cart.items.map((line) => line.productId) } })
        .toArray();
    const productMap = new Map(products.map((product) => [product._id.toHexString(), product]));
    const storeIds = [...new Set(products.map((product) => product.storeId))];
    const stores = storeIds.length > 0
        ? await storesCollection.find({ _id: { $in: storeIds } }, { projection: { name: 1 } }).toArray()
        : [];
    const storeNameMap = new Map(stores.map((store) => [store._id.toHexString(), store.name]));
    const items = [];
    const pricedLines = [];
    let itemCount = 0;
    let subtotalMinor = 0;
    let discountMinor = 0;
    for (const line of cart.items) {
        const product = productMap.get(line.productId.toHexString());
        if (!product)
            continue;
        const unitPriceMinor = getEffectivePriceMinor(product);
        const lineSubtotalMinor = product.regularPriceMinor * line.quantity;
        const lineDiscountMinor = (product.regularPriceMinor - unitPriceMinor) * line.quantity;
        const lineTotalMinor = unitPriceMinor * line.quantity;
        itemCount += line.quantity;
        subtotalMinor += lineSubtotalMinor;
        discountMinor += lineDiscountMinor;
        items.push({
            itemId: line.itemId,
            productId: product._id.toHexString(),
            productName: product.name,
            imageUrl: product.image.url,
            unit: product.unit,
            quantity: line.quantity,
            regularPriceMinor: product.regularPriceMinor,
            discountedPriceMinor: product.discountedPriceMinor,
            unitPriceMinor,
            lineTotalMinor,
            stockQuantity: product.stockQuantity,
        });
        pricedLines.push({
            itemId: line.itemId,
            product,
            quantity: line.quantity,
            unitPriceMinor,
            lineSubtotalMinor,
            discountMinor: lineDiscountMinor,
            lineTotalMinor,
        });
    }
    const storeId = pricedLines[0]?.product.storeId ?? null;
    return {
        customerId: customerObjectId,
        storeId,
        storeName: storeId ? (storeNameMap.get(storeId.toHexString()) ?? null) : null,
        items,
        pricedLines,
        itemCount,
        subtotalMinor,
        discountMinor,
        updatedAt,
    };
};
const getCartView = async (customerId) => {
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(customerId, 'customerId');
    const cart = await cartsCollection.findOne({ customerId: customerObjectId });
    return buildCartView(cart, customerObjectId);
};
const getCart = async (customerId) => toCartResponse(await getCartView(customerId));
const addItem = async (customerId, input) => {
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(customerId, 'customerId');
    parseObjectId(input.productId, 'productId');
    for (let attempt = 0; attempt < MAX_ADD_RETRIES; attempt += 1) {
        const product = await productsService.getAvailableProductById(input.productId);
        if (!product) {
            throw new ApiError(409, 'PRODUCT_UNAVAILABLE', 'This product is currently unavailable.', {
                productId: input.productId,
            });
        }
        const cart = await cartsCollection.findOne({ customerId: customerObjectId });
        await assertSingleStore(cart, product);
        const existingLine = cart?.items.find((line) => line.productId.equals(product._id));
        const now = new Date();
        if (existingLine) {
            if (existingLine.quantity + input.quantity > product.stockQuantity) {
                throw insufficientStockError(product);
            }
            const updated = await cartsCollection.findOneAndUpdate({
                customerId: customerObjectId,
                'items.itemId': existingLine.itemId,
                'items.quantity': { $lte: product.stockQuantity - input.quantity },
            }, {
                $inc: { 'items.$.quantity': input.quantity },
                $set: { updatedAt: now },
            }, { returnDocument: 'after' });
            if (updated) {
                return toCartResponse(await buildCartView(updated, customerObjectId));
            }
            continue;
        }
        if (input.quantity > product.stockQuantity) {
            throw insufficientStockError(product);
        }
        // Ensure the cart document exists before the conditional $push so we never
        // need an upsert predicate containing $ne on an array path.
        try {
            await cartsCollection.updateOne({ customerId: customerObjectId }, { $setOnInsert: { customerId: customerObjectId, items: [], updatedAt: now } }, { upsert: true });
        }
        catch (error) {
            if (isDuplicateKeyError(error))
                continue;
            throw error;
        }
        const newLine = {
            itemId: new ObjectId().toHexString(),
            productId: product._id,
            quantity: input.quantity,
            addedAt: now,
        };
        const pushed = await cartsCollection.findOneAndUpdate({ customerId: customerObjectId, 'items.productId': { $ne: product._id } }, { $push: { items: newLine }, $set: { updatedAt: now } }, { returnDocument: 'after' });
        if (pushed) {
            return toCartResponse(await buildCartView(pushed, customerObjectId));
        }
    }
    throw new ApiError(409, 'CONFLICT', 'Cart could not be updated safely. Please retry.');
};
const updateItemQuantity = async (customerId, rawItemId, input) => {
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(customerId, 'customerId');
    const itemId = parseCartItemIdParam(rawItemId);
    const cart = await cartsCollection.findOne({ customerId: customerObjectId });
    const line = cart?.items.find((item) => item.itemId === itemId);
    if (!line) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested cart item was not found.', { itemId });
    }
    const product = await productsService.getAvailableProductById(line.productId.toHexString());
    if (!product) {
        throw new ApiError(409, 'PRODUCT_UNAVAILABLE', 'This product is currently unavailable.', {
            productId: line.productId.toHexString(),
        });
    }
    if (input.quantity > product.stockQuantity) {
        throw insufficientStockError(product);
    }
    const updated = await cartsCollection.findOneAndUpdate({ customerId: customerObjectId, 'items.itemId': itemId }, { $set: { 'items.$.quantity': input.quantity, updatedAt: new Date() } }, { returnDocument: 'after' });
    if (!updated) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested cart item was not found.', { itemId });
    }
    return toCartResponse(await buildCartView(updated, customerObjectId));
};
const removeItem = async (customerId, rawItemId) => {
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(customerId, 'customerId');
    const itemId = parseCartItemIdParam(rawItemId);
    const updated = await cartsCollection.findOneAndUpdate({ customerId: customerObjectId, 'items.itemId': itemId }, { $pull: { items: { itemId } }, $set: { updatedAt: new Date() } }, { returnDocument: 'after' });
    if (!updated) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested cart item was not found.', { itemId });
    }
    return toCartResponse(await buildCartView(updated, customerObjectId));
};
/** Idempotent; checkout calls this with its transaction session. */
const clearCart = async (customerId, session) => {
    await ensureCartIndexes();
    const customerObjectId = parseObjectId(customerId, 'customerId');
    await cartsCollection.updateOne({ customerId: customerObjectId }, { $set: { items: [], updatedAt: new Date() } }, session ? { session } : undefined);
};
export const cartsService = {
    getCartView,
    getCart,
    addItem,
    updateItemQuantity,
    removeItem,
    clearCart,
};
export default cartsService;
