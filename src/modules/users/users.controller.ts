import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { usersService } from './users.service.ts';
import { parseUpdateProfileInput } from './users.validation.ts';

const requireAuthUser = (req: Request) => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};

const getMe = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const user = await usersService.getMe(authUser);
  return sendSuccess(res, user);
});

const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseUpdateProfileInput(req.body);
  const user = await usersService.updateMe(authUser, input);
  return sendSuccess(res, user);
});

export const usersController = {
  getMe,
  updateMe,
};
