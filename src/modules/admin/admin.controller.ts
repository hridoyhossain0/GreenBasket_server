import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { sendSuccess } from '../../utils/http.ts';
import { adminService } from './admin.service.ts';

const getOverview = asyncHandler(async (_req: Request, res: Response) => {
  const overview = await adminService.getOverview();
  return sendSuccess(res, overview);
});

export const adminController = {
  getOverview,
};

export default adminController;
