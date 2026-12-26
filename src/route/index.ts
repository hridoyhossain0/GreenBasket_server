import { Router } from 'express';
import usersRouter from '../modules/users/users.routes.ts';
import storesRouter from '../modules/stores/stores.routes.ts';
import categoriesRouter from '../modules/categories/categories.routes.ts';
import productsRouter from '../modules/products/products.routes.ts';
import cartsRouter from '../modules/carts/carts.routes.ts';
import ordersRouter from '../modules/orders/orders.routes.ts';
import paymentsRouter from '../modules/payments/payments.routes.ts';
import customerRouter from '../modules/customer/customer.routes.ts';
import managerRouter from '../modules/manager/manager.routes.ts';
import adminRouter from '../modules/admin/admin.routes.ts';
import aiRouter from '../modules/ai/ai.routes.ts';
import uploadsRouter from '../modules/uploads/uploads.routes.ts';

const router = Router();

router.use('/', usersRouter);
router.use('/', storesRouter);
router.use('/', categoriesRouter);
router.use('/', productsRouter);
router.use('/', cartsRouter);
router.use('/', ordersRouter);
router.use('/', paymentsRouter);
router.use('/', customerRouter);
router.use('/', managerRouter);
router.use('/', adminRouter);
router.use('/', aiRouter);
router.use('/', uploadsRouter);

export default router;
