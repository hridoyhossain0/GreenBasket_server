import { ObjectId } from 'mongodb';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import {
  categoriesCollection,
  ensureCategoryIndexes,
  toCategoryResponse,
  type CategoryDocument,
  type CategoryResponse,
  type SeedCategoryInput,
} from './categories.model.ts';
import { parseCategorySeedList } from './categories.validation.ts';

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;

const listActiveCategories = async (): Promise<CategoryResponse[]> => {
  await ensureCategoryIndexes();

  const categories = await categoriesCollection
    .find({ isActive: true })
    .sort({ name: 1 })
    .toArray();

  return categories.map(toCategoryResponse);
};

/**
 * Future product create/update endpoints use this helper to verify that a
 * referenced category exists and is active. Returns null otherwise.
 */
const getActiveCategoryById = async (categoryId: string): Promise<CategoryResponse | null> => {
  await ensureCategoryIndexes();

  const _id = parseObjectId(categoryId, 'categoryId');
  const category = await categoriesCollection.findOne({ _id, isActive: true });

  return category ? toCategoryResponse(category) : null;
};

/**
 * One-time/idempotent seed helper. Existing documents are never overwritten,
 * so a re-run preserves manual deactivation or edits.
 */
const seedCategories = async (rawInputs: unknown): Promise<CategoryResponse[]> => {
  await ensureCategoryIndexes();

  const inputs: Array<SeedCategoryInput & { slug: string }> = parseCategorySeedList(rawInputs);
  const now = new Date();

  const operations = inputs.map((input) => {
    const document: CategoryDocument = {
      name: input.name,
      slug: input.slug,
      ...(input.description ? { description: input.description } : {}),
      ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    return {
      updateOne: {
        filter: { slug: input.slug },
        update: { $setOnInsert: { _id: new ObjectId(), ...document } },
        upsert: true,
      },
    };
  });

  try {
    await categoriesCollection.bulkWrite(operations, { ordered: true });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, 'CONFLICT', 'Category seeding conflicted with an existing unique slug.');
    }
    throw error;
  }

  return listActiveCategories();
};

export const categoriesService = {
  listActiveCategories,
  getActiveCategoryById,
  seedCategories,
};

export default categoriesService;
