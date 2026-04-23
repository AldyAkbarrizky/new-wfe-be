const { createApp } = require("./src/app");
const { createConfig } = require("./src/config");
const { loadEnvFile } = require("./src/load-env");
const { createWorkflowRepository } = require("./src/workflow-repository");

loadEnvFile(process.cwd());

const config = createConfig(process.env);
const repository = createWorkflowRepository(config);
const app = createApp({ config, repository });

const server = app.listen(config.port, () => {
  console.log(
    `Workflow API listening on http://localhost:${config.port} using ${config.defaultSource} source mode.`,
  );
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down workflow API.`);

  server.close(async () => {
    await repository.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
