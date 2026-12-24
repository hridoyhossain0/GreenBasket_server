import type { Request, Response } from 'express';
import { getAuthUserOrThrow } from '../../middlewares/auth.ts';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { sendSuccess } from '../../utils/http.ts';
import { customerService } from './customer.service.ts';

const getOverview = asyncHandler(async (req: Request, res: Response) => {
  const authUser = getAuthUserOrThrow(req);
  const overview = await customerService.getOverview(authUser);
  return sendSuccess(res, overview);
});

export const customerController = {
  getOverview,
};

export default customerController;
