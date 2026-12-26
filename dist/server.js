import app from './app.js';
import { connectToMongoDB, disconnectFromMongoDB } from './config/db.js';
import { ensureCartIndexes } from './modules/carts/carts.model.js';
import { ensureCategoryIndexes } from './modules/categories/categories.model.js';
import { ensureCheckoutIdempotencyIndexes } from './modules/checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.js';
import { ensureOrderIndexes } from './modules/orders/orders.model.js';
import { ensurePaymentIndexes } from './modules/payments/payments.model.js';
import { ensureProductIndexes } from './modules/products/products.model.js';
import { ensureStoreIndexes } from './modules/stores/stores.model.js';
import { ensureUserIndexes } from './modules/users/users.service.js';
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
    const shutdown = async (signal) => {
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
    }
    finally {
        process.exit(1);
    }
});
