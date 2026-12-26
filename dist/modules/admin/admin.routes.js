import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.js';
import { adminController } from './admin.controller.js';
export const adminRouter = Router();
adminRouter.get('/admin/overview', requireAuth, requireRole('ADMIN'), adminController.getOverview);
adminRouter.get('/admin/transactions', requireAuth, requireRole('ADMIN'), adminController.listTransactions);
adminRouter.get('/admin/store-managers', requireAuth, requireRole('ADMIN'), adminController.listStoreManagers);
adminRouter.patch('/admin/store-managers/:userId/status', requireAuth, requireRole('ADMIN'), adminController.updateStoreManagerStatus);
export default adminRouter;
