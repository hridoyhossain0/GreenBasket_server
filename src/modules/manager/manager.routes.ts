import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { managerController } from './manager.controller.ts';

export const managerRouter = Router();

managerRouter.get(
  '/manager/overview',
  requireAuth,
  requireRole('STORE_MANAGER'),
  managerController.getOverview,
);

export default managerRouter;
