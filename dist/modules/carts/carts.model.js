import db from '../../config/db.js';
export const MAX_CART_LINE_QUANTITY = 100;
export const cartsCollection = db.collection('carts');
let cartIndexesEnsured = false;
export const ensureCartIndexes = async () => {
    if (cartIndexesEnsured)
        return;
    await cartsCollection.createIndex({ customerId: 1 }, { unique: true, name: 'uniq_cart_customer_id' });
    // Partial filter skips empty `items: []` arrays so MongoDB never indexes a
    // multikey `null` for them. A multikey unique index only enforces uniqueness
    // across documents, so duplicate productId within one cart is prevented by
    // the conditional $push predicate in carts.service.ts.
    await cartsCollection.createIndex({ customerId: 1, 'items.productId': 1 }, {
        unique: true,
        name: 'uniq_cart_customer_product_idx',
        partialFilterExpression: { 'items.0': { $exists: true } },
    });
    cartIndexesEnsured = true;
};
export const toCartResponse = (view) => ({
    storeId: view.storeId ? view.storeId.toHexString() : null,
    storeName: view.storeName,
    items: view.items,
    itemCount: view.itemCount,
    subtotalMinor: view.subtotalMinor,
    discountMinor: view.discountMinor,
    updatedAt: view.updatedAt.toISOString(),
});
