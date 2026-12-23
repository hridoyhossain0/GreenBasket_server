import express, { type Express, type Request, type Response } from 'express';
import router from './route/index.ts';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.ts';

const app: Express = express();

app.use(express.json());
// SSLCommerz browser callbacks may POST as application/x-www-form-urlencoded.
app.use(express.urlencoded({ extended: true }));

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ success: true, data: { status: 'ok' } });
});

app.use('/api/v1', router);
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
