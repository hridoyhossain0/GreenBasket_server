import { Router } from 'express';
import categoriesRouter from '../modules/categories/categories.routes.ts';
import storesRouter from '../modules/stores/stores.routes.ts';

const router = Router();

router.use('/', storesRouter);
router.use('/', categoriesRouter);

export default router;
