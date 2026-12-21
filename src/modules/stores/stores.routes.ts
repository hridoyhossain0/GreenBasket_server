
import { Router } from "express";
import storesController from './stores.controller.ts';


export const storesRouter = Router();

storesRouter.get('/stores', storesController.getAllStores)
storesRouter.post('/stores', storesController.postStores)