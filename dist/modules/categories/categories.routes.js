import { Router } from 'express';
import { categoriesController } from './categories.controller.js';
export const categoriesRouter = Router();
// Public marketplace
categoriesRouter.get('/categories', categoriesController.listCategories);
export default categoriesRouter;
