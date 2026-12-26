import { ObjectId, type ClientSession, type Document, type Filter } from 'mongodb';
import { mongoClient } from '../../config/db.ts';
import type { AuthUser } from '../../middlewares/auth.ts';
import type { PaginationMeta } from '../../utils/http.ts';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import { categoriesCollection } from '../categories/categories.model.ts';
import { categoriesService } from '../categories/categories.service.ts';
import { auditLogsCollection, ensureOrderIndexes } from '../orders/orders.model.ts';
import { ensureStoreIndexes, storesCollection } from '../stores/stores.model.ts';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  ensureProductIndexes,
  normalizeProductName,
  productsCollection,
  toProductResponse,
  type ArchiveResult,
  type CreateProductInput,
  type ListManagerProductsQuery,
  type ListProductsQuery,
  type Product,
  type ProductDocument,
  type ProductResponse,
  type ProductSort,
  type UpdateProductInput,
} from './products.model.ts';
import { assertProductPriceInvariant } from './products.validation.ts';

interface PublicProductRow extends Product {
  storeName?: string;
  categoryName?: string;
  effectivePriceMinor?: number;
  discountRatio?: number;
}

interface FacetResult {
  items: PublicProductRow[];
  total: Array<{ count: number }>;
}

interface EnrichmentMaps {
  storeNames: Map<string, string>;
  categoryNames: Map<string, string>;
}

