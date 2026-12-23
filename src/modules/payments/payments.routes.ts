import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { paymentsController } from './payments.controller.ts';

export const paymentsRouter = Router();

// Customer initiates SSLCommerz session for an owned payable order.
paymentsRouter.post(
  '/payments/sslcommerz/initiate',
  requireAuth,
  requireRole('CUSTOMER'),
  paymentsController.initiateSslcommerzPayment,
);

// Authoritative payment status (owner customer or admin).
paymentsRouter.get(
  '/payments/:paymentId/status',
  requireAuth,
  paymentsController.getPaymentStatus,
);

// SSLCommerz browser redirect callbacks (GET/POST). No auth; server verifies before state changes.
paymentsRouter.get('/payments/sslcommerz/success', paymentsController.handleSslcommerzSuccess);
paymentsRouter.post('/payments/sslcommerz/success', paymentsController.handleSslcommerzSuccess);
paymentsRouter.get('/payments/sslcommerz/fail', paymentsController.handleSslcommerzFail);
paymentsRouter.post('/payments/sslcommerz/fail', paymentsController.handleSslcommerzFail);
paymentsRouter.get('/payments/sslcommerz/cancel', paymentsController.handleSslcommerzCancel);
paymentsRouter.post('/payments/sslcommerz/cancel', paymentsController.handleSslcommerzCancel);

// SSLCommerz server-to-server IPN (authoritative). No auth; server verifies before state changes.
paymentsRouter.post('/payments/sslcommerz/ipn', paymentsController.handleSslcommerzIpn);

export default paymentsRouter;
