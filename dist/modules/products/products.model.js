import db from '../../config/db.js';
export const PRODUCT_UNITS = ['kg', 'g', 'piece', 'pack', 'liter', 'ml', 'dozen', 'custom'];
export const PRODUCT_SORTS = [
    'newest',
    'name_asc',
    'price_asc',
    'price_desc',
    'discount_desc',
];
export const DEFAULT_LOW_STOCK_THRESHOLD = 5;
export const productsCollection = db.collection('products');
let productIndexesEnsured = false;
export const ensureProductIndexes = async () => {
    if (productIndexesEnsured)
        return;
    await productsCollection.createIndex({ storeId: 1, isActive: 1 }, { name: 'product_store_active_idx' });
    await productsCollection.createIndex({ categoryId: 1, isActive: 1 }, { name: 'product_category_active_idx' });
    await productsCollection.createIndex({ isActive: 1, createdAt: -1 }, { name: 'product_active_created_idx' });
    await productsCollection.createIndex({ name: 'text', normalizedName: 'text', description: 'text' }, { name: 'product_search_text_idx', default_language: 'english' });
    await productsCollection.createIndex({ isActive: 1, isFeatured: 1, createdAt: -1 }, { name: 'product_featured_created_idx' });
    await productsCollection.createIndex({ isActive: 1, discountedPriceMinor: 1 }, { name: 'product_discounted_idx' });
    productIndexesEnsured = true;
};
/** NFKD diacritic stripping, lowercase, trim and collapsed whitespace. */
export const normalizeProductName = (name) => name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
export const getEffectivePriceMinor = (product) => product.discountedPriceMinor ?? product.regularPriceMinor;
export const getDiscountRatio = (product) => product.discountedPriceMinor === null
    ? 0
    : (product.regularPriceMinor - product.discountedPriceMinor) / product.regularPriceMinor;
export const getProductAvailability = (stockQuantity, lowStockThreshold) => {
    if (stockQuantity === 0)
        return 'OUT_OF_STOCK';
    if (stockQuantity <= lowStockThreshold)
        return 'LOW_STOCK';
    return 'IN_STOCK';
};
export const toProductResponse = (product, enrichment = {}) => ({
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
