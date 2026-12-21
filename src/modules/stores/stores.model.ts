import type { Collection, ObjectId, WithId } from 'mongodb';
import db from '../../config/db.ts';

export const STORE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type StoreStatus = (typeof STORE_STATUSES)[number];

export interface StoreDocument {
  name: string;
  slug: string;
  description?: string;
  address: string;
  contactNumber: string;
  managerId: ObjectId | null;
  status: StoreStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type Store = WithId<StoreDocument>;

export interface StoreResponse {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  contactNumber: string;
  managerId: string | null;
  status: StoreStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PublicStoreResponse {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  contactNumber: string;
  status: StoreStatus;
}

export interface CreateStoreInput {
  name: string;
  slug?: string;
  description?: string;
  address: string;
  contactNumber: string;
  managerId?: string | null;
  status?: StoreStatus;
}

export interface UpdateStoreInput {
  name?: string;
  slug?: string;
  description?: string | null;
  address?: string;
  contactNumber?: string;
  status?: StoreStatus;
}

export interface AssignStoreManagerInput {
  managerId: string | null;
}

export const storesCollection: Collection<StoreDocument> = db.collection<StoreDocument>('stores');

let storeIndexesEnsured = false;

export const ensureStoreIndexes = async (): Promise<void> => {
  if (storeIndexesEnsured) return;

  await storesCollection.createIndex({ slug: 1 }, { unique: true, name: 'uniq_store_slug' });
  await storesCollection.createIndex(
    { managerId: 1, status: 1 },
    { name: 'store_manager_status_idx' },
  );

  storeIndexesEnsured = true;
};

export const toStoreResponse = (store: Store): StoreResponse => ({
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

export const toPublicStoreResponse = (store: Store): PublicStoreResponse => ({
  id: store._id.toHexString(),
  name: store.name,
  slug: store.slug,
  ...(store.description ? { description: store.description } : {}),
  address: store.address,
  contactNumber: store.contactNumber,
  status: store.status,
});
