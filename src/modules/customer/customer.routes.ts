import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { customerController } from './customer.controller.ts';

export const customerRouter = Router();

customerRouter.get(
  '/customer/overview',
  requireAuth,
  requireRole('CUSTOMER'),
  customerController.getOverview,
);

export default customerRouter;
