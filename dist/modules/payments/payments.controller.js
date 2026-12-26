import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/apiError.js';
import { sendSuccess } from '../../utils/http.js';
import { paymentsService } from './payments.service.js';
import { parseIdempotencyKey, parseInitiatePaymentRequest, parsePaymentIdParam, parseSslcommerzCallbackPayload, } from './payments.validation.js';
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const requireAuthUser = (req) => {
    if (!req.authUser) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    return req.authUser;
};
const getCallbackSource = (req) => {
    // SSLCommerz may send browser redirects as GET query params and callbacks/IPN as POST urlencoded bodies.
    // Merge with body precedence; only object values are spread.
    const query = isRecord(req.query) ? req.query : {};
    const body = isRecord(req.body) ? req.body : {};
    return { ...query, ...body };
};
const initiateSslcommerzPayment = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const idempotencyKey = parseIdempotencyKey(req.header('Idempotency-Key'));
    const input = parseInitiatePaymentRequest(req.body);
    const result = await paymentsService.initiatePayment(authUser, input.orderId, idempotencyKey);
    return sendSuccess(res, result, 201);
});
const getPaymentStatus = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const paymentId = parsePaymentIdParam(req.params.paymentId);
    const result = await paymentsService.getPaymentStatus(authUser, paymentId);
    return sendSuccess(res, result);
});
const handleSslcommerzSuccess = async (req, res) => {
    const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
    const result = await paymentsService.handleBrowserCallback(payload, 'success');
    res.redirect(302, result.redirectUrl);
};
const handleSslcommerzFail = async (req, res) => {
    const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
    const result = await paymentsService.handleBrowserCallback(payload, 'fail');
    res.redirect(302, result.redirectUrl);
};
const handleSslcommerzCancel = async (req, res) => {
    const payload = parseSslcommerzCallbackPayload(getCallbackSource(req));
    const result = await paymentsService.handleBrowserCallback(payload, 'cancel');
    res.redirect(302, result.redirectUrl);
};
const handleSslcommerzIpn = async (req, res) => {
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
