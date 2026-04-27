function toNullableString(value) {
  if (value === null || value === undefined) {
    return null;
  }

  const normalized = String(value).trim();
  return normalized === "" ? null : normalized;
}

function splitPipeSeparatedValues(value) {
  const normalized = toNullableString(value);

  if (!normalized) {
    return [];
  }

  return normalized
    .split("|")
    .map((item) => item.trim())
    .filter(Boolean);
}

function toBoolean(value, fallback = false) {
  if (value === true || value === 1 || value === "1") {
    return true;
  }

  if (value === false || value === 0 || value === "0") {
    return false;
  }

  if (value === null || value === undefined) {
    return fallback;
  }

  return Boolean(value);
}

function toNullableNumber(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : null;
}

function normalizeWorkflowRow(row) {
  const workflowId =
    toNullableString(row.workflow_id ?? row.workflowId) || `WORKFLOW_${row.id}`;
  const nextWorkflow = toNullableString(row.next_workflow ?? row.nextWorkflow);
  const nextSequential = toNullableString(
    row.next_sequential ?? row.nextSequential,
  );
  const conditionalNextWorkflow = toNullableString(
    row.conditional_next_workflow ?? row.conditionalNextWorkflow,
  );
  const parentWorkflowId = toNullableString(
    row.parent_workflow ?? row.parentWorkflowId,
  );

  return {
    id: Number(row.id),
    workflowId,
    moduleName:
      toNullableString(row.module_name ?? row.moduleName) || workflowId,
    processName:
      toNullableString(row.process_name ?? row.processName) || workflowId,
    nextWorkflow,
    nextWorkflowIds: splitPipeSeparatedValues(nextWorkflow),
    nextSequential,
    nextSequentialIds: splitPipeSeparatedValues(nextSequential),
    conditionalNextWorkflow,
    conditionalNextWorkflowIds:
      splitPipeSeparatedValues(conditionalNextWorkflow),
    migrateData: splitPipeSeparatedValues(
      row.migrate_data ?? row.migrateData,
    ),
    parentWorkflowId,
    division: toNullableString(row.division),
    updateStatusParent: toBoolean(
      row.update_status_parent ?? row.updateStatusParent,
    ),
    revisionWorkflowId: toNullableString(
      row.revision_workflow ?? row.revisionWorkflowId,
    ),
    needBucket: toBoolean(row.need_bucket ?? row.needBucket),
    createdDate: row.created_date ?? row.createdDate ?? null,
    createdBy: row.created_by ?? row.createdBy ?? null,
    modifiedDate: row.modified_date ?? row.modifiedDate ?? null,
    modifiedBy: row.modified_by ?? row.modifiedBy ?? null,
    posX: toNullableNumber(row.pos_x ?? row.posX),
    posY: toNullableNumber(row.pos_y ?? row.posY),
    isDeleted: toBoolean(row.is_deleted ?? row.isDeleted),
    isShow: toBoolean(row.is_show ?? row.isShow, true),
  };
}

module.exports = {
  normalizeWorkflowRow,
  splitPipeSeparatedValues,
};
