import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { parsePageAndLimit } from '../products/products.validation.ts';
import { ordersService } from './orders.service.ts';
import {
  parseCheckoutOrderRequest,
  parseCheckoutQuoteRequest,
  parseListManagerOrdersQuery,
  parseOrderIdParam,
  parseOrderStatusUpdateRequest,
} from './orders.validation.ts';
import { parseIdempotencyKey } from '../checkoutIdempotencyKeys/checkoutIdempotencyKeys.validation.ts';

const requireAuthUser = (req: Request) => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};

const getCheckoutQuote = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseCheckoutQuoteRequest(req.body);
  const quote = await ordersService.getCheckoutQuote(authUser.id, input);
  return sendSuccess(res, quote);
});

const createCheckoutOrder = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const idempotencyKey = parseIdempotencyKey(req.header('Idempotency-Key'));
  const input = parseCheckoutOrderRequest(req.body);
  const result = await ordersService.createOrderFromCart(authUser, input, idempotencyKey);
  return sendSuccess(res, result, 201);
});

const listMyOrders = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const { page, limit } = parsePageAndLimit(req.query);
  const { items, meta } = await ordersService.listCustomerOrders(authUser, page, limit);
  return sendSuccess(res, items, 200, meta);
});

const getOrderDetails = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const order = await ordersService.getOrderForActor(authUser, parseOrderIdParam(req.params.orderId));
  return sendSuccess(res, order);
});

const cancelMyOrder = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const order = await ordersService.cancelOrderByCustomer(authUser, parseOrderIdParam(req.params.orderId));
  return sendSuccess(res, order);
});

const listManagerOrders = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const { status, page, limit } = parseListManagerOrdersQuery(req.query);
  const { items, meta } = await ordersService.listManagerOrders(authUser, status, page, limit);
  return sendSuccess(res, items, 200, meta);
});

const updateOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseOrderStatusUpdateRequest(req.body);
  const order = await ordersService.transitionOrderStatus(
    authUser,
    parseOrderIdParam(req.params.orderId),
    input,
  );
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
