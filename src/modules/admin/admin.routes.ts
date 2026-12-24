import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { adminController } from './admin.controller.ts';

export const adminRouter = Router();

adminRouter.get(
  '/admin/overview',
  requireAuth,
  requireRole('ADMIN'),
  adminController.getOverview,
);

export default adminRouter;
