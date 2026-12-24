import type { Request, Response } from 'express';
import { getAuthUserOrThrow } from '../../middlewares/auth.ts';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { sendSuccess } from '../../utils/http.ts';
import { managerService } from './manager.service.ts';

const getOverview = asyncHandler(async (req: Request, res: Response) => {
  const authUser = getAuthUserOrThrow(req);
  const overview = await managerService.getOverview(authUser);
  return sendSuccess(res, overview);
});

export const managerController = {
  getOverview,
};

export default managerController;
