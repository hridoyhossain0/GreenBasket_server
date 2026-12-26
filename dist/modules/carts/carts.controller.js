import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/apiError.js';
import { sendSuccess } from '../../utils/http.js';
import { cartsService } from './carts.service.js';
import { parseAddCartItemInput, parseCartItemIdParam, parseUpdateCartItemInput, } from './carts.validation.js';
const requireAuthUser = (req) => {
    if (!req.authUser) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    return req.authUser;
};
const getCart = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const cart = await cartsService.getCart(authUser.id);
    return sendSuccess(res, cart);
});
const addItem = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const input = parseAddCartItemInput(req.body);
    const cart = await cartsService.addItem(authUser.id, input);
    return sendSuccess(res, cart);
});
const updateItem = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const input = parseUpdateCartItemInput(req.body);
    const cart = await cartsService.updateItemQuantity(authUser.id, parseCartItemIdParam(req.params.itemId), input);
    return sendSuccess(res, cart);
});
const removeItem = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const cart = await cartsService.removeItem(authUser.id, parseCartItemIdParam(req.params.itemId));
    return sendSuccess(res, cart);
});
const clearCart = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    await cartsService.clearCart(authUser.id);
    const cart = await cartsService.getCart(authUser.id);
    return sendSuccess(res, cart);
});
export const cartsController = {
    getCart,
    addItem,
    updateItem,
    removeItem,
    clearCart,
};
export default cartsController;
