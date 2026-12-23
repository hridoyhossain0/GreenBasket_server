import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { paymentsService } from './payments.service.ts';
import {
  parseIdempotencyKey,
  parseInitiatePaymentRequest,
  parsePaymentIdParam,
  parseSslcommerzCallbackPayload,
} from './payments.validation.ts';

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireAuthUser = (req: Request) => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};

const getCallbackSource = (req: Request): unknown => {
  // SSLCommerz may send browser redirects as GET query params and callbacks/IPN as POST urlencoded bodies.
  // Merge with body precedence; only object values are spread.
  const query = isRecord(req.query) ? req.query : {};
  const body = isRecord(req.body) ? req.body : {};
  return { ...query, ...body };
};

const initiateSslcommerzPayment = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const idempotencyKey = parseIdempotencyKey(req.header('Idempotency-Key'));
  const input = parseInitiatePaymentRequest(req.body);
  const result = await paymentsService.initiatePayment(authUser, input.orderId, idempotencyKey);
  return sendSuccess(res, result, 201);
});

const getPaymentStatus = asyncHandler(async (req: Request, res: Response) => {
  const authUser = requireAuthUser(req);
  const paymentId = parsePaymentIdParam(req.params.paymentId);
  const result = await paymentsService.getPaymentStatus(authUser, paymentId);
  return sendSuccess(res, result);
});

const handleSslcommerzSuccess = async (req: Request, res: Response): Promise<void> => {
  const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
  const result = await paymentsService.handleBrowserCallback(payload, 'success');
  res.redirect(302, result.redirectUrl);
};

const handleSslcommerzFail = async (req: Request, res: Response): Promise<void> => {
  const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
  const result = await paymentsService.handleBrowserCallback(payload, 'fail');
  res.redirect(302, result.redirectUrl);
};

const handleSslcommerzCancel = async (req: Request, res: Response): Promise<void> => {
  const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
  const result = await paymentsService.handleBrowserCallback(payload, 'cancel');
  res.redirect(302, result.redirectUrl);
};

const handleSslcommerzIpn = async (req: Request, res: Response): Promise<void> => {
  const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
  const result = await paymentsService.handleIpn(payload);
  res.status(200).json(result);
};

export const paymentsController = {
  initiateSslcommerzPayment,
  getPaymentStatus,
  handleSslcommerzSuccess,
  handleSslcommerzFail,
  handleSslcommerzCancel,
  handleSslcommerzIpn,
};

export default paymentsController;
