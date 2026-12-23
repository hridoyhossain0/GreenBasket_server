import test from 'node:test';
import assert from 'node:assert/strict';
import './testEnv.ts';
import express from 'express';
import { paymentsRouter } from '../payments.routes.ts';
import { errorHandler } from '../../../middlewares/errorHandler.ts';

const makeApp = () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/v1', paymentsRouter);
  app.use(errorHandler);
  return app;
};

const listen = (app: express.Express) => new Promise<import('http').Server>((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});

const customerHeaders = {
  'content-type': 'application/json',
  'x-user-id': '507f1f77bcf86cd799439011',
  'x-user-role': 'CUSTOMER',
};
const adminHeaders = { ...customerHeaders, 'x-user-role': 'ADMIN' };

test('initiate route requires auth', async () => {
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally {
    server.close();
  }
});

test('initiate route rejects non-customer role', async () => {
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST', headers: { ...adminHeaders, 'idempotency-key': 'idem-key-12345' }, body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'FORBIDDEN');
  } finally {
    server.close();
  }
});

test('initiate route requires Idempotency-Key when authenticated customer', async () => {
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST', headers: customerHeaders, body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 400);
    assert.equal(body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  } finally {
    server.close();
  }
});

test('status route requires auth', async () => {
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/507f1f77bcf86cd799439011/status`);
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally {
    server.close();
  }
});
