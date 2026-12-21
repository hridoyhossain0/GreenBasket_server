import { ObjectId, type ClientSession } from 'mongodb';
import { mongoClient } from '../../config/db.ts';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import {
  ensureStoreIndexes,
  storesCollection,
  toPublicStoreResponse,
  toStoreResponse,
  type AssignStoreManagerInput,
  type CreateStoreInput,
  type PublicStoreResponse,
  type Store,
  type StoreDocument,
  type StoreResponse,
  type UpdateStoreInput,
} from './stores.model.ts';

type UserRole = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
type UserStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

interface AuthUserDocument {
  _id: ObjectId;
  role?: UserRole;
  status?: UserStatus;
  assignedStoreId?: ObjectId | string | null;
  name?: string;
  email?: string;
}

const getUsersCollection = () => {
  const collectionName = process.env.BETTER_AUTH_USER_COLLECTION || 'user';
  return mongoClient.db(process.env.MONGODB_DB_NAME || 'GreenBasket').collection<AuthUserDocument>(collectionName);
};

const isDuplicateKeyError = (error: unknown): boolean => {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;
};

const normalizeStoreName = (name: string): string => name.trim().replace(/\s+/g, ' ');

const ensureManagerUserExists = async (
  managerObjectId: ObjectId,
  session?: ClientSession,
): Promise<AuthUserDocument> => {
  const users = getUsersCollection();
  const manager = await users.findOne({ _id: managerObjectId }, session ? { session } : undefined);

  if (!manager) {
    throw new ApiError(404, 'MANAGER_NOT_FOUND', 'The requested store manager was not found.', {
      managerId: managerObjectId.toHexString(),
    });
  }

  if (manager.role !== 'STORE_MANAGER') {
    throw new ApiError(404, 'MANAGER_NOT_FOUND', 'The requested user is not a store manager.', {
      managerId: managerObjectId.toHexString(),
    });
  }

  return manager;
};

const getManagerAssignedStoreId = (manager: AuthUserDocument): string | null => {
  const value = manager.assignedStoreId;
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof ObjectId) return value.toHexString();
  if (typeof value === 'string' && ObjectId.isValid(value)) return new ObjectId(value).toHexString();
  return null;
};

const assertManagerCanBeAssigned = async (
  managerObjectId: ObjectId,
  targetStoreId: ObjectId,
  session: ClientSession,
): Promise<void> => {
  const manager = await ensureManagerUserExists(managerObjectId, session);
  const assignedStoreId = getManagerAssignedStoreId(manager);

  if (assignedStoreId && assignedStoreId !== targetStoreId.toHexString()) {
    throw new ApiError(409, 'MANAGER_ALREADY_ASSIGNED', 'This store manager is already assigned to another store.', {
      managerId: managerObjectId.toHexString(),
      assignedStoreId,
    });
  }

  const existingStore = await storesCollection.findOne(
    {
      managerId: managerObjectId,
      _id: { $ne: targetStoreId },
    },
    { session, projection: { _id: 1 } },
  );

  if (existingStore) {
    throw new ApiError(409, 'MANAGER_ALREADY_ASSIGNED', 'This store manager is already assigned to another store.', {
      managerId: managerObjectId.toHexString(),
      assignedStoreId: existingStore._id.toHexString(),
    });
  }
};

const assertStoreHasNoDifferentManager = (store: Store, nextManagerId: ObjectId) => {
  const currentManagerId = store.managerId?.toHexString() ?? null;
  const requestedManagerId = nextManagerId.toHexString();
  if (currentManagerId && currentManagerId !== requestedManagerId) {
    throw new ApiError(409, 'STORE_ALREADY_HAS_MANAGER', 'This store already has a different assigned manager.', {
      storeId: store._id.toHexString(),
      managerId: currentManagerId,
    });
  }
};

const syncManagerAssignment = async (
  managerObjectId: ObjectId | null,
  storeId: ObjectId | null,
  session: ClientSession,
  previousManagerId?: ObjectId | null,
): Promise<void> => {
  const users = getUsersCollection();

  if (previousManagerId && (!managerObjectId || !previousManagerId.equals(managerObjectId))) {
    await users.updateOne(
      { _id: previousManagerId, $or: [{ assignedStoreId: storeId }, { assignedStoreId: storeId?.toHexString() }] },
      { $set: { assignedStoreId: null } },
      { session },
    );
  }

  if (managerObjectId) {
    const result = await users.updateOne(
      { _id: managerObjectId, role: 'STORE_MANAGER' },
      { $set: { assignedStoreId: storeId } },
      { session },
    );

    if (result.matchedCount === 0) {
      throw new ApiError(404, 'MANAGER_NOT_FOUND', 'The requested store manager was not found.', {
        managerId: managerObjectId.toHexString(),
      });
    }
  }
};

