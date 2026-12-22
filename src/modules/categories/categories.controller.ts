import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { sendSuccess } from '../../utils/http.ts';
import { categoriesService } from './categories.service.ts';

const listCategories = asyncHandler(async (_req: Request, res: Response) => {
  const categories = await categoriesService.listActiveCategories();
  return sendSuccess(res, categories);
});

export const categoriesController = {
  listCategories,
};

export default categoriesController;
