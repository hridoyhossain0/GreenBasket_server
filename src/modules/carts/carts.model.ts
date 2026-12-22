import type { Collection, ObjectId, WithId } from 'mongodb';
import db from '../../config/db.ts';
import type { Product, ProductUnit } from '../products/products.model.ts';

export const MAX_CART_LINE_QUANTITY = 100;

export interface CartLineDocument {
  itemId: string;
  productId: ObjectId;
  quantity: number;
  addedAt: Date;
}

export interface CartDocument {
  customerId: ObjectId;
  items: CartLineDocument[];
  updatedAt: Date;
}

export type Cart = WithId<CartDocument>;

export interface CartItemResponse {
  itemId: string;
  productId: string;
  productName: string;
  imageUrl: string;
  unit: ProductUnit;
  quantity: number;
  regularPriceMinor: number;
  discountedPriceMinor: number | null;
  unitPriceMinor: number;
  lineTotalMinor: number;
  stockQuantity: number;
}

export interface CartResponse {
  storeId: string | null;
  storeName: string | null;
  items: CartItemResponse[];
  itemCount: number;
  subtotalMinor: number;
  discountMinor: number;
  updatedAt: string;
}

export interface PricedCartLine {
  itemId: string;
  product: Product;
  quantity: number;
  unitPriceMinor: number;
  lineSubtotalMinor: number;
  discountMinor: number;
  lineTotalMinor: number;
}

export interface CartView {
  customerId: ObjectId;
  storeId: ObjectId | null;
  storeName: string | null;
  items: CartItemResponse[];
  pricedLines: PricedCartLine[];
  itemCount: number;
  subtotalMinor: number;
  discountMinor: number;
  updatedAt: Date;
}

export interface AddCartItemInput {
  productId: string;
  quantity: number;
}

export interface UpdateCartItemInput {
  quantity: number;
}

export const cartsCollection: Collection<CartDocument> = db.collection<CartDocument>('carts');

let cartIndexesEnsured = false;

export const ensureCartIndexes = async (): Promise<void> => {
  if (cartIndexesEnsured) return;

  await cartsCollection.createIndex({ customerId: 1 }, { unique: true, name: 'uniq_cart_customer_id' });
  // Partial filter skips empty `items: []` arrays so MongoDB never indexes a
  // multikey `null` for them. A multikey unique index only enforces uniqueness
  // across documents, so duplicate productId within one cart is prevented by
  // the conditional $push predicate in carts.service.ts.
  await cartsCollection.createIndex(
    { customerId: 1, 'items.productId': 1 },
    {
      unique: true,
      name: 'uniq_cart_customer_product_idx',
      partialFilterExpression: { 'items.0': { $exists: true } },
    },
  );

  cartIndexesEnsured = true;
};

export const toCartResponse = (view: CartView): CartResponse => ({
  storeId: view.storeId ? view.storeId.toHexString() : null,
  storeName: view.storeName,
  items: view.items,
  itemCount: view.itemCount,
  subtotalMinor: view.subtotalMinor,
  discountMinor: view.discountMinor,
  updatedAt: view.updatedAt.toISOString(),
});