const findStoreByIdOrThrow = async (storeId: string, session?: ClientSession): Promise<Store> => {
  const _id = parseObjectId(storeId, 'storeId');
  const store = await storesCollection.findOne({ _id }, session ? { session } : undefined);
  if (!store) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested store was not found.', { storeId });
  }
  return store as Store;
};

const createStore = async (input: CreateStoreInput & { slug: string }): Promise<StoreResponse> => {
  await ensureStoreIndexes();

  const now = new Date();
  const managerObjectId = input.managerId ? parseObjectId(input.managerId, 'managerId') : null;
  const storeId = new ObjectId();

  const storeDocument: Store = {
    _id: storeId,
    name: normalizeStoreName(input.name),
    slug: input.slug,
    ...(input.description ? { description: input.description.trim() } : {}),
    address: input.address.trim(),
    contactNumber: input.contactNumber.trim(),
    managerId: managerObjectId,
    status: input.status ?? 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  };

  const session = mongoClient.startSession();
  try {
    let createdStore: Store | null = null;

    await session.withTransaction(async () => {
      if (managerObjectId) {
        await assertManagerCanBeAssigned(managerObjectId, storeId, session);

        const managerAlreadyOwnsStore = await storesCollection.findOne(
          { managerId: managerObjectId },
          { session, projection: { _id: 1 } },
        );
        if (managerAlreadyOwnsStore) {
          throw new ApiError(409, 'MANAGER_ALREADY_ASSIGNED', 'This store manager is already assigned to another store.', {
            managerId: managerObjectId.toHexString(),
            assignedStoreId: managerAlreadyOwnsStore._id.toHexString(),
          });
        }
      }

      const result = await storesCollection.insertOne(storeDocument, { session });

      if (managerObjectId) {
        await syncManagerAssignment(managerObjectId, storeId, session);
      }

      createdStore = storeDocument;
    });

    if (!createdStore) {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Failed to create store.');
    }

    return toStoreResponse(createdStore);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const mongoError = error as { keyPattern?: Record<string, unknown>; keyValue?: Record<string, unknown> };
      const keys = Object.keys(mongoError.keyPattern || mongoError.keyValue || {});
      if (keys.includes('slug')) {
        throw new ApiError(409, 'STORE_ALREADY_EXISTS', 'A store with this slug already exists.', {
          field: 'slug',
          value: storeDocument.slug,
        });
      }
      if (keys.includes('managerId')) {
        throw new ApiError(409, 'MANAGER_ALREADY_ASSIGNED', 'This store manager is already assigned to another store.', {
          managerId: managerObjectId?.toHexString() ?? null,
        });
      }
      throw new ApiError(409, 'CONFLICT', 'Store could not be created because of a conflicting value.', {
        fields: keys,
      });
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

const listPublicStores = async (): Promise<PublicStoreResponse[]> => {
  await ensureStoreIndexes();
  const stores = await storesCollection
    .find({ status: 'ACTIVE' })
    .sort({ name: 1, createdAt: -1 })
    .toArray();
  return stores.map(toPublicStoreResponse);
};

const listAdminStores = async (): Promise<StoreResponse[]> => {
  await ensureStoreIndexes();
  const stores = await storesCollection.find({}).sort({ createdAt: -1, name: 1 }).toArray();
  return stores.map(toStoreResponse);
};

const getStoreById = async (storeId: string): Promise<StoreResponse> => {
  await ensureStoreIndexes();
  const store = await findStoreByIdOrThrow(storeId);
  return toStoreResponse(store);
};

const getStoreForManager = async (userId: string, assignedStoreId: string | null): Promise<StoreResponse> => {
  await ensureStoreIndexes();

  if (!assignedStoreId) {
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'No store is assigned to this store manager.');
  }

  const storeObjectId = parseObjectId(assignedStoreId, 'assignedStoreId');
  const managerObjectId = parseObjectId(userId, 'userId');

  const store = await storesCollection.findOne({ _id: storeObjectId });
  if (!store) {
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'The assigned store could not be found. Contact an administrator.');
  }

  const canonicalManagerId = store.managerId?.toHexString() ?? null;
  if (canonicalManagerId !== managerObjectId.toHexString()) {
    // Ownership mismatch: deny and do not leak store details.
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'Store assignment is invalid. Contact an administrator.');
  }

  if (store.status !== 'ACTIVE') {
    throw new ApiError(403, 'STORE_STATUS_INVALID', 'The assigned store is not active.', {
      storeId: store._id.toHexString(),
      status: store.status,
    });
  }

  return toStoreResponse(store);
};

