import app from './app.ts';
import 'dotenv/config'
import { connectToMongoDB, disconnectFromMongoDB } from './config/db.ts';
import { ensureCartIndexes } from './modules/carts/carts.model.ts';
import { ensureCategoryIndexes } from './modules/categories/categories.model.ts';
import { ensureCheckoutIdempotencyIndexes } from './modules/checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.ts';
import { ensureOrderIndexes } from './modules/orders/orders.model.ts';
import { ensurePaymentIndexes } from './modules/payments/payments.model.ts';
import { ensureProductIndexes } from './modules/products/products.model.ts';
import { ensureStoreIndexes } from './modules/stores/stores.model.ts';
import { ensureUserIndexes } from './modules/users/users.service.ts';

const port = Number(process.env.PORT || 3000);

async function bootstrap() {
  await connectToMongoDB();
  await ensureUserIndexes();
  await ensureStoreIndexes();
  await ensureCategoryIndexes();
  await ensureProductIndexes();
  await ensureCartIndexes();
  await ensureCheckoutIdempotencyIndexes();
  await ensureOrderIndexes();
  await ensurePaymentIndexes();

  const server = app.listen(port, () => {
    console.log(`GreenBasket API listening on port ${port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`${signal} received. Shutting down...`);
    server.close(async () => {
      await disconnectFromMongoDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch(async (error) => {
  console.error('Failed to start server:', error);
  try {
    await disconnectFromMongoDB();
  } finally {
    process.exit(1);
  }
});
