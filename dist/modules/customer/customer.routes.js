import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.js';
import { customerController } from './customer.controller.js';
export const customerRouter = Router();
customerRouter.get('/customer/overview', requireAuth, requireRole('CUSTOMER'), customerController.getOverview);
export default customerRouter;
