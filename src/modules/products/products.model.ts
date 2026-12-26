import type { Collection, ObjectId, WithId } from 'mongodb';
import db from '../../config/db.ts';

export const PRODUCT_UNITS = ['kg', 'g', 'piece', 'pack', 'liter', 'ml', 'dozen', 'custom'] as const;
export type ProductUnit = (typeof PRODUCT_UNITS)[number];

export type ProductAvailability = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';

export const PRODUCT_SORTS = [
  'newest',
  'name_asc',
  'price_asc',
  'price_desc',
  'discount_desc',
] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

export interface ProductImage {
  url: string;
  storageKey?: string | null;
  altText?: string | null;
}

export interface ProductImageResponse {
  url: string;
  storageKey: string | null;
  altText: string | null;
}

export interface ProductDocument {
  storeId: ObjectId;
  categoryId: ObjectId;
  name: string;
  normalizedName: string;
  description: string;
  image: ProductImage;
  unit: ProductUnit;
  regularPriceMinor: number;
  discountedPriceMinor: number | null;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
  isFeatured: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type Product = WithId<ProductDocument>;

export interface ProductEnrichment {
  storeName?: string;
  categoryName?: string;
}

export interface ProductResponse {
  id: string;
  storeId: string;
  categoryId: string;
  storeName?: string;
  categoryName?: string;
  name: string;
  normalizedName: string;
  description: string;
  image: ProductImageResponse;
  unit: ProductUnit;
  regularPriceMinor: number;
  discountedPriceMinor: number | null;
  stockQuantity: number;
  lowStockThreshold: number;
  availability: ProductAvailability;
  isActive: boolean;
  isFeatured: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProductInput {
  categoryId: string;
  name: string;
  description: string;
  image: ProductImage;
  unit: ProductUnit;
  regularPriceMinor: number;
  discountedPriceMinor?: number | null;
  stockQuantity: number;
  lowStockThreshold?: number;
  isFeatured?: boolean;
}

export interface UpdateProductInput {
  categoryId?: string;
  name?: string;
  description?: string;
  image?: ProductImage;
  unit?: ProductUnit;
  regularPriceMinor?: number;
  discountedPriceMinor?: number | null;
  stockQuantity?: number;
  lowStockThreshold?: number;
  isActive?: boolean;
  isFeatured?: boolean;
}

export interface ListProductsQuery {
  q?: string;
  categoryId?: string;
  storeId?: string;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  inStock?: boolean;
  discounted?: boolean;
  sort: ProductSort;
  page: number;
  limit: number;
}

export interface ListManagerProductsQuery {
  q?: string;
  isActive?: boolean;
  page: number;
  limit: number;
}

export interface ArchiveResult {
  productId: string;
  archived: true;
}

export const productsCollection: Collection<ProductDocument> =
  db.collection<ProductDocument>('products');

let productIndexesEnsured = false;

export const ensureProductIndexes = async (): Promise<void> => {
  if (productIndexesEnsured) return;

  await productsCollection.createIndex(
    { storeId: 1, isActive: 1 },
    { name: 'product_store_active_idx' },
  );
  await productsCollection.createIndex(
    { categoryId: 1, isActive: 1 },
    { name: 'product_category_active_idx' },
  );
  await productsCollection.createIndex(
    { isActive: 1, createdAt: -1 },
    { name: 'product_active_created_idx' },
  );
  await productsCollection.createIndex(
    { name: 'text', normalizedName: 'text', description: 'text' },
    { name: 'product_search_text_idx', default_language: 'english' },
  );
  await productsCollection.createIndex(
    { isActive: 1, isFeatured: 1, createdAt: -1 },
    { name: 'product_featured_created_idx' },
  );
  await productsCollection.createIndex(
    { isActive: 1, discountedPriceMinor: 1 },
    { name: 'product_discounted_idx' },
  );

  productIndexesEnsured = true;
};

/** NFKD diacritic stripping, lowercase, trim and collapsed whitespace. */
export const normalizeProductName = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');

export const getEffectivePriceMinor = (
  product: Pick<ProductDocument, 'regularPriceMinor' | 'discountedPriceMinor'>,
): number => product.discountedPriceMinor ?? product.regularPriceMinor;

export const getDiscountRatio = (
  product: Pick<ProductDocument, 'regularPriceMinor' | 'discountedPriceMinor'>,
): number =>
  product.discountedPriceMinor === null
    ? 0
    : (product.regularPriceMinor - product.discountedPriceMinor) / product.regularPriceMinor;

export const getProductAvailability = (
  stockQuantity: number,
  lowStockThreshold: number,
): ProductAvailability => {
  if (stockQuantity === 0) return 'OUT_OF_STOCK';
  if (stockQuantity <= lowStockThreshold) return 'LOW_STOCK';
  return 'IN_STOCK';
};

export const toProductResponse = (
  product: Product,
  enrichment: ProductEnrichment = {},
): ProductResponse => ({
  id: product._id.toHexString(),
  storeId: product.storeId.toHexString(),
  categoryId: product.categoryId.toHexString(),
  ...(enrichment.storeName ? { storeName: enrichment.storeName } : {}),
  ...(enrichment.categoryName ? { categoryName: enrichment.categoryName } : {}),
  name: product.name,
  normalizedName: product.normalizedName,
  description: product.description,
  image: {
    url: product.image.url,
    storageKey: product.image.storageKey ?? null,
    altText: product.image.altText ?? null,
  },
  unit: product.unit,
  regularPriceMinor: product.regularPriceMinor,
  discountedPriceMinor: product.discountedPriceMinor ?? null,
  stockQuantity: product.stockQuantity,
  lowStockThreshold: product.lowStockThreshold,
  availability: getProductAvailability(product.stockQuantity, product.lowStockThreshold),
  isActive: product.isActive,
  isFeatured: product.isFeatured,
  createdAt: product.createdAt.toISOString(),
  updatedAt: product.updatedAt.toISOString(),
});
