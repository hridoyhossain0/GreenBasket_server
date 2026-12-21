import type { ObjectId } from "mongodb";
import db from "../../config/db.ts";

export type StoreStatus = "ACTIVE" | "INACTIVE";

export interface Store {
  _id: ObjectId;
  name: string;
  slug: string;
  description?: string;
  address: string;
  contactNumber: string;
  managerId: ObjectId;
  status: StoreStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type NewStoreDocument = Omit<Store, "_id">;

export type CreateStoreBody = Omit<
  Store,
  "_id" | "managerId" | "status" | "createdAt" | "updatedAt"
> & {
  managerId: string;
  status?: StoreStatus;
};

export const storesCollection = db.collection<Store>('stores')