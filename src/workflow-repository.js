const fs = require("fs/promises");
const sql = require("mssql");

const {
  normalizeWorkflowRow,
  splitPipeSeparatedValues,
} = require("./normalize-workflow");

function createConfiguredError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.expose = true;
  return error;
}

function normalizeSeedPayload(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (Array.isArray(payload.t_workflow)) {
    return payload.t_workflow;
  }

  throw createConfiguredError(
    "Seed workflow file must contain an array or `t_workflow` property.",
    500,
  );
}

function normalizeSource(source, defaultSource) {
  if (source === "seed" || source === "database") {
    return source;
  }

  return defaultSource;
}

function normalizeWorkflowTargetId(value) {
  if (value === null || value === undefined) {
    return null;
  }

  const normalized = String(value).trim();
  return normalized === "" ? null : normalized;
}

function serializeNextWorkflow(ids) {
  return ids.join("|");
}

function isVisibleWorkflow(item) {
  return !item.isDeleted && item.isShow;
}

function createWorkflowRepository(config) {
  let poolPromise = null;

  function ensureDatabaseConfigured() {
    if (!config.database.configured) {
      throw createConfiguredError(
        "Database belum dikonfigurasi. Isi DB_SERVER dan DB_DATABASE terlebih dahulu.",
        400,
      );
    }
  }

  async function getPool() {
    ensureDatabaseConfigured();

    if (!poolPromise) {
      poolPromise = sql.connect(config.database);
    }

    return poolPromise;
  }

  async function readSeedRows() {
    const seedFile = await fs.readFile(config.seedFile, "utf8");
    const payload = JSON.parse(seedFile);

    return normalizeSeedPayload(payload)
      .map(normalizeWorkflowRow)
      .filter(isVisibleWorkflow);
  }

  async function readDatabaseRows() {
    const pool = await getPool();
    const result = await pool
      .request()
      .query(
        `SELECT * FROM ${config.workflowTable} WHERE ISNULL(is_deleted, 0) = 0 AND ISNULL(is_show, 0) = 1 ORDER BY id ASC`,
      );

    return result.recordset.map(normalizeWorkflowRow).filter(isVisibleWorkflow);
  }

  async function findWorkflowRowById(id) {
    const pool = await getPool();
    const result = await pool
      .request()
      .input("id", sql.Int, id)
      .query(`SELECT TOP 1 * FROM ${config.workflowTable} WHERE id = @id`);

    return result.recordset[0] ?? null;
  }

  async function findVisibleWorkflowByWorkflowId(workflowId) {
    const pool = await getPool();
    const result = await pool
      .request()
      .input("workflowId", workflowId)
      .query(
        `SELECT TOP 1 workflow_id FROM ${config.workflowTable} WHERE workflow_id = @workflowId AND ISNULL(is_deleted, 0) = 0 AND ISNULL(is_show, 0) = 1`,
      );

    return result.recordset[0] ?? null;
  }

  async function updateWorkflowNextTransition({
    sourceId,
    transitionIndex,
    expectedRawTargetId,
    nextTargetWorkflowId,
  }) {
    ensureDatabaseConfigured();

    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      throw createConfiguredError("`sourceId` harus berupa integer positif.", 400);
    }

    if (!Number.isInteger(transitionIndex) || transitionIndex < 0) {
      throw createConfiguredError(
        "`transitionIndex` harus berupa integer >= 0.",
        400,
      );
    }

    const normalizedExpectedTargetId =
      normalizeWorkflowTargetId(expectedRawTargetId);
    const normalizedNextTargetId =
      normalizeWorkflowTargetId(nextTargetWorkflowId);
    const currentRow = await findWorkflowRowById(sourceId);

    if (!currentRow) {
      throw createConfiguredError("Workflow sumber tidak ditemukan.", 404);
    }

    const sourceWorkflowId = normalizeWorkflowTargetId(currentRow.workflow_id);
    const currentNextWorkflowIds = splitPipeSeparatedValues(currentRow.next_workflow);
    const currentRawTargetId = currentNextWorkflowIds[transitionIndex] ?? null;
    const isAppendOperation =
      normalizedNextTargetId &&
      !currentRawTargetId &&
      !normalizedExpectedTargetId &&
      transitionIndex === currentNextWorkflowIds.length;

    if (!sourceWorkflowId) {
      throw createConfiguredError(
        "Workflow sumber tidak memiliki `workflow_id` yang valid.",
        409,
      );
    }

    if (!currentRawTargetId && !isAppendOperation) {
      throw createConfiguredError(
        "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
        409,
      );
    }

    if (
      normalizedExpectedTargetId &&
      currentRawTargetId !== normalizedExpectedTargetId
    ) {
      throw createConfiguredError(
        "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
        409,
      );
    }

    let nextWorkflowIds;

    if (normalizedNextTargetId) {
      if (normalizedNextTargetId === sourceWorkflowId) {
        throw createConfiguredError(
          "Workflow tidak bisa diarahkan ke dirinya sendiri.",
          400,
        );
      }

      const targetWorkflow = await findVisibleWorkflowByWorkflowId(
        normalizedNextTargetId,
      );
      if (!targetWorkflow) {
        throw createConfiguredError(
          "Workflow tujuan tidak ditemukan atau tidak ditampilkan.",
          404,
        );
      }

      if (isAppendOperation) {
        nextWorkflowIds = [...currentNextWorkflowIds, targetWorkflow.workflow_id];
      } else {
        if (!currentRawTargetId) {
          throw createConfiguredError(
            "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
            409,
          );
        }

        nextWorkflowIds = [...currentNextWorkflowIds];
        nextWorkflowIds[transitionIndex] = targetWorkflow.workflow_id;
      }
    } else {
      if (!currentRawTargetId) {
        throw createConfiguredError(
          "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
          409,
        );
      }

      nextWorkflowIds = currentNextWorkflowIds.filter(
        (_item, index) => index !== transitionIndex,
      );
    }

    const serializedNextWorkflow = serializeNextWorkflow(nextWorkflowIds);
    const pool = await getPool();

    await pool
      .request()
      .input("id", sql.Int, sourceId)
      .input("nextWorkflow", serializedNextWorkflow)
      .query(
        `UPDATE ${config.workflowTable} SET next_workflow = @nextWorkflow WHERE id = @id`,
      );

    const updatedRow = await findWorkflowRowById(sourceId);
    if (!updatedRow) {
      throw createConfiguredError(
        "Workflow sumber tidak ditemukan setelah update.",
        500,
      );
    }

    const updatedWorkflow = normalizeWorkflowRow(updatedRow);

    return {
      workflowId: sourceWorkflowId,
      nextWorkflow: updatedRow.next_workflow ?? "",
      nextWorkflowIds: updatedWorkflow.nextWorkflowIds,
      removedTargetId: normalizedNextTargetId ? null : currentRawTargetId,
      updatedTargetId: normalizedNextTargetId,
    };
  }

  async function getWorkflows(source) {
    const sourceMode = normalizeSource(source, config.defaultSource);
    const meta = {
      databaseConfigured: config.database.configured,
      warnings: [],
    };

    if (sourceMode === "seed") {
      const items = await readSeedRows();
      return {
        source: "seed",
        count: items.length,
        items,
        meta,
      };
    }

    if (sourceMode === "database") {
      const items = await readDatabaseRows();
      return {
        source: "database",
        count: items.length,
        items,
        meta,
      };
    }

    if (config.database.configured) {
      try {
        const items = await readDatabaseRows();
        return {
          source: "database",
          count: items.length,
          items,
          meta,
        };
      } catch (error) {
        if (!config.allowSeedFallback) {
          throw error;
        }

        meta.warnings.push(
          `Query database gagal, seed file digunakan sebagai fallback. ${error.message}`,
        );
      }
    } else {
      meta.warnings.push(
        "Database belum dikonfigurasi, seed file digunakan untuk visualisasi.",
      );
    }

    const items = await readSeedRows();
    return {
      source: "seed",
      count: items.length,
      items,
      meta,
    };
  }

  async function close() {
    if (!poolPromise) {
      return;
    }

    try {
      const pool = await poolPromise;
      await pool.close();
    } finally {
      poolPromise = null;
    }
  }

  return {
    getWorkflows,
    updateWorkflowNextTransition,
    close,
  };
}

module.exports = {
  createWorkflowRepository,
};
