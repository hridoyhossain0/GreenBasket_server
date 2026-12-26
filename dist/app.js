import cors from 'cors';
import express from 'express';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { ObjectId } from 'mongodb';
import { auth } from './config/auth.js';
import { BETTER_AUTH_TRUSTED_ORIGINS, BETTER_AUTH_USER_COLLECTION } from './config/env.js';
import db from './config/db.js';
import router from './route/index.js';
import { mediaRouter } from './modules/uploads/uploads.routes.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
const app = express();
app.use(cors({
    origin: (origin, callback) => {
        // Allow non-browser/server-to-server calls with no Origin header.
        if (!origin) {
            callback(null, true);
            return;
        }
        if (BETTER_AUTH_TRUSTED_ORIGINS().includes(origin)) {
            callback(null, true);
            return;
        }
        callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
}));
// Deny token issuance / session reads for deactivated or suspended accounts, including existing sessions.
app.use('/api/auth', async (req, res, next) => {
    if (req.path !== '/token' && req.path !== '/get-session') {
        next();
        return;
    }
    try {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        if (!session || !ObjectId.isValid(session.user.id)) {
            next();
            return;
        }
        const user = await db
            .collection(BETTER_AUTH_USER_COLLECTION())
            .findOne({ _id: new ObjectId(session.user.id) }, { projection: { status: 1 } });
        if (!user || user.status !== 'ACTIVE') {
            res.status(403).json({
                success: false,
                error: {
                    code: 'ACCOUNT_INACTIVE',
                    message: 'This account is inactive.',
                },
            });
            return;
        }
        next();
    }
    catch (error) {
        next(error);
    }
});
// Better Auth handler must be mounted before express.json() (per Better Auth Express integration docs).
app.all('/api/auth/*splat', toNodeHandler(auth));
app.use(express.json());
// SSLCommerz browser callbacks may POST as application/x-www-form-urlencoded.
app.use(express.urlencoded({ extended: true }));
app.get('/health', (_req, res) => {
    res.status(200).json({ success: true, data: { status: 'ok' } });
});
// Local-disk media route (public read; validated writes only via /api/v1/uploads/product-image).
app.use('/media', mediaRouter);
app.use('/api/v1', router);
app.use(notFoundHandler);
app.use(errorHandler);
export default app;
