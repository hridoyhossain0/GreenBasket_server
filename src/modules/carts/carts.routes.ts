import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { cartsController } from './carts.controller.ts';

export const cartsRouter = Router();

// Customer-only marketplace cart
const customerOnly = [requireAuth, requireRole('CUSTOMER')] as const;

cartsRouter.get('/cart', ...customerOnly, cartsController.getCart);
cartsRouter.delete('/cart', ...customerOnly, cartsController.clearCart);
cartsRouter.post('/cart/items', ...customerOnly, cartsController.addItem);
cartsRouter.patch('/cart/items/:itemId', ...customerOnly, cartsController.updateItem);
cartsRouter.delete('/cart/items/:itemId', ...customerOnly, cartsController.removeItem);

export default cartsRouter;
