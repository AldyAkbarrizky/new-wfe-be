const path = require("path");

function parseBoolean(value, fallback) {
  if (value === undefined) {
    return fallback;
  }

  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return fallback;
}

function parseNumber(value, fallback) {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseCorsOrigin(value) {
  if (!value || value === "*") {
    return true;
  }

  const origins = value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return origins.length === 1 ? origins[0] : origins;
}

function createConfig(env) {
  const defaultSource =
    env.WORKFLOW_SOURCE === "database"
      ? "database"
      : env.WORKFLOW_SOURCE === "seed"
        ? "seed"
        : "auto";

  const database = {
    configured: Boolean(env.DB_SERVER && env.DB_DATABASE),
    user: env.DB_USER || undefined,
    password: env.DB_PASSWORD || undefined,
    server: env.DB_SERVER || "",
    database: env.DB_DATABASE || "",
    port: parseNumber(env.DB_PORT, 1433),
    pool: {
      max: parseNumber(env.DB_POOL_MAX, 10),
      min: 0,
      idleTimeoutMillis: 30000,
    },
    options: {
      encrypt: parseBoolean(env.DB_ENCRYPT, false),
      trustServerCertificate: parseBoolean(
        env.DB_TRUST_SERVER_CERTIFICATE,
        true,
      ),
      instanceName: env.DB_INSTANCE || undefined,
    },
  };

  return {
    port: parseNumber(env.PORT, 3001),
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
    allowSeedFallback: parseBoolean(env.ALLOW_SEED_FALLBACK, false),
    defaultSource,
    workflowTable:
      env.WORKFLOW_TABLE || "[new_los_wfe].[processor_service].[t_workflow]",
    seedFile:
      env.WORKFLOW_SEED_FILE ||
      path.join(process.cwd(), "src", "seed-data", "t_workflow.seed.json"),
    database,
  };
}

module.exports = {
  createConfig,
};
