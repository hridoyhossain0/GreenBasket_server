import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { productsController } from './products.controller.ts';

export const productsRouter = Router();

// Public marketplace (static paths before :productId)
productsRouter.get('/products', productsController.listProducts);
productsRouter.get('/products/featured', productsController.listFeaturedProducts);
productsRouter.get('/products/offers', productsController.listOfferProducts);
productsRouter.get('/products/:productId', requireAuth, productsController.getProductDetails);

// Store Manager
productsRouter.get(
  '/manager/products',
  requireAuth,
  requireRole('STORE_MANAGER'),
  productsController.listManagerProducts,
);
productsRouter.post(
  '/manager/products',
  requireAuth,
  requireRole('STORE_MANAGER'),
  productsController.createProduct,
);
productsRouter.patch(
  '/manager/products/:productId',
  requireAuth,
  requireRole('STORE_MANAGER'),
  productsController.updateProduct,
);
productsRouter.delete(
  '/manager/products/:productId',
  requireAuth,
  requireRole('STORE_MANAGER'),
  productsController.archiveProduct,
);

export default productsRouter;
