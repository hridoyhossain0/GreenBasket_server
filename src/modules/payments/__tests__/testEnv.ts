/**
 * Test env bootstrap. Must be imported before app/db modules.
 * Uses isolated test DB name; never touches production credentials.
 */
import { randomUUID } from 'node:crypto';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGODB_URI =
  process.env.MONGODB_URI_TEST ||
  process.env.MONGODB_URI ||
  'mongodb://127.0.0.1:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME =
  process.env.MONGODB_DB_NAME_TEST || `greenbasket_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
process.env.BETTER_AUTH_USER_COLLECTION = process.env.BETTER_AUTH_USER_COLLECTION || 'user';

// Safe dummy SSLCommerz sandbox config (never real credentials).
process.env.SSLCOMMERZ_STORE_ID = process.env.SSLCOMMERZ_STORE_ID || 'testbox';
process.env.SSLCOMMERZ_STORE_PASSWORD = process.env.SSLCOMMERZ_STORE_PASSWORD || 'testbox@ssl';
process.env.SSLCOMMERZ_IS_LIVE = 'false';
process.env.API_PUBLIC_BASE_URL = process.env.API_PUBLIC_BASE_URL || 'https://api.greenbasket.test/api/v1';
process.env.CLIENT_BASE_URL = process.env.CLIENT_BASE_URL || 'https://greenbasket.test';

export const TEST_DB_NAME = process.env.MONGODB_DB_NAME!;
