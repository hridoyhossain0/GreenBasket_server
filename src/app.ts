import { connectToMongoDB } from './config/db.ts';
import 'dotenv/config'
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { ObjectId } from 'mongodb';
import { auth } from './config/auth.ts';
import { BETTER_AUTH_TRUSTED_ORIGINS, BETTER_AUTH_USER_COLLECTION } from './config/env.ts';
import db from './config/db.ts';
import router from './route/index.ts';
import { mediaRouter } from './modules/uploads/uploads.routes.ts';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.ts';

const app: Express = express();

app.use(
  cors({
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
  }),
);

let mongoReady: Promise<unknown> | null = null;
app.use(async (_req, _res, next) => {
  try {
    mongoReady ??= connectToMongoDB();
    await mongoReady;
    next();
  } catch (err) {
    mongoReady = null;
    next(err);
  }
});

// Deny token issuance / session reads for deactivated or suspended accounts, including existing sessions.
app.use('/api/auth', async (req: Request, res: Response, next) => {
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
      .collection<{ status?: unknown }>(BETTER_AUTH_USER_COLLECTION())
      .findOne(
        { _id: new ObjectId(session.user.id) },
        { projection: { status: 1 } },
      );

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
  } catch (error) {
    next(error);
  }
});

// Better Auth handler must be mounted before express.json() (per Better Auth Express integration docs).
app.all('/api/auth/*splat', toNodeHandler(auth));

app.use(express.json());
// SSLCommerz browser callbacks may POST as application/x-www-form-urlencoded.
app.use(express.urlencoded({ extended: true }));

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ success: true, data: { status: 'ok' } });
});

// Local-disk media route (public read; validated writes only via /api/v1/uploads/product-image).
app.use('/media', mediaRouter);

app.use('/api/v1', router);
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
