import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { cartsController } from './carts.controller.ts';

export const cartsRouter = Router();

// Customer-only marketplace cart
cartsRouter.use(requireAuth, requireRole('CUSTOMER'));

cartsRouter.get('/cart', cartsController.getCart);
cartsRouter.delete('/cart', cartsController.clearCart);
cartsRouter.post('/cart/items', cartsController.addItem);
cartsRouter.patch('/cart/items/:itemId', cartsController.updateItem);
cartsRouter.delete('/cart/items/:itemId', cartsController.removeItem);

export default cartsRouter;
