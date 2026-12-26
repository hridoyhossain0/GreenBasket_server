import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../config/db.ts';
import { BETTER_AUTH_USER_COLLECTION } from '../../config/env.ts';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import type { AuthUser, UserRole, UserStatus } from '../../middlewares/auth.ts';
import { auditLogsCollection, ensureOrderIndexes } from '../orders/orders.model.ts';
import type { UpdateProfileInput } from './users.validation.ts';

interface UserDocument {
  _id: ObjectId;
  name?: string;
  email?: string;
  image?: string | null;
  role?: UserRole;
  status?: UserStatus;
  assignedStoreId?: ObjectId | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface UserProfileResponse {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  status: UserStatus;
  assignedStoreId: string | null;
  createdAt: string;
  updatedAt: string;
}

const USER_PUBLIC_PROJECTION = {
  name: 1,
  email: 1,
  image: 1,
  role: 1,
  status: 1,
  assignedStoreId: 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

const getUsersCollection = () => db.collection<UserDocument>(BETTER_AUTH_USER_COLLECTION());

let userIndexesEnsured = false;

export const ensureUserIndexes = async (): Promise<void> => {
  if (userIndexesEnsured) return;

  await getUsersCollection().createIndex(
    { role: 1, status: 1, createdAt: -1 },
    { name: 'user_role_status_created_idx' },
  );

  userIndexesEnsured = true;
};

const toIso = (value: Date | string | undefined): string | undefined => {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
};

export const toUserResponse = (
  user: UserDocument,
  authUser?: Pick<AuthUser, 'role' | 'status' | 'assignedStoreId'>,
): UserProfileResponse => {
  const assignedStoreId = user.assignedStoreId instanceof ObjectId
    ? user.assignedStoreId.toHexString()
    : typeof user.assignedStoreId === 'string' && ObjectId.isValid(user.assignedStoreId)
      ? new ObjectId(user.assignedStoreId).toHexString()
      : authUser?.assignedStoreId ?? null;

  return {
    id: user._id.toHexString(),
    name: typeof user.name === 'string' ? user.name : '',
    email: typeof user.email === 'string' ? user.email : '',
    image: typeof user.image === 'string' ? user.image : null,
    role: user.role ?? authUser?.role ?? 'CUSTOMER',
    status: user.status ?? authUser?.status ?? 'ACTIVE',
    assignedStoreId,
    createdAt: toIso(user.createdAt) ?? toIso(user.updatedAt) ?? new Date(0).toISOString(),
    updatedAt: toIso(user.updatedAt) ?? toIso(user.createdAt) ?? new Date(0).toISOString(),
  };
};

const getMe = async (authUser: AuthUser): Promise<UserProfileResponse> => {
  const _id = new ObjectId(authUser.id);
  const user = await getUsersCollection().findOne(
    { _id },
    { projection: USER_PUBLIC_PROJECTION },
  );

  if (!user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return toUserResponse(user, authUser);
};

const updateMe = async (authUser: AuthUser, input: UpdateProfileInput): Promise<UserProfileResponse> => {
  const _id = new ObjectId(authUser.id);
  const now = new Date();
  const update: Record<string, unknown> = { updatedAt: now };

  if (input.name !== undefined) update.name = input.name;
  if (input.image !== undefined) update.image = input.image;

  const updated = await getUsersCollection().findOneAndUpdate(
    { _id },
    { $set: update },
    {
      returnDocument: 'after',
      projection: USER_PUBLIC_PROJECTION,
    },
  );

  if (!updated) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return toUserResponse(updated, authUser);
};

const listStoreManagers = async (): Promise<UserProfileResponse[]> => {
  await ensureUserIndexes();
  const managers = await getUsersCollection()
    .find({ role: 'STORE_MANAGER' }, { projection: USER_PUBLIC_PROJECTION })
    .sort({ name: 1, createdAt: -1 })
    .toArray();

  return managers.map((user) => toUserResponse(user));
};

const updateStoreManagerStatus = async (
  actor: AuthUser,
  userId: string,
  status: UserStatus,
): Promise<UserProfileResponse> => {
  if (actor.id === userId) {
    throw new ApiError(403, 'FORBIDDEN', 'You cannot change your own account status.');
  }

  const _id = parseObjectId(userId, 'userId');
  await ensureOrderIndexes(); // Ensures auditLogs indexes are present.
  const users = getUsersCollection();
  const session = mongoClient.startSession();

  try {
    let updated: UserDocument | null = null;

    await session.withTransaction(async () => {
      const current = await users.findOne(
        { _id, role: 'STORE_MANAGER' },
        { projection: { status: 1 }, session },
      );
      if (!current) {
        throw new ApiError(404, 'MANAGER_NOT_FOUND', 'The requested store manager was not found.', { userId });
      }

      const previousStatus = current.status ?? 'ACTIVE';
      const now = new Date();
      const result = await users.findOneAndUpdate(
        { _id, role: 'STORE_MANAGER' },
        { $set: { status, updatedAt: now } },
        { returnDocument: 'after', projection: USER_PUBLIC_PROJECTION, session },
      );
      if (!result) {
        throw new ApiError(404, 'MANAGER_NOT_FOUND', 'The requested store manager was not found.', { userId });
      }

      updated = result;
      if (previousStatus !== status) {
        await auditLogsCollection.insertOne(
          {
            actorId: actor.id,
            actorRole: actor.role,
            action: 'STORE_MANAGER_STATUS_UPDATED',
            targetType: 'user',
            targetId: userId,
            safeMetadata: { previousStatus, nextStatus: status },
            createdAt: now,
          },
          { session },
        );
      }
    });

    if (!updated) {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Failed to update store manager status.');
    }

    return toUserResponse(updated);
  } finally {
    await session.endSession();
  }
};

export const usersService = {
  getMe,
  updateMe,
  ensureUserIndexes,
  listStoreManagers,
  updateStoreManagerStatus,
};

export default usersService;
