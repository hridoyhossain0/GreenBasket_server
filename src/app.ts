import express, { type Express, type Request, type Response } from 'express';
import router from './route/index.ts';

const app: Express = express();


app.use('/api/v1', router)

export default app;