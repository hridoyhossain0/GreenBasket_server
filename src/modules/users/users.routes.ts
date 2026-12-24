import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.ts';
import { usersController } from './users.controller.ts';

export const usersRouter = Router();

usersRouter.get('/users/me', requireAuth, usersController.getMe);
usersRouter.patch('/users/me', requireAuth, usersController.updateMe);

export default usersRouter;
