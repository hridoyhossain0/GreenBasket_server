import type { Request, Response } from 'express';
import { getAuthUserOrThrow } from '../../middlewares/auth.ts';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { sendSuccess } from '../../utils/http.ts';
import { parseAdminTransactionsQuery } from './admin.validation.ts';
import {
  parseUserIdParam,
  parseAccountStatusUpdateRequest,
} from '../users/users.validation.ts';
import { usersService } from '../users/users.service.ts';
import { adminService } from './admin.service.ts';

const getOverview = asyncHandler(async (_req: Request, res: Response) => {
  const overview = await adminService.getOverview();
  return sendSuccess(res, overview);
});

const listStoreManagers = asyncHandler(async (_req: Request, res: Response) => {
  getAuthUserOrThrow(_req);
  const managers = await usersService.listStoreManagers();
  return sendSuccess(res, managers);
});

const updateStoreManagerStatus = asyncHandler(async (req: Request, res: Response) => {
  const actor = getAuthUserOrThrow(req);
  const userId = parseUserIdParam(req.params.userId);
  const input = parseAccountStatusUpdateRequest(req.body);
  const manager = await usersService.updateStoreManagerStatus(actor, userId, input.status);
  return sendSuccess(res, manager);
});

const listTransactions = asyncHandler(async (req: Request, res: Response) => {
  getAuthUserOrThrow(req);
  const parsed = parseAdminTransactionsQuery(req.query);
  const { transactions, meta } = await adminService.listTransactions(parsed);
  return sendSuccess(res, transactions, 200, meta);
});

export const adminController = {
  getOverview,
  listStoreManagers,
  updateStoreManagerStatus,
  listTransactions,
};

export default adminController;
