import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.js';
import { managerController } from './manager.controller.js';
export const managerRouter = Router();
managerRouter.get('/manager/overview', requireAuth, requireRole('STORE_MANAGER'), managerController.getOverview);
export default managerRouter;
