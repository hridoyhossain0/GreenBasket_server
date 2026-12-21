import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { storesController } from './stores.controller.ts';

export const storesRouter = Router();

// Public marketplace
storesRouter.get('/stores', storesController.listPublicStores);

// Admin store management (operational prerequisites / admin-only)
storesRouter.get('/admin/stores', requireAuth, requireRole('ADMIN'), storesController.listAdminStores);
storesRouter.post('/admin/stores', requireAuth, requireRole('ADMIN'), storesController.createStore);
storesRouter.get('/admin/stores/:storeId', requireAuth, requireRole('ADMIN'), storesController.getAdminStoreById);
storesRouter.patch('/admin/stores/:storeId', requireAuth, requireRole('ADMIN'), storesController.updateStore);
storesRouter.patch(
  '/admin/stores/:storeId/manager',
  requireAuth,
  requireRole('ADMIN'),
  storesController.assignStoreManager,
);

// Store manager
storesRouter.get('/manager/store', requireAuth, requireRole('STORE_MANAGER'), storesController.getManagerStore);

export default storesRouter;
