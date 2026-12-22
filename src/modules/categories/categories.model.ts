import type { Collection, WithId } from 'mongodb';
import db from '../../config/db.ts';

export interface CategoryDocument {
  name: string;
  slug: string;
  description?: string;
  imageUrl?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type Category = WithId<CategoryDocument>;

export interface CategoryResponse {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  isActive: boolean;
}

export interface SeedCategoryInput {
  name: string;
  slug?: string;
  description?: string | null;
  imageUrl?: string | null;
  isActive?: boolean;
}

export const categoriesCollection: Collection<CategoryDocument> =
  db.collection<CategoryDocument>('categories');

let categoryIndexesEnsured = false;

export const ensureCategoryIndexes = async (): Promise<void> => {
  if (categoryIndexesEnsured) return;

  await categoriesCollection.createIndex({ slug: 1 }, { unique: true, name: 'uniq_category_slug' });
  await categoriesCollection.createIndex(
    { isActive: 1, name: 1 },
    { name: 'category_active_name_idx' },
  );

  categoryIndexesEnsured = true;
};

export const toCategoryResponse = (category: Category): CategoryResponse => ({
  id: category._id.toHexString(),
  name: category.name,
  slug: category.slug,
  description: category.description ?? null,
  imageUrl: category.imageUrl ?? null,
  isActive: category.isActive,
});