const updateStore = async (storeId: string, input: UpdateStoreInput): Promise<StoreResponse> => {
  await ensureStoreIndexes();
  const _id = parseObjectId(storeId, 'storeId');

  const existing = await storesCollection.findOne({ _id });
  if (!existing) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested store was not found.', { storeId });
  }

  const update: Partial<StoreDocument> = {
    updatedAt: new Date(),
  };

  if (input.name !== undefined) update.name = normalizeStoreName(input.name);
  if (input.slug !== undefined) update.slug = input.slug;
  if (input.address !== undefined) update.address = input.address.trim();
  if (input.contactNumber !== undefined) update.contactNumber = input.contactNumber.trim();
  if (input.status !== undefined) update.status = input.status;

  const unset: Record<string, ''> = {};
  if (input.description === null) {
    unset.description = '';
  } else if (input.description !== undefined) {
    update.description = input.description.trim();
  }

  try {
    const result = await storesCollection.findOneAndUpdate(
      { _id },
      {
        $set: update,
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      },
      { returnDocument: 'after' },
    );

    if (!result) {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested store was not found.', { storeId });
    }

    return toStoreResponse(result);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const mongoError = error as { keyPattern?: Record<string, unknown>; keyValue?: Record<string, unknown> };
      const keys = Object.keys(mongoError.keyPattern || mongoError.keyValue || {});
      if (keys.includes('slug')) {
        throw new ApiError(409, 'STORE_ALREADY_EXISTS', 'A store with this slug already exists.', {
          field: 'slug',
          value: input.slug,
        });
      }
      throw new ApiError(409, 'CONFLICT', 'Store could not be updated because of a conflicting value.', {
        fields: keys,
      });
    }
    throw error;
  }
};

const assignStoreManager = async (
  storeId: string,
  input: AssignStoreManagerInput,
): Promise<StoreResponse> => {
  await ensureStoreIndexes();

  const storeObjectId = parseObjectId(storeId, 'storeId');
  const nextManagerId = input.managerId ? parseObjectId(input.managerId, 'managerId') : null;

  const session = mongoClient.startSession();
  try {
    let updatedStore: Store | null = null;

    await session.withTransaction(async () => {
      const store = await storesCollection.findOne({ _id: storeObjectId }, { session });
      if (!store) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested store was not found.', { storeId });
      }

      const currentManagerId = store.managerId ?? null;
      const isSameAssignment =
        (currentManagerId === null && nextManagerId === null) ||
        (currentManagerId !== null && nextManagerId !== null && currentManagerId.equals(nextManagerId));

      if (isSameAssignment) {
        // Still make mirror consistent if it drifted.
        if (nextManagerId) {
          await ensureManagerUserExists(nextManagerId, session);
          await syncManagerAssignment(nextManagerId, store._id, session, currentManagerId);
        }
        updatedStore = store;
        return;
      }

      if (nextManagerId) {
        assertStoreHasNoDifferentManager(store, nextManagerId);
        await assertManagerCanBeAssigned(nextManagerId, store._id, session);
      }

      const result = await storesCollection.findOneAndUpdate(
        { _id: store._id },
        {
          $set: {
            managerId: nextManagerId,
            updatedAt: new Date(),
          },
        },
        { returnDocument: 'after', session },
      );

      if (!result) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested store was not found.', { storeId });
      }

      await syncManagerAssignment(nextManagerId, result._id, session, currentManagerId);
      updatedStore = result;
    });

    if (!updatedStore) {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Failed to update store manager assignment.');
    }

    return toStoreResponse(updatedStore);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, 'MANAGER_ALREADY_ASSIGNED', 'This store manager is already assigned to another store.', {
        managerId: nextManagerId?.toHexString() ?? null,
      });
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

export const storesService = {
  createStore,
  listPublicStores,
  listAdminStores,
  getStoreById,
  getStoreForManager,
  updateStore,
  assignStoreManager,
};

export default storesService;
