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

function normalizePositionValue(value, fieldName) {
  if (value === null || value === undefined || value === "") {
    throw createConfiguredError(`\`${fieldName}\` wajib diisi.`, 400);
  }

  const normalized = Number(value);
  if (!Number.isFinite(normalized)) {
    throw createConfiguredError(`\`${fieldName}\` harus berupa angka.`, 400);
  }

  return normalized;
}

function serializePipeSeparatedValues(ids) {
  return ids.join("|");
}

function normalizeRelationKind(value) {
  if (value === "nextWorkflow" || value === "nextSequential") {
    return value;
  }

  return null;
}

function getRelationColumnName(relationKind) {
  if (relationKind === "nextWorkflow") {
    return "next_workflow";
  }

  if (relationKind === "nextSequential") {
    return "next_sequential";
  }

  return null;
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
      poolPromise = sql.connect(config.database).catch((error) => {
        poolPromise = null;
        throw error;
      });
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

  async function updateWorkflowTransition({
    sourceId,
    relationKind,
    transitionIndex,
    expectedRawTargetId,
    nextTargetWorkflowId,
    nextRelationKind,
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

    const normalizedRelationKind = normalizeRelationKind(relationKind);
    if (!normalizedRelationKind) {
      throw createConfiguredError(
        "`relationKind` harus bernilai `nextWorkflow` atau `nextSequential`.",
        400,
      );
    }

    const normalizedNextRelationKind = nextRelationKind
      ? normalizeRelationKind(nextRelationKind)
      : null;
    if (nextRelationKind && !normalizedNextRelationKind) {
      throw createConfiguredError(
        "`nextRelationKind` harus bernilai `nextWorkflow` atau `nextSequential`.",
        400,
      );
    }

    const sourceColumn = getRelationColumnName(normalizedRelationKind);
    const destinationColumn = getRelationColumnName(
      normalizedNextRelationKind ?? normalizedRelationKind,
    );

    if (!sourceColumn || !destinationColumn) {
      throw createConfiguredError("Kolom relasi workflow tidak valid.", 400);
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
    const currentSourceIds = splitPipeSeparatedValues(currentRow[sourceColumn]);
    const currentDestinationIds =
      sourceColumn === destinationColumn
        ? currentSourceIds
        : splitPipeSeparatedValues(currentRow[destinationColumn]);
    const currentRawTargetId = currentSourceIds[transitionIndex] ?? null;
    const isAppendOperation =
      normalizedNextTargetId &&
      !currentRawTargetId &&
      !normalizedExpectedTargetId &&
      normalizedRelationKind === "nextWorkflow" &&
      sourceColumn === destinationColumn &&
      transitionIndex === currentSourceIds.length;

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

    let nextSourceIds = [...currentSourceIds];
    let nextDestinationIds = [...currentDestinationIds];
    let effectiveUpdatedTargetId = normalizedNextTargetId;

    const isMovingRelation =
      Boolean(normalizedNextRelationKind) &&
      normalizedNextRelationKind !== normalizedRelationKind;

    if (normalizedNextTargetId || isMovingRelation) {
      const targetIdForValidation = isMovingRelation
        ? currentRawTargetId
        : normalizedNextTargetId;

      if (!targetIdForValidation) {
        throw createConfiguredError(
          "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
          409,
        );
      }

      if (targetIdForValidation === sourceWorkflowId) {
        throw createConfiguredError(
          "Workflow tidak bisa diarahkan ke dirinya sendiri.",
          400,
        );
      }

      const targetWorkflow =
        await findVisibleWorkflowByWorkflowId(targetIdForValidation);
      if (!targetWorkflow) {
        throw createConfiguredError(
          "Workflow tujuan tidak ditemukan atau tidak ditampilkan.",
          404,
        );
      }

      effectiveUpdatedTargetId = targetWorkflow.workflow_id;

      if (isMovingRelation) {
        nextSourceIds = currentSourceIds.filter(
          (_item, index) => index !== transitionIndex,
        );
        nextDestinationIds =
          currentDestinationIds.includes(targetWorkflow.workflow_id)
            ? [...currentDestinationIds]
            : [...currentDestinationIds, targetWorkflow.workflow_id];
      } else if (isAppendOperation) {
        nextSourceIds = [...currentSourceIds, targetWorkflow.workflow_id];
      } else {
        if (!currentRawTargetId) {
          throw createConfiguredError(
            "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
            409,
          );
        }

        nextSourceIds = [...currentSourceIds];
        nextSourceIds[transitionIndex] = targetWorkflow.workflow_id;
      }
    } else {
      if (!currentRawTargetId) {
        throw createConfiguredError(
          "Relasi edge yang dipilih sudah berubah. Reload data lalu coba lagi.",
          409,
        );
      }

      nextSourceIds = currentSourceIds.filter(
        (_item, index) => index !== transitionIndex,
      );
    }

    const serializedSourceValue = serializePipeSeparatedValues(nextSourceIds);
    const serializedDestinationValue = serializePipeSeparatedValues(
      nextDestinationIds,
    );
    const pool = await getPool();
    const request = pool
      .request()
      .input("id", sql.Int, sourceId)
      .input("sourceValue", serializedSourceValue);

    let updateQuery = `UPDATE ${config.workflowTable} SET ${sourceColumn} = @sourceValue`;

    if (sourceColumn !== destinationColumn) {
      request.input("destinationValue", serializedDestinationValue);
      updateQuery += `, ${destinationColumn} = @destinationValue`;
    }

    updateQuery += " WHERE id = @id";

    await request.query(updateQuery);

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
      nextSequential: updatedRow.next_sequential ?? "",
      nextSequentialIds: updatedWorkflow.nextSequentialIds,
      removedTargetId: normalizedNextTargetId ? null : currentRawTargetId,
      updatedTargetId: effectiveUpdatedTargetId,
    };
  }

  async function updateWorkflowPosition({ sourceId, posX, posY }) {
    ensureDatabaseConfigured();

    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      throw createConfiguredError("`sourceId` harus berupa integer positif.", 400);
    }

    const normalizedPosX = normalizePositionValue(posX, "posX");
    const normalizedPosY = normalizePositionValue(posY, "posY");
    const currentRow = await findWorkflowRowById(sourceId);

    if (!currentRow) {
      throw createConfiguredError("Workflow sumber tidak ditemukan.", 404);
    }

    const pool = await getPool();
    await pool
      .request()
      .input("id", sql.Int, sourceId)
      .input("posX", sql.Decimal(10, 2), normalizedPosX)
      .input("posY", sql.Decimal(10, 2), normalizedPosY)
      .query(
        `UPDATE ${config.workflowTable} SET pos_x = @posX, pos_y = @posY WHERE id = @id`,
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
      workflowId: updatedWorkflow.workflowId,
      posX: updatedWorkflow.posX,
      posY: updatedWorkflow.posY,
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
    updateWorkflowTransition,
    updateWorkflowPosition,
    close,
  };
}

module.exports = {
  createWorkflowRepository,
};
