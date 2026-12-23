import { Router } from 'express';
import cartsRouter from '../modules/carts/carts.routes.ts';
import categoriesRouter from '../modules/categories/categories.routes.ts';
import ordersRouter from '../modules/orders/orders.routes.ts';
import paymentsRouter from '../modules/payments/payments.routes.ts';
import productsRouter from '../modules/products/products.routes.ts';
import storesRouter from '../modules/stores/stores.routes.ts';

const router = Router();

router.use('/', storesRouter);
router.use('/', categoriesRouter);
router.use('/', productsRouter);
router.use('/', cartsRouter);
router.use('/', ordersRouter);
router.use('/', paymentsRouter);

export default router;