const buildEnrichmentMaps = async (
  storeIds: ObjectId[],
  categoryIds: ObjectId[],
): Promise<EnrichmentMaps> => {
  const uniqueStoreIds = [...new Map(storeIds.map((id) => [id.toHexString(), id])).values()];
  const uniqueCategoryIds = [...new Map(categoryIds.map((id) => [id.toHexString(), id])).values()];

  const [stores, categories] = await Promise.all([
    uniqueStoreIds.length > 0
      ? storesCollection.find({ _id: { $in: uniqueStoreIds } }, { projection: { name: 1 } }).toArray()
      : Promise.resolve([]),
    uniqueCategoryIds.length > 0
      ? categoriesCollection
          .find({ _id: { $in: uniqueCategoryIds } }, { projection: { name: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  return {
    storeNames: new Map(stores.map((store) => [store._id.toHexString(), store.name])),
    categoryNames: new Map(categories.map((category) => [category._id.toHexString(), category.name])),
  };
};

const enrichProducts = async (products: Product[]): Promise<ProductResponse[]> => {
  const maps = await buildEnrichmentMaps(
    products.map((product) => product.storeId),
    products.map((product) => product.categoryId),
  );

  return products.map((product) =>
    toProductResponse(product, {
      storeName: maps.storeNames.get(product.storeId.toHexString()),
      categoryName: maps.categoryNames.get(product.categoryId.toHexString()),
    }),
  );
};

const toPublicResponse = (row: PublicProductRow): ProductResponse =>
  toProductResponse(row, {
    storeName: row.storeName,
    categoryName: row.categoryName,
  });

const buildPublicBaseStages = (): Document[] => [
  { $lookup: { from: 'stores', localField: 'storeId', foreignField: '_id', as: 'store' } },
  { $match: { 'store.status': 'ACTIVE' } },
  { $unwind: '$store' },
  { $lookup: { from: 'categories', localField: 'categoryId', foreignField: '_id', as: 'category' } },
  { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
  {
    $addFields: {
      storeName: '$store.name',
      categoryName: '$category.name',
      effectivePriceMinor: { $ifNull: ['$discountedPriceMinor', '$regularPriceMinor'] },
      discountRatio: {
        $cond: [
          { $ne: ['$discountedPriceMinor', null] },
          {
            $divide: [
              { $subtract: ['$regularPriceMinor', '$discountedPriceMinor'] },
              '$regularPriceMinor',
            ],
          },
          0,
        ],
      },
    },
  },
];

const buildSortSpec = (sort: ProductSort): Document => {
  switch (sort) {
    case 'name_asc':
      return { name: 1, _id: 1 };
    case 'price_asc':
      return { effectivePriceMinor: 1, _id: 1 };
    case 'price_desc':
      return { effectivePriceMinor: -1, _id: -1 };
    case 'discount_desc':
      return { discountRatio: -1, effectivePriceMinor: 1, _id: 1 };
    case 'newest':
    default:
      return { createdAt: -1, _id: -1 };
  }
};

const runPublicQuery = async (
  firstMatch: Document,
  postMatch: Document,
  sortSpec: Document,
): Promise<ProductResponse[]> => {
  const pipeline: Document[] = [
    { $match: firstMatch },
    ...buildPublicBaseStages(),
    ...(Object.keys(postMatch).length > 0 ? [{ $match: postMatch }] : []),
    { $sort: sortSpec },
  ];

  const rows = await productsCollection.aggregate<PublicProductRow>(pipeline).toArray();
  return rows.map(toPublicResponse);
};

const runPublicPaginatedQuery = async (
  firstMatch: Document,
  postMatch: Document,
  sortSpec: Document,
  page: number,
  limit: number,
): Promise<{ items: ProductResponse[]; meta: PaginationMeta }> => {
  const pipeline: Document[] = [
    { $match: firstMatch },
    ...buildPublicBaseStages(),
    ...(Object.keys(postMatch).length > 0 ? [{ $match: postMatch }] : []),
    {
      $facet: {
        items: [{ $sort: sortSpec }, { $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  ];

  const [facet] = await productsCollection.aggregate<FacetResult>(pipeline).toArray();
  const items = facet?.items ?? [];
  const totalItems = facet?.total[0]?.count ?? 0;

  return {
    items: items.map(toPublicResponse),
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
    },
  };
};

const listPublicProducts = async (
  query: ListProductsQuery,
): Promise<{ items: ProductResponse[]; meta: PaginationMeta }> => {
  await ensureProductIndexes();

  const firstMatch: Document = { isActive: true };
  if (query.categoryId) firstMatch.categoryId = parseObjectId(query.categoryId, 'categoryId');
  if (query.storeId) firstMatch.storeId = parseObjectId(query.storeId, 'storeId');
  // $text must appear in the first $match stage of the aggregation pipeline.
  if (query.q) firstMatch.$text = { $search: query.q };

  const postMatch: Document = {};
  if (query.minPriceMinor !== undefined || query.maxPriceMinor !== undefined) {
    postMatch.effectivePriceMinor = {
      ...(query.minPriceMinor !== undefined ? { $gte: query.minPriceMinor } : {}),
      ...(query.maxPriceMinor !== undefined ? { $lte: query.maxPriceMinor } : {}),
    };
  }
  if (query.inStock !== undefined) {
    postMatch.stockQuantity = query.inStock ? { $gt: 0 } : 0;
  }
  if (query.discounted !== undefined) {
    postMatch.discountedPriceMinor = query.discounted ? { $ne: null } : null;
  }

  return runPublicPaginatedQuery(
    firstMatch,
    postMatch,
    buildSortSpec(query.sort),
    query.page,
    query.limit,
  );
};

const listFeaturedProducts = async (): Promise<ProductResponse[]> => {
  await ensureProductIndexes();
  return runPublicQuery({ isActive: true }, { isFeatured: true }, { createdAt: -1, _id: -1 });
};

const listOfferProducts = async (): Promise<ProductResponse[]> => {
  await ensureProductIndexes();
  return runPublicQuery(
    { isActive: true },
    { discountedPriceMinor: { $ne: null } },
    { createdAt: -1, _id: -1 },
  );
};

/** Public product detail: authenticated caller, active product in an ACTIVE store only. */
const getProductDetails = async (productId: string): Promise<ProductResponse> => {
  await ensureProductIndexes();
  const _id = parseObjectId(productId, 'productId');

  const pipeline: Document[] = [
    { $match: { _id, isActive: true } },
    ...buildPublicBaseStages(),
    { $limit: 1 },
  ];

  const [row] = await productsCollection.aggregate<PublicProductRow>(pipeline).toArray();
  if (!row) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
  }

  return toPublicResponse(row);
};

/** Helper for future cart/checkout/AI modules: active product in an ACTIVE store. */
const getAvailableProductById = async (productId: string): Promise<Product | null> => {
  await ensureProductIndexes();
  const _id = parseObjectId(productId, 'productId');

  const product = await productsCollection.findOne({ _id, isActive: true });
  if (!product) return null;

  const activeStore = await storesCollection.findOne(
    { _id: product.storeId, status: 'ACTIVE' },
    { projection: { _id: 1 } },
  );

  return activeStore ? (product as Product) : null;
};

/** Dual-ownership + status guard matching stores.service.ts. */
const assertManagerStoreAccess = async (authUser: AuthUser): Promise<ObjectId> => {
  await ensureStoreIndexes();

  if (!authUser.assignedStoreId) {
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'No store is assigned to this store manager.');
  }

  const storeObjectId = parseObjectId(authUser.assignedStoreId, 'assignedStoreId');
  const managerObjectId = parseObjectId(authUser.id, 'userId');

  const store = await storesCollection.findOne({ _id: storeObjectId });
  if (!store) {
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'The assigned store could not be found. Contact an administrator.');
  }

  const canonicalManagerId = store.managerId?.toHexString() ?? null;
  if (canonicalManagerId !== managerObjectId.toHexString()) {
    throw new ApiError(403, 'NO_STORE_ASSIGNED', 'Store assignment is invalid. Contact an administrator.');
  }

  if (store.status !== 'ACTIVE') {
    throw new ApiError(403, 'STORE_STATUS_INVALID', 'The assigned store is not active.', {
      storeId: store._id.toHexString(),
      status: store.status,
    });
  }

  return storeObjectId;
};

const assertActiveCategory = async (categoryId: string): Promise<ObjectId> => {
  const _id = parseObjectId(categoryId, 'categoryId');
  const category = await categoriesService.getActiveCategoryById(categoryId);
  if (!category) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'categoryId must refer to an active category.', {
      field: 'categoryId',
    });
  }
  return _id;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const appendProductAuditLog = async (
  entry: {
    actorId: string;
    action: string;
    productId: string;
    safeMetadata: Record<string, unknown>;
  },
  session?: ClientSession,
): Promise<void> => {
  await auditLogsCollection.insertOne(
    {
      actorId: entry.actorId,
      actorRole: 'STORE_MANAGER',
      action: entry.action,
      targetType: 'product',
      targetId: entry.productId,
      safeMetadata: entry.safeMetadata,
      createdAt: new Date(),
    },
    session ? { session } : undefined,
  );
};

const listManagerProducts = async (
  authUser: AuthUser,
  query: ListManagerProductsQuery,
): Promise<{ items: ProductResponse[]; meta: PaginationMeta }> => {
  await ensureProductIndexes();
  const storeId = await assertManagerStoreAccess(authUser);
  const { page, limit } = query;

  const filter: Filter<ProductDocument> = { storeId };
  if (query.isActive !== undefined) filter.isActive = query.isActive;
  if (query.q) {
    const pattern = new RegExp(escapeRegExp(query.q), 'i');
    filter.$or = [{ name: pattern }, { normalizedName: pattern }, { description: pattern }];
  }

  const [products, totalItems] = await Promise.all([
    productsCollection
      .find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    productsCollection.countDocuments(filter),
  ]);

  const items = await enrichProducts(products as Product[]);
  return {
    items,
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
    },
  };
};

const createProduct = async (
  authUser: AuthUser,
  input: CreateProductInput,
): Promise<ProductResponse> => {
  await ensureProductIndexes();
  await ensureOrderIndexes();
  const storeId = await assertManagerStoreAccess(authUser);
  const categoryId = await assertActiveCategory(input.categoryId);
  assertProductPriceInvariant(input.regularPriceMinor, input.discountedPriceMinor ?? null);

  const now = new Date();
  const product: Product = {
    _id: new ObjectId(),
    storeId,
    categoryId,
    name: input.name,
    normalizedName: normalizeProductName(input.name),
    description: input.description,
    image: input.image,
    unit: input.unit,
    regularPriceMinor: input.regularPriceMinor,
    discountedPriceMinor: input.discountedPriceMinor ?? null,
    stockQuantity: input.stockQuantity,
    lowStockThreshold: input.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD,
    isActive: true,
    isFeatured: input.isFeatured ?? false,
    createdAt: now,
    updatedAt: now,
  };

  const session = mongoClient.startSession();
  try {
    await session.withTransaction(async () => {
      await productsCollection.insertOne(product, { session });
      await appendProductAuditLog(
        {
          actorId: authUser.id,
          action: 'PRODUCT_CREATED',
          productId: product._id.toHexString(),
          safeMetadata: {
            storeId: storeId.toHexString(),
            name: product.name,
            unit: product.unit,
            regularPriceMinor: product.regularPriceMinor,
            stockQuantity: product.stockQuantity,
            isActive: product.isActive,
          },
        },
        session,
      );
    });
  } finally {
    await session.endSession();
  }

  const [response] = await enrichProducts([product]);
  return response;
};

const updateProduct = async (
  authUser: AuthUser,
  productId: string,
  input: UpdateProductInput,
): Promise<ProductResponse> => {
  await ensureProductIndexes();
  const storeId = await assertManagerStoreAccess(authUser);
  const _id = parseObjectId(productId, 'productId');

  const existing = await productsCollection.findOne({ _id, storeId });
  if (!existing) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
  }

  const set: Partial<Product> = { updatedAt: new Date() };
  if (input.categoryId !== undefined) set.categoryId = await assertActiveCategory(input.categoryId);
  if (input.name !== undefined) {
    set.name = input.name;
    set.normalizedName = normalizeProductName(input.name);
  }
  if (input.description !== undefined) set.description = input.description;
  if (input.image !== undefined) set.image = input.image;
  if (input.unit !== undefined) set.unit = input.unit;
  if (input.regularPriceMinor !== undefined) set.regularPriceMinor = input.regularPriceMinor;
  if (input.discountedPriceMinor !== undefined) set.discountedPriceMinor = input.discountedPriceMinor;
  if (input.stockQuantity !== undefined) set.stockQuantity = input.stockQuantity;
  if (input.lowStockThreshold !== undefined) set.lowStockThreshold = input.lowStockThreshold;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.isFeatured !== undefined) set.isFeatured = input.isFeatured;

  const mergedRegular = set.regularPriceMinor ?? existing.regularPriceMinor;
  const mergedDiscounted =
    set.discountedPriceMinor !== undefined ? set.discountedPriceMinor : existing.discountedPriceMinor;
  assertProductPriceInvariant(mergedRegular, mergedDiscounted ?? null);

  await ensureOrderIndexes();
  const session = mongoClient.startSession();
  let updated: Product | null = null;
  try {
    await session.withTransaction(async () => {
      updated = (await productsCollection.findOneAndUpdate(
        { _id, storeId },
        { $set: set },
        { returnDocument: 'after', session },
      )) as Product | null;
      if (!updated) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
      }

      await appendProductAuditLog(
        {
          actorId: authUser.id,
          action: 'PRODUCT_UPDATED',
          productId: updated._id.toHexString(),
          safeMetadata: {
            storeId: storeId.toHexString(),
            name: updated.name,
            changedFields: Object.keys(input),
            isActive: updated.isActive,
            stockQuantity: updated.stockQuantity,
            regularPriceMinor: updated.regularPriceMinor,
            discountedPriceMinor: updated.discountedPriceMinor,
          },
        },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
  if (!updated) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
  }

  const [response] = await enrichProducts([updated]);
  return response;
};

/** Soft archive only; order items retain their price/name snapshots. */
const archiveProduct = async (authUser: AuthUser, productId: string): Promise<ArchiveResult> => {
  await ensureProductIndexes();
  await ensureOrderIndexes();
  const storeId = await assertManagerStoreAccess(authUser);
  const _id = parseObjectId(productId, 'productId');

  const session = mongoClient.startSession();
  let archived: Product | null = null;
  try {
    await session.withTransaction(async () => {
      archived = (await productsCollection.findOneAndUpdate(
        { _id, storeId },
        { $set: { isActive: false, updatedAt: new Date() } },
        { returnDocument: 'after', session },
      )) as Product | null;
      if (!archived) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
      }

      await appendProductAuditLog(
        {
          actorId: authUser.id,
          action: 'PRODUCT_ARCHIVED',
          productId: archived._id.toHexString(),
          safeMetadata: {
            storeId: storeId.toHexString(),
            name: archived.name,
            isActive: false,
          },
        },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
  const finalProduct = archived as Product | null;
  if (!finalProduct) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested product was not found.', { productId });
  }

  return { productId: finalProduct._id.toHexString(), archived: true };
};

export const productsService = {
  listPublicProducts,
  listFeaturedProducts,
  listOfferProducts,
  getProductDetails,
  getAvailableProductById,
  listManagerProducts,
  createProduct,
  updateProduct,
  archiveProduct,
};

export default productsService;
