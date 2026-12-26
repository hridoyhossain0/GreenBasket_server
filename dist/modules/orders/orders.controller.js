import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/apiError.js';
import { sendSuccess } from '../../utils/http.js';
import { ordersService } from './orders.service.js';
import { parseCheckoutOrderRequest, parseCheckoutQuoteRequest, parseListCustomerOrdersQuery, parseListManagerOrdersQuery, parseOrderIdParam, parseOrderStatusUpdateRequest, } from './orders.validation.js';
import { parseIdempotencyKey } from '../checkoutIdempotencyKeys/checkoutIdempotencyKeys.validation.js';
const requireAuthUser = (req) => {
    if (!req.authUser) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    return req.authUser;
};
const getCheckoutQuote = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const input = parseCheckoutQuoteRequest(req.body);
    const quote = await ordersService.getCheckoutQuote(authUser.id, input);
    return sendSuccess(res, quote);
});
const createCheckoutOrder = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const idempotencyKey = parseIdempotencyKey(req.header('Idempotency-Key'));
    const input = parseCheckoutOrderRequest(req.body);
    const result = await ordersService.createOrderFromCart(authUser, input, idempotencyKey);
    return sendSuccess(res, result, 201);
});
const listMyOrders = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const { status, page, limit } = parseListCustomerOrdersQuery(req.query);
    const { items, meta } = await ordersService.listCustomerOrders(authUser, status, page, limit);
    return sendSuccess(res, items, 200, meta);
});
const getOrderDetails = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const order = await ordersService.getOrderForActor(authUser, parseOrderIdParam(req.params.orderId));
    return sendSuccess(res, order);
});
const cancelMyOrder = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const order = await ordersService.cancelOrderByCustomer(authUser, parseOrderIdParam(req.params.orderId));
    return sendSuccess(res, order);
});
const listManagerOrders = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const { status, page, limit } = parseListManagerOrdersQuery(req.query);
    const { items, meta } = await ordersService.listManagerOrders(authUser, status, page, limit);
    return sendSuccess(res, items, 200, meta);
});
const updateOrderStatus = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const input = parseOrderStatusUpdateRequest(req.body);
    const order = await ordersService.transitionOrderStatus(authUser, parseOrderIdParam(req.params.orderId), input);
    return sendSuccess(res, order);
});
export const ordersController = {
    getCheckoutQuote,
    createCheckoutOrder,
    listMyOrders,
    getOrderDetails,
    cancelMyOrder,
    listManagerOrders,
    updateOrderStatus,
};
export default ordersController;
