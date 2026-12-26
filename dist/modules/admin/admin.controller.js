import { getAuthUserOrThrow } from '../../middlewares/auth.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/http.js';
import { parseAdminTransactionsQuery } from './admin.validation.js';
import { parseUserIdParam, parseAccountStatusUpdateRequest, } from '../users/users.validation.js';
import { usersService } from '../users/users.service.js';
import { adminService } from './admin.service.js';
const getOverview = asyncHandler(async (_req, res) => {
    const overview = await adminService.getOverview();
    return sendSuccess(res, overview);
});
const listStoreManagers = asyncHandler(async (_req, res) => {
    getAuthUserOrThrow(_req);
    const managers = await usersService.listStoreManagers();
    return sendSuccess(res, managers);
});
const updateStoreManagerStatus = asyncHandler(async (req, res) => {
    const actor = getAuthUserOrThrow(req);
    const userId = parseUserIdParam(req.params.userId);
    const input = parseAccountStatusUpdateRequest(req.body);
    const manager = await usersService.updateStoreManagerStatus(actor, userId, input.status);
    return sendSuccess(res, manager);
});
const listTransactions = asyncHandler(async (req, res) => {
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
