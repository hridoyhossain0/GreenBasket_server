import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { productsService } from './products.service.ts';
import {
  parseCreateProductInput,
  parseListManagerProductsQuery,
  parseListProductsQuery,
  parseUpdateProductInput,
} from './products.validation.ts';

const requireAuthUser = (req: Request) => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};

const requireProductId = (req: Request): string => {
  const productId = req.params.productId;
  if (typeof productId !== 'string' || !productId) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'productId is required.', { field: 'productId' });
  }
  return productId;
};

const listProducts = asyncHandler(async (req: Request, res: Response) => {
  const query = parseListProductsQuery(req.query);
  const { items, meta } = await productsService.listPublicProducts(query);
  return sendSuccess(res, items, 200, meta);
});

const listFeaturedProducts = asyncHandler(async (_req: Request, res: Response) => {
  const products = await productsService.listFeaturedProducts();
  return sendSuccess(res, products);
});

const listOfferProducts = asyncHandler(async (_req: Request, res: Response) => {
  const products = await productsService.listOfferProducts();
  return sendSuccess(res, products);
});

const getProductDetails = asyncHandler(async (req: Request, res: Response) => {
  const product = await productsService.getProductDetails(requireProductId(req));
  return sendSuccess(res, product);
});

const listManagerProducts = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const query = parseListManagerProductsQuery(req.query);
  const { items, meta } = await productsService.listManagerProducts(authUser, query);
  return sendSuccess(res, items, 200, meta);
});

const createProduct = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseCreateProductInput(req.body);
  const product = await productsService.createProduct(authUser, input);
  return sendSuccess(res, product, 201);
});

const updateProduct = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const input = parseUpdateProductInput(req.body);
  const product = await productsService.updateProduct(authUser, requireProductId(req), input);
  return sendSuccess(res, product);
});

const archiveProduct = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const result = await productsService.archiveProduct(authUser, requireProductId(req));
  return sendSuccess(res, result);
});

export const productsController = {
  listProducts,
  listFeaturedProducts,
  listOfferProducts,
  getProductDetails,
  listManagerProducts,
  createProduct,
  updateProduct,
  archiveProduct,
};

export default productsController;
