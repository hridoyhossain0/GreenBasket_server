import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.js';
import { usersController } from './users.controller.js';
export const usersRouter = Router();
usersRouter.get('/users/me', requireAuth, usersController.getMe);
usersRouter.patch('/users/me', requireAuth, usersController.updateMe);
export default usersRouter;
