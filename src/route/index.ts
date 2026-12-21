import { Router } from "express";
import { storesRouter } from "../modules/stores/stores.routes.ts";

const router = Router();

router.use('/', storesRouter)



export default router;