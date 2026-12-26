import db from '../../config/db.js';
export const categoriesCollection = db.collection('categories');
let categoryIndexesEnsured = false;
export const ensureCategoryIndexes = async () => {
    if (categoryIndexesEnsured)
        return;
    await categoriesCollection.createIndex({ slug: 1 }, { unique: true, name: 'uniq_category_slug' });
    await categoriesCollection.createIndex({ isActive: 1, name: 1 }, { name: 'category_active_name_idx' });
    categoryIndexesEnsured = true;
};
export const toCategoryResponse = (category) => ({
    id: category._id.toHexString(),
    name: category.name,
    slug: category.slug,
    description: category.description ?? null,
    imageUrl: category.imageUrl ?? null,
    isActive: category.isActive,
});
