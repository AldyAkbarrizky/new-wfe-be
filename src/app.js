const cors = require("cors");
const express = require("express");

function createApp({ config, repository }) {
  const app = express();

  app.use(
    cors({
      origin: config.corsOrigin,
    }),
  );
  app.use(express.json());

  app.get("/health", (_request, response) => {
    response.json({
      status: "ok",
      sourceMode: config.defaultSource,
      databaseConfigured: config.database.configured,
    });
  });

  app.get("/api/workflows", async (request, response, next) => {
    try {
      const payload = await repository.getWorkflows(request.query.source);

      response.json({
        ...payload,
        fetchedAt: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch("/api/workflows/:id/next-workflow", async (request, response, next) => {
    try {
      const payload = await repository.updateWorkflowTransition({
        sourceId: Number(request.params.id),
        relationKind: "nextWorkflow",
        transitionIndex: request.body?.transitionIndex,
        expectedRawTargetId: request.body?.expectedRawTargetId,
        nextTargetWorkflowId: request.body?.nextTargetWorkflowId ?? null,
      });

      response.json({
        ...payload,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch("/api/workflows/:id/transition", async (request, response, next) => {
    try {
      const payload = await repository.updateWorkflowTransition({
        sourceId: Number(request.params.id),
        relationKind: request.body?.relationKind,
        transitionIndex: request.body?.transitionIndex,
        expectedRawTargetId: request.body?.expectedRawTargetId,
        nextTargetWorkflowId: request.body?.nextTargetWorkflowId ?? null,
        nextRelationKind: request.body?.nextRelationKind ?? null,
      });

      response.json({
        ...payload,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch("/api/workflows/:id/position", async (request, response, next) => {
    try {
      const payload = await repository.updateWorkflowPosition({
        sourceId: Number(request.params.id),
        posX: request.body?.posX,
        posY: request.body?.posY,
      });

      response.json({
        ...payload,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.use((error, _request, response, _next) => {
    const statusCode = error.statusCode || 500;

    console.error(error);
    response.status(statusCode).json({
      message:
        statusCode >= 500 && !error.expose
          ? "Failed to load workflow data."
          : error.message,
      detail: process.env.NODE_ENV === "development" ? error.stack : undefined,
    });
  });

  return app;
}

module.exports = {
  createApp,
};
