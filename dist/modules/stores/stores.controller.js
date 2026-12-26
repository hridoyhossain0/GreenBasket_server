import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/apiError.js';
import { sendSuccess } from '../../utils/http.js';
import { parseAssignStoreManagerInput, parseCreateStoreInput, parseUpdateStoreInput, } from './stores.validation.js';
import { storesService } from './stores.service.js';
const listPublicStores = asyncHandler(async (_req, res) => {
    const stores = await storesService.listPublicStores();
    return sendSuccess(res, stores);
});
const createStore = asyncHandler(async (req, res) => {
    const input = parseCreateStoreInput(req.body);
    const store = await storesService.createStore(input);
    return sendSuccess(res, { store }, 201);
});
const listAdminStores = asyncHandler(async (_req, res) => {
    const stores = await storesService.listAdminStores();
    return sendSuccess(res, stores);
});
const getAdminStoreById = asyncHandler(async (req, res) => {
    const storeId = req.params.storeId;
    if (typeof storeId !== 'string' || !storeId) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'storeId is required.', { field: 'storeId' });
    }
    const store = await storesService.getStoreById(storeId);
    return sendSuccess(res, { store });
});
const updateStore = asyncHandler(async (req, res) => {
    const storeId = req.params.storeId;
    if (typeof storeId !== 'string' || !storeId) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'storeId is required.', { field: 'storeId' });
    }
    const input = parseUpdateStoreInput(req.body);
    const store = await storesService.updateStore(storeId, input);
    return sendSuccess(res, { store });
});
const assignStoreManager = asyncHandler(async (req, res) => {
    const storeId = req.params.storeId;
    if (typeof storeId !== 'string' || !storeId) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'storeId is required.', { field: 'storeId' });
    }
    const input = parseAssignStoreManagerInput(req.body);
    const store = await storesService.assignStoreManager(storeId, input);
    return sendSuccess(res, { store });
});
const getManagerStore = asyncHandler(async (req, res) => {
    const authUser = req.authUser;
    if (!authUser) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const store = await storesService.getStoreForManager(authUser.id, authUser.assignedStoreId);
    return sendSuccess(res, { store });
});
export const storesController = {
    listPublicStores,
    createStore,
    listAdminStores,
    getAdminStoreById,
    updateStore,
    assignStoreManager,
    getManagerStore,
};
export default storesController;
