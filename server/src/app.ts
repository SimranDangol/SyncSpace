import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./config.js";
import { ForbiddenError } from "./errors/AppError.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { requestContext } from "./middleware/requestContext.js";
import { apiRouter } from "./routes/index.js";

/**
 * Builds the Express application following the middleware pipeline:
 * security headers -> strict CORS -> body limit -> routes -> 404 -> central error handler.
 */
export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(requestContext);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser requests (e.g. curl, Render health checks) without an Origin header.
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new ForbiddenError("Origin not allowed by CORS", "CORS_FORBIDDEN"));
      },
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  app.use(apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
