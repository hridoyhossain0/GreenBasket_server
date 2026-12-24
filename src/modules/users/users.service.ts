import { ObjectId } from 'mongodb';
import db from '../../config/db.ts';
import { BETTER_AUTH_USER_COLLECTION } from '../../config/env.ts';
import { ApiError } from '../../utils/apiError.ts';
import type { AuthUser, UserRole, UserStatus } from '../../middlewares/auth.ts';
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

const getUsersCollection = () => db.collection<UserDocument>(BETTER_AUTH_USER_COLLECTION());

const toIso = (value: Date | string | undefined): string | undefined => {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
};

const toUserProfile = (user: UserDocument, authUser: AuthUser): UserProfileResponse => {
  const assignedStoreId = user.assignedStoreId instanceof ObjectId
    ? user.assignedStoreId.toHexString()
    : typeof user.assignedStoreId === 'string' && ObjectId.isValid(user.assignedStoreId)
      ? user.assignedStoreId
      : authUser.assignedStoreId;

  return {
    id: user._id.toHexString(),
    name: typeof user.name === 'string' ? user.name : '',
    email: typeof user.email === 'string' ? user.email : '',
    image: typeof user.image === 'string' ? user.image : null,
    role: authUser.role,
    status: authUser.status,
    assignedStoreId,
    createdAt: toIso(user.createdAt) ?? toIso(user.updatedAt) ?? new Date(0).toISOString(),
    updatedAt: toIso(user.updatedAt) ?? toIso(user.createdAt) ?? new Date(0).toISOString(),
  };
};

const getMe = async (authUser: AuthUser): Promise<UserProfileResponse> => {
  const _id = new ObjectId(authUser.id);
  const user = await getUsersCollection().findOne(
    { _id },
    { projection: { name: 1, email: 1, image: 1, assignedStoreId: 1, createdAt: 1, updatedAt: 1 } },
  );

  if (!user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return toUserProfile(user, authUser);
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
      projection: { name: 1, email: 1, image: 1, assignedStoreId: 1, createdAt: 1, updatedAt: 1 },
    },
  );

  if (!updated) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return toUserProfile(updated, authUser);
};

export const usersService = {
  getMe,
  updateMe,
};
