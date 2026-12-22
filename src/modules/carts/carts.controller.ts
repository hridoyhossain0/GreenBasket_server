import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { cartsService } from './carts.service.ts';
import {
  parseAddCartItemInput,
  parseCartItemIdParam,
  parseUpdateCartItemInput,
} from './carts.validation.ts';

const requireAuthUser = (req: Request) => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};

const getCart = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const cart = await cartsService.getCart(authUser.id);
  return sendSuccess(res, cart);
});

const addItem = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseAddCartItemInput(req.body);
  const cart = await cartsService.addItem(authUser.id, input);
  return sendSuccess(res, cart);
});

const updateItem = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseUpdateCartItemInput(req.body);
  const cart = await cartsService.updateItemQuantity(
    authUser.id,
    parseCartItemIdParam(req.params.itemId),
    input,
  );
  return sendSuccess(res, cart);
});

const removeItem = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const cart = await cartsService.removeItem(authUser.id, parseCartItemIdParam(req.params.itemId));
  return sendSuccess(res, cart);
});

const clearCart = asyncHandler(async (req: Request, res: Response) => {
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
