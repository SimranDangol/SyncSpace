import { Router } from "express";
import { authRouter } from "./auth.routes.js";
import { healthRouter } from "./health.routes.js";
import { documentsRouter } from "./documents.routes.js";

export const apiRouter = Router();

apiRouter.use(authRouter);
apiRouter.use(documentsRouter);
apiRouter.use(healthRouter);
