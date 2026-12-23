import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { ordersController } from './orders.controller.ts';

export const ordersRouter = Router();

// Checkout (Customer-only)
ordersRouter.post(
  '/checkout/quote',
  requireAuth,
  requireRole('CUSTOMER'),
  ordersController.getCheckoutQuote,
);
ordersRouter.post(
  '/checkout/orders',
  requireAuth,
  requireRole('CUSTOMER'),
  ordersController.createCheckoutOrder,
);

// Customer orders (static /me before /:orderId)
ordersRouter.get('/orders/me', requireAuth, requireRole('CUSTOMER'), ordersController.listMyOrders);
ordersRouter.get('/orders/:orderId', requireAuth, ordersController.getOrderDetails);
ordersRouter.post(
  '/orders/:orderId/cancel',
  requireAuth,
  requireRole('CUSTOMER'),
  ordersController.cancelMyOrder,
);

// Store Manager orders
ordersRouter.get(
  '/manager/orders',
  requireAuth,
  requireRole('STORE_MANAGER'),
  ordersController.listManagerOrders,
);
ordersRouter.patch(
  '/manager/orders/:orderId/status',
  requireAuth,
  requireRole('STORE_MANAGER'),
  ordersController.updateOrderStatus,
);

// Admin audited order-status override (decisions.md §6)
ordersRouter.patch(
  '/admin/orders/:orderId/status',
  requireAuth,
  requireRole('ADMIN'),
  ordersController.updateOrderStatus,
);

export default ordersRouter;
