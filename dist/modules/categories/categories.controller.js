import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/http.js';
import { categoriesService } from './categories.service.js';
const listCategories = asyncHandler(async (_req, res) => {
    const categories = await categoriesService.listActiveCategories();
    return sendSuccess(res, categories);
});
export const categoriesController = {
    listCategories,
};
export default categoriesController;
