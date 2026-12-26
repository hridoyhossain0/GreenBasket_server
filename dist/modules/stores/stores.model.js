import db from '../../config/db.js';
export const STORE_STATUSES = ['ACTIVE', 'INACTIVE'];
export const storesCollection = db.collection('stores');
let storeIndexesEnsured = false;
export const ensureStoreIndexes = async () => {
    if (storeIndexesEnsured)
        return;
    await storesCollection.createIndex({ slug: 1 }, { unique: true, name: 'uniq_store_slug' });
    await storesCollection.createIndex({ managerId: 1, status: 1 }, { name: 'store_manager_status_idx' });
    storeIndexesEnsured = true;
};
export const toStoreResponse = (store) => ({
    id: store._id.toHexString(),
    name: store.name,
    slug: store.slug,
    ...(store.description ? { description: store.description } : {}),
    address: store.address,
    contactNumber: store.contactNumber,
    managerId: store.managerId ? store.managerId.toHexString() : null,
    status: store.status,
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
});
export const toPublicStoreResponse = (store) => ({
    id: store._id.toHexString(),
    name: store.name,
    slug: store.slug,
    ...(store.description ? { description: store.description } : {}),
    address: store.address,
    contactNumber: store.contactNumber,
    status: store.status,
});
