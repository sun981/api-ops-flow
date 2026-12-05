import crypto from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  analyzeLoopScopes,
  applyFieldMappings,
  applyMultiTableFieldMappings,
  CodeNodeConfigSchema,
  computeSqlQueryDiagnostics,
  computeWorkflowChangeDiff,
  CustomNodeInstanceConfigSchema,
  DbOperationConfigSchema,
  deriveFlowOutput,
  evaluateIfCondition,
  evaluateSwitchNode,
  ExcelInputConfigSchema,
  FieldMapperConfigSchema,
  HttpRequestConfigSchema,
  IfConditionConfigSchema,
  isLegacyPerItemCodeConfig,
  isMutatingDbOperation,
  LoopConfigSchema,
  ManualFormConfigSchema,
  MergeConfigSchema,
  normalizeJoinKey,
  redactSecretsDeep,
  resolveCodeInputs,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveNodeNumbers,
  resolveTemplatePreservingType,
  resolveTemplateString,
  sanitizeSqlAlias,
  setByPath,
  SetFieldsConfigSchema,
  SqlQueryConfigSchema,
  SwitchConfigSchema,
  WaitConfigSchema,
  type CustomNodeDefinition,
  type DraftTracePreviewResult,
  type DraftTraceSourceTable,
  type DraftTraceStep,
  type EnvType,
  type MapperTableInput,
  type SafeConnectionMeta,
  type SqlTableInput,
  type WorkflowChangeDraft,
  type WorkflowDraftSnapshot,
  type WorkflowDraftStatus,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowReviewDecisionRecord,
  type WorkflowReviewDecisionType,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  workflowChangeDrafts,
  workflowReviewDecisions,
  workflows,
} from '../db/schema.js';
import { maskHeadersForAudit } from '../security/crypto.js';
import { buildFullUrl, listConnections } from './connectionService.js';
import { runUserCode } from './codeRunner.js';
import { getCustomNodeById } from './customNodeService.js';
import { buildParameterizedSql } from './dbDriverService.js';
import { runSandboxedSqlQuery } from './sqlQueryRunner.js';
import { createWorkflowVersion, listWorkflowVersions } from './versionService.js';
import { emitWorkflowEvent, emitWorkflowEventById, nowIso } from './workflowEvents.js';

function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function summarizeDbConfigSafe(dbCfg: {
  dialect?: string;
  host?: string;
  port?: number;
  database?: string;
} | undefined): string | undefined {
  if (!dbCfg) return undefined;
  const dialect = dbCfg.dialect || 'postgres';
  if (dialect === 'sqlite') {
    return `sqlite://${dbCfg.database || '(memory)'}`;
  }
  const host = dbCfg.host || 'localhost';
  const portPart = dbCfg.port ? `:${dbCfg.port}` : '';
  const dbName = dbCfg.database ? `/${dbCfg.database}` : '';
  return `${dialect}://${host}${portPart}${dbName}`;
}

export async function buildSafeConnectionContext(ctx: DbContext): Promise<{
  safeConnections: SafeConnectionMeta[];
  extraSecrets: string[];
  rawConnectionById: Map<string, Awaited<ReturnType<typeof listConnections>>[number]>;
}> {
  const allConns = await listConnections(ctx, false);
  const extraSecrets: string[] = [];
  const rawConnectionById = new Map<string, (typeof allConns)[number]>();

  const safeConnections: SafeConnectionMeta[] = allConns.map((c) => {
    rawConnectionById.set(c.id, c);
    for (const env of ['DEV', 'UAT', 'PROD'] as const) {
      const envCfg = c.envs[env];
      for (const h of envCfg.headers ?? []) {
        if (h.isSecret && h.value && h.value.trim().length >= 4) {
          extraSecrets.push(h.value.trim());
        }
      }
      if (envCfg.dbConfig?.password && envCfg.dbConfig.password.trim().length >= 4) {
        extraSecrets.push(envCfg.dbConfig.password.trim());
      }
      if (
        envCfg.dbConfig?.connectionString &&
        envCfg.dbConfig.connectionString.trim().length >= 4
      ) {
        extraSecrets.push(envCfg.dbConfig.connectionString.trim());
      }
    }
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      envs: {
        DEV: {
          baseUrl: c.envs.DEV.baseUrl,
          dbSummary: summarizeDbConfigSafe(c.envs.DEV.dbConfig),
        },
        UAT: {
          baseUrl: c.envs.UAT.baseUrl,
          dbSummary: summarizeDbConfigSafe(c.envs.UAT.dbConfig),
        },
        PROD: {
          baseUrl: c.envs.PROD.baseUrl,
          dbSummary: summarizeDbConfigSafe(c.envs.PROD.dbConfig),
        },
      },
    };
  });

  return { safeConnections, extraSecrets, rawConnectionById };
}

export interface ApprovalFingerprintDetail {
  combined: string;
  graphHash: string;
  envHash: string;
  customNodesHash: string;
  destinationsHash: string;
  dataScopeHash: string;
}

async function collectReferencedCustomNodesRecursive(
  ctx: DbContext,
  graph: WorkflowGraph,
  outMap: Map<string, CustomNodeDefinition | null>,
  depth = 0
): Promise<void> {
  if (depth > 8) return;
  for (const node of graph.nodes) {
    if (node.type !== 'custom_node' || node.data.disabled) continue;
    const cfg = CustomNodeInstanceConfigSchema.parse(node.data.config);
    if (!cfg.customNodeId || outMap.has(cfg.customNodeId)) continue;
    const def = await getCustomNodeById(ctx, cfg.customNodeId);
    outMap.set(cfg.customNodeId, def);
    if (def?.kind === 'composite' && def.subGraph) {
      await collectReferencedCustomNodesRecursive(ctx, def.subGraph, outMap, depth + 1);
    }
  }
}

function collectReferencedConnectionIds(
  graph: WorkflowGraph,
  customNodesMap: Map<string, CustomNodeDefinition | null>
): string[] {
  const ids = new Set<string>();
  const scan = (g: WorkflowGraph) => {
    for (const n of g.nodes) {
      if (n.data.disabled) continue;
      if (n.type === 'http_request' || n.type === 'db_operation') {
        const cid = String((n.data.config as { connectionId?: string })?.connectionId ?? '').trim();
        if (cid) ids.add(cid);
      }
    }
  };
  scan(graph);
  for (const def of customNodesMap.values()) {
    if (def?.kind === 'composite' && def.subGraph) scan(def.subGraph);
  }
  return Array.from(ids).sort();
}

/**
 * Computes a deterministic approval fingerprint covering:
 * 1. Graph structure & node configurations
 * 2. Target environment
 * 3. Referenced Custom Node code / Composite subGraphs (recursively)
 * 4. Referenced Connection destinations (URLs / DB hosts & names — never secrets)
 * 5. Input data scope (Excel/CSV & Manual input rows/columns)
 */
export async function computeApprovalFingerprint(
  ctx: DbContext,
  snapshot: WorkflowDraftSnapshot
): Promise<ApprovalFingerprintDetail> {
  const { safeConnections } = await buildSafeConnectionContext(ctx);
  const connById = new Map(safeConnections.map((c) => [c.id, c]));

  // Normalize graph excluding visual positions & sticky_note annotations so moving a card never spuriously invalidates approval,
  // while ANY change to node logic, edges, join keys, mappings, code, SQL, conditions, or destinations DOES invalidate!
  const canonicalNodes = snapshot.graph.nodes
    .filter((n) => n.type !== 'sticky_note')
    .map((n) => ({
      id: n.id,
      type: n.type,
      label: n.data.label,
      disabled: Boolean(n.data.disabled),
      pinnedOutput: n.data.pinnedOutput ?? null,
      config: n.data.config ?? {},
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const canonicalEdges = snapshot.graph.edges
    .map((e) => ({
      source: e.source,
      sourceHandle: e.sourceHandle ?? null,
      target: e.target,
      targetHandle: e.targetHandle ?? null,
    }))
    .sort((a, b) =>
      `${a.source}:${a.sourceHandle}->${a.target}:${a.targetHandle}`.localeCompare(
        `${b.source}:${b.sourceHandle}->${b.target}:${b.targetHandle}`
      )
    );

  const graphHash = sha256Hex({ nodes: canonicalNodes, edges: canonicalEdges });
  const envHash = sha256Hex({ defaultEnv: snapshot.defaultEnv });

  const customNodesMap = new Map<string, CustomNodeDefinition | null>();
  await collectReferencedCustomNodesRecursive(ctx, snapshot.graph, customNodesMap);
  const customNodesCanonical = Array.from(customNodesMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, def]) =>
      def
        ? {
            id,
            kind: def.kind,
            language: def.language,
            mode: def.mode,
            code: def.code,
            paramsSchema: def.paramsSchema,
            inputPorts: def.inputPorts,
            outputPorts: def.outputPorts,
            subGraph: def.subGraph ?? null,
            reviewStatus: def.reviewStatus,
          }
        : { id, missing: true }
    );
  const customNodesHash = sha256Hex(customNodesCanonical);

  const connIds = collectReferencedConnectionIds(snapshot.graph, customNodesMap);
  const destinationsCanonical = connIds.map((id) => {
    const meta = connById.get(id);
    return meta
      ? {
          id,
          name: meta.name,
          kind: meta.kind,
          envs: meta.envs,
        }
      : { id, missing: true };
  });
  const destinationsHash = sha256Hex(destinationsCanonical);

  const dataScopeCanonical = snapshot.graph.nodes
    .filter((n) => (n.type === 'excel_input' || n.type === 'manual_form') && !n.data.disabled)
    .map((n) => {
      if (n.type === 'excel_input') {
        const cfg = ExcelInputConfigSchema.parse(n.data.config);
        return {
          id: n.id,
          type: 'excel_input',
          fileName: cfg.fileName ?? '',
          columns: cfg.columns,
          rowCount: cfg.rows.length,
          rowsHash: sha256Hex(cfg.rows),
        };
      }
      const cfg = ManualFormConfigSchema.parse(n.data.config);
      return {
        id: n.id,
        type: 'manual_form',
        mode: cfg.mode,
        fields: cfg.fields,
        rawJson: cfg.rawJson,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const dataScopeHash = sha256Hex(dataScopeCanonical);

  const combined = sha256Hex({
    graphHash,
    envHash,
    customNodesHash,
    destinationsHash,
    dataScopeHash,
  });

  return {
    combined,
    graphHash,
    envHash,
    customNodesHash,
    destinationsHash,
    dataScopeHash,
  };
}

function decisionRowToModel(
  row: typeof workflowReviewDecisions.$inferSelect,
  extraSecrets: readonly string[]
): WorkflowReviewDecisionRecord {
  return {
    id: row.id,
    draftId: row.draftId,
    workflowId: row.workflowId,
    draftRevision: row.draftRevision,
    decision: row.decision as WorkflowReviewDecisionType,
    actor: row.actor,
    actorType: (row.actorType || 'human') as 'human' | 'agent' | 'system',
    note: redactSecretsDeep(row.note || '', extraSecrets),
    approvalFingerprint: row.approvalFingerprint,
    targetEnv: (row.targetEnv || 'DEV') as EnvType,
    createdAt: row.createdAt,
  };
}

async function appendReviewDecision(
  ctx: DbContext,
  params: {
    draftId: string;
    workflowId: string;
    draftRevision: number;
    decision: WorkflowReviewDecisionType;
    actor: string;
    actorType: 'human' | 'agent' | 'system';
    note?: string;
    approvalFingerprint: string;
    targetEnv: EnvType;
  }
): Promise<void> {
  await ctx.db
    .insert(workflowReviewDecisions)
    .values({
      id: `wfrd_${nanoid(12)}`,
      draftId: params.draftId,
      workflowId: params.workflowId,
      draftRevision: params.draftRevision,
      decision: params.decision,
      actor: params.actor,
      actorType: params.actorType,
      note: params.note ?? '',
      approvalFingerprint: params.approvalFingerprint,
      targetEnv: params.targetEnv,
      createdAt: new Date().toISOString(),
    })
    .run();
}

export async function hydrateWorkflowChangeDraft(
  ctx: DbContext,
  row: typeof workflowChangeDrafts.$inferSelect,
  options?: { includeDiff?: boolean; includeDecisions?: boolean }
): Promise<WorkflowChangeDraft> {
  const { safeConnections, extraSecrets } = await buildSafeConnectionContext(ctx);
  const rawBase = JSON.parse(row.baseSnapshotJson) as WorkflowDraftSnapshot;
  const rawDraft = JSON.parse(row.draftSnapshotJson) as WorkflowDraftSnapshot;

  const liveFp = await computeApprovalFingerprint(ctx, rawDraft);
  const storedStatus = row.status as WorkflowDraftStatus;
  const invalidationReasons: string[] = [];

  let effectiveStatus: WorkflowDraftStatus = storedStatus;
  let isApprovalValid = false;

  if (row.approvedFingerprint) {
    if (liveFp.combined === row.approvedFingerprint && storedStatus === 'approved') {
      isApprovalValid = true;
    } else if (storedStatus === 'approved' || storedStatus === 'needs_re_review') {
      effectiveStatus = 'needs_re_review';
      isApprovalValid = false;
      if (row.approvedRevision !== null && row.approvedRevision !== row.draftRevision) {
        invalidationReasons.push(
          `Draft was modified after approval (rev #${row.draftRevision} vs approved rev #${row.approvedRevision})`
        );
      }
      if (liveFp.combined !== row.approvedFingerprint && invalidationReasons.length === 0) {
        invalidationReasons.push(
          'Referenced custom node code, destination connection target, or input data scope changed after approval'
        );
      }
    }
  }

  const sanitizedBase = redactSecretsDeep(rawBase, extraSecrets);
  const sanitizedDraft = redactSecretsDeep(rawDraft, extraSecrets);
  const sanitizedAiSummary = redactSecretsDeep(row.aiSummary || '', extraSecrets);
  const sanitizedNote = redactSecretsDeep(row.lastDecisionNote || '', extraSecrets);

  let diff = undefined;
  if (options?.includeDiff !== false) {
    diff = computeWorkflowChangeDiff(rawBase, rawDraft, {
      connections: safeConnections,
      extraSecrets,
    });
    if (effectiveStatus === 'needs_re_review' && invalidationReasons.length > 0) {
      diff.riskAlerts.unshift({
        code: 'approval_invalidated',
        severity: 'critical',
        title: 'Previous approval invalidated — re-review required',
        detail: invalidationReasons.join('; '),
      });
    }
  }

  let decisions: WorkflowReviewDecisionRecord[] | undefined = undefined;
  if (options?.includeDecisions !== false) {
    const decisionRows = await ctx.db
      .select()
      .from(workflowReviewDecisions)
      .where(eq(workflowReviewDecisions.draftId, row.id))
      .orderBy(desc(workflowReviewDecisions.createdAt))
      .all();
    decisions = decisionRows.map((d) => decisionRowToModel(d, extraSecrets));
  }

  return {
    id: row.id,
    workflowId: row.workflowId,
    status: effectiveStatus,
    draftRevision: row.draftRevision,
    baseVersionNumber: row.baseVersionNumber,
    aiSummary: sanitizedAiSummary,
    createdBy: row.createdBy,
    baseSnapshot: sanitizedBase,
    draftSnapshot: sanitizedDraft,
    currentFingerprint: liveFp.combined,
    approvedFingerprint: row.approvedFingerprint ?? null,
    approvedRevision: row.approvedRevision ?? null,
    approvedBy: row.approvedBy ?? null,
    approvedAt: row.approvedAt ?? null,
    approvedWorkflowVersionId: row.approvedWorkflowVersionId ?? null,
    isApprovalValid,
    invalidationReasons,
    lastDecisionNote: sanitizedNote,
    lastDecidedBy: row.lastDecidedBy ?? null,
    lastDecidedAt: row.lastDecidedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(diff ? { diff } : {}),
    ...(decisions ? { decisions } : {}),
  };
}

export async function listWorkflowChangeDrafts(
  ctx: DbContext,
  workflowId: string
): Promise<WorkflowChangeDraft[]> {
  const rows = await ctx.db
    .select()
    .from(workflowChangeDrafts)
    .where(eq(workflowChangeDrafts.workflowId, workflowId))
    .orderBy(desc(workflowChangeDrafts.updatedAt))
    .all();

  const out: WorkflowChangeDraft[] = [];
  for (const r of rows) {
    out.push(await hydrateWorkflowChangeDraft(ctx, r, { includeDiff: true, includeDecisions: true }));
  }
  return out;
}

export async function getWorkflowChangeDraftById(
  ctx: DbContext,
  workflowId: string,
  draftId: string
): Promise<WorkflowChangeDraft | null> {
  const row = await ctx.db
    .select()
    .from(workflowChangeDrafts)
    .where(eq(workflowChangeDrafts.id, draftId))
    .get();
  if (!row || row.workflowId !== workflowId) return null;
  return hydrateWorkflowChangeDraft(ctx, row, { includeDiff: true, includeDecisions: true });
}

/**
 * Submits or updates a Workflow Change Draft WITHOUT modifying the active workflow.
 * If an already-approved draft is edited, its prior approval is immediately invalidated (`needs_re_review`).
 * Emits a thin `draft.updated` live event after the write (invalidation is attributed to `system`).
 */
export async function submitWorkflowChangeDraft(
  ctx: DbContext,
  params: Parameters<typeof submitWorkflowChangeDraftImpl>[1]
): Promise<WorkflowChangeDraft> {
  const draft = await submitWorkflowChangeDraftImpl(ctx, params);
  emitWorkflowEvent({
    type: 'draft.updated',
    workflowId: draft.workflowId,
    at: nowIso(),
    actorType: draft.status === 'needs_re_review' ? 'system' : params.actorType ?? 'human',
    draftId: draft.id,
    draftRevision: draft.draftRevision,
    status: draft.status,
  });
  return draft;
}

/**
 * Human decision on a draft. Emits `draft.updated`, plus `workflow.updated` when approval
 * promoted the draft onto the active workflow.
 */
export async function decideWorkflowChangeDraft(
  ctx: DbContext,
  params: Parameters<typeof decideWorkflowChangeDraftImpl>[1]
): Promise<Awaited<ReturnType<typeof decideWorkflowChangeDraftImpl>>> {
  const res = await decideWorkflowChangeDraftImpl(ctx, params);
  emitWorkflowEvent({
    type: 'draft.updated',
    workflowId: res.draft.workflowId,
    at: nowIso(),
    actorType: 'human',
    draftId: res.draft.id,
    draftRevision: res.draft.draftRevision,
    status: res.draft.status,
  });
  if (params.decision === 'approved') {
    await emitWorkflowEventById(ctx, 'workflow.updated', params.workflowId, 'human');
  }
  return res;
}

async function submitWorkflowChangeDraftImpl(
  ctx: DbContext,
  params: {
    workflowId: string;
    draftId?: string;
    name?: string;
    description?: string;
    defaultEnv?: EnvType;
    graph: WorkflowGraph;
    aiSummary?: string;
    createdBy?: string;
    actorType?: 'human' | 'agent';
    explicitBaseSnapshot?: WorkflowDraftSnapshot;
  }
): Promise<WorkflowChangeDraft> {
  const wfRow = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, params.workflowId))
    .get();
  if (!wfRow) throw new Error(`Workflow "${params.workflowId}" not found`);

  const versions = await listWorkflowVersions(ctx, params.workflowId);
  const baseVersionNumber = versions.length > 0 ? versions[0].versionNumber : 1;

  const activeBaseSnapshot: WorkflowDraftSnapshot = params.explicitBaseSnapshot ?? {
    name: wfRow.name,
    description: wfRow.description,
    defaultEnv: (wfRow.defaultEnv || 'DEV') as EnvType,
    graph: JSON.parse(wfRow.graphJson) as WorkflowGraph,
  };

  const draftSnapshot: WorkflowDraftSnapshot = {
    name: params.name ?? wfRow.name,
    description: params.description ?? wfRow.description,
    defaultEnv: params.defaultEnv ?? ((wfRow.defaultEnv || 'DEV') as EnvType),
    graph: params.graph,
  };

  const fp = await computeApprovalFingerprint(ctx, draftSnapshot);
  const now = new Date().toISOString();
  const actor = params.createdBy ?? 'mcp-agent';
  const actorType = params.actorType ?? 'agent';

  // Find existing draft to update if draftId specified, OR reuse latest draft for this workflow if it's still open/active
  let existingRow: typeof workflowChangeDrafts.$inferSelect | undefined;
  if (params.draftId) {
    const found = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.id, params.draftId))
      .get();
    if (!found || found.workflowId !== params.workflowId) {
      throw new Error(`Draft "${params.draftId}" not found for workflow "${params.workflowId}"`);
    }
    existingRow = found;
  } else {
    const latest = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.workflowId, params.workflowId))
      .orderBy(desc(workflowChangeDrafts.updatedAt))
      .get();
    if (
      latest &&
      (latest.status === 'pending_review' ||
        latest.status === 'changes_requested' ||
        latest.status === 'needs_re_review')
    ) {
      existingRow = latest;
    }
  }

  if (existingRow) {
    const nextRev = existingRow.draftRevision + 1;
    const wasApproved =
      existingRow.status === 'approved' || Boolean(existingRow.approvedFingerprint);
    const approvalBroken =
      wasApproved && existingRow.approvedFingerprint !== fp.combined;
    const nextStatus: WorkflowDraftStatus = approvalBroken
      ? 'needs_re_review'
      : 'pending_review';

    await ctx.db
      .update(workflowChangeDrafts)
      .set({
        status: nextStatus,
        draftRevision: nextRev,
        aiSummary: params.aiSummary ?? existingRow.aiSummary,
        draftSnapshotJson: JSON.stringify(draftSnapshot),
        approvalFingerprint: fp.combined,
        updatedAt: now,
      })
      .where(eq(workflowChangeDrafts.id, existingRow.id))
      .run();

    if (approvalBroken) {
      await appendReviewDecision(ctx, {
        draftId: existingRow.id,
        workflowId: params.workflowId,
        draftRevision: nextRev,
        decision: 'invalidated',
        actor: 'system',
        actorType: 'system',
        note: `Prior approval (rev #${existingRow.approvedRevision ?? existingRow.draftRevision}) invalidated because draft was modified.`,
        approvalFingerprint: fp.combined,
        targetEnv: draftSnapshot.defaultEnv,
      });
    }

    await appendReviewDecision(ctx, {
      draftId: existingRow.id,
      workflowId: params.workflowId,
      draftRevision: nextRev,
      decision: 'submitted',
      actor,
      actorType,
      note: params.aiSummary?.trim() || `Submitted draft revision #${nextRev}`,
      approvalFingerprint: fp.combined,
      targetEnv: draftSnapshot.defaultEnv,
    });

    const refreshed = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.id, existingRow.id))
      .get();
    return hydrateWorkflowChangeDraft(ctx, refreshed!, {
      includeDiff: true,
      includeDecisions: true,
    });
  }

  const draftId = `wfd_${nanoid(12)}`;
  await ctx.db
    .insert(workflowChangeDrafts)
    .values({
      id: draftId,
      workflowId: params.workflowId,
      status: 'pending_review',
      draftRevision: 1,
      baseVersionNumber,
      aiSummary: params.aiSummary ?? '',
      createdBy: actor,
      baseSnapshotJson: JSON.stringify(activeBaseSnapshot),
      draftSnapshotJson: JSON.stringify(draftSnapshot),
      approvalFingerprint: fp.combined,
      approvedFingerprint: null,
      approvedRevision: null,
      approvedBy: null,
      approvedAt: null,
      approvedWorkflowVersionId: null,
      lastDecisionNote: '',
      lastDecidedBy: null,
      lastDecidedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  await appendReviewDecision(ctx, {
    draftId,
    workflowId: params.workflowId,
    draftRevision: 1,
    decision: 'submitted',
    actor,
    actorType,
    note: params.aiSummary?.trim() || 'Submitted initial draft for review',
    approvalFingerprint: fp.combined,
    targetEnv: draftSnapshot.defaultEnv,
  });

  const created = await ctx.db
    .select()
    .from(workflowChangeDrafts)
    .where(eq(workflowChangeDrafts.id, draftId))
    .get();
  return hydrateWorkflowChangeDraft(ctx, created!, {
    includeDiff: true,
    includeDecisions: true,
  });
}

/**
 * Records a human reviewer decision (`approved` or `changes_requested`) on a draft.
 * - `changes_requested`: NEVER modifies the active workflow.
 * - `approved`: Applies the draft snapshot to the active workflow, creates an immutable version,
 *   pins `approvedFingerprint`, and NEVER auto-starts execution or bypasses PROD confirmation.
 */
async function decideWorkflowChangeDraftImpl(
  ctx: DbContext,
  params: {
    workflowId: string;
    draftId: string;
    decision: 'approved' | 'changes_requested';
    note?: string;
    actor: string;
  }
): Promise<{ draft: WorkflowChangeDraft; appliedVersionNumber?: number }> {
  const row = await ctx.db
    .select()
    .from(workflowChangeDrafts)
    .where(eq(workflowChangeDrafts.id, params.draftId))
    .get();
  if (!row || row.workflowId !== params.workflowId) {
    throw new Error(`Draft "${params.draftId}" not found for workflow "${params.workflowId}"`);
  }

  const wfRow = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, params.workflowId))
    .get();
  if (!wfRow) throw new Error(`Workflow "${params.workflowId}" not found`);

  const draftSnapshot = JSON.parse(row.draftSnapshotJson) as WorkflowDraftSnapshot;
  const fp = await computeApprovalFingerprint(ctx, draftSnapshot);
  const now = new Date().toISOString();
  const noteText = (params.note ?? '').trim();

  if (params.decision === 'changes_requested') {
    await ctx.db
      .update(workflowChangeDrafts)
      .set({
        status: 'changes_requested',
        lastDecisionNote: noteText,
        lastDecidedBy: params.actor,
        lastDecidedAt: now,
        updatedAt: now,
      })
      .where(eq(workflowChangeDrafts.id, row.id))
      .run();

    await appendReviewDecision(ctx, {
      draftId: row.id,
      workflowId: params.workflowId,
      draftRevision: row.draftRevision,
      decision: 'changes_requested',
      actor: params.actor,
      actorType: 'human',
      note: noteText || 'Changes requested by reviewer',
      approvalFingerprint: fp.combined,
      targetEnv: draftSnapshot.defaultEnv,
    });

    const refreshed = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.id, row.id))
      .get();
    return {
      draft: await hydrateWorkflowChangeDraft(ctx, refreshed!, {
        includeDiff: true,
        includeDecisions: true,
      }),
    };
  }

  // decision === 'approved': promote draft snapshot onto active workflow WITHOUT auto-executing
  await ctx.db
    .update(workflows)
    .set({
      name: draftSnapshot.name,
      description: draftSnapshot.description,
      defaultEnv: draftSnapshot.defaultEnv,
      graphJson: JSON.stringify(draftSnapshot.graph),
      reviewStatus: 'approved',
      reviewNote: noteText,
      approvedFingerprint: fp.combined,
      approvedBy: params.actor,
      approvedAt: now,
      revision: sql`${workflows.revision} + 1`,
      updatedAt: now,
    })
    .where(eq(workflows.id, params.workflowId))
    .run();

  const newVersion = await createWorkflowVersion(ctx, {
    workflowId: params.workflowId,
    name: draftSnapshot.name,
    graph: draftSnapshot.graph,
    changeSummary: `Approved AI draft #${row.draftRevision}${noteText ? `: ${noteText}` : ''}`,
    createdBy: params.actor,
  });

  await ctx.db
    .update(workflowChangeDrafts)
    .set({
      status: 'approved',
      approvalFingerprint: fp.combined,
      approvedFingerprint: fp.combined,
      approvedRevision: row.draftRevision,
      approvedBy: params.actor,
      approvedAt: now,
      approvedWorkflowVersionId: newVersion.id,
      lastDecisionNote: noteText,
      lastDecidedBy: params.actor,
      lastDecidedAt: now,
      updatedAt: now,
    })
    .where(eq(workflowChangeDrafts.id, row.id))
    .run();

  await appendReviewDecision(ctx, {
    draftId: row.id,
    workflowId: params.workflowId,
    draftRevision: row.draftRevision,
    decision: 'approved',
    actor: params.actor,
    actorType: 'human',
    note: noteText || `Approved draft rev #${row.draftRevision} → workflow v${newVersion.versionNumber}`,
    approvalFingerprint: fp.combined,
    targetEnv: draftSnapshot.defaultEnv,
  });

  const refreshed = await ctx.db
    .select()
    .from(workflowChangeDrafts)
    .where(eq(workflowChangeDrafts.id, row.id))
    .get();

  return {
    draft: await hydrateWorkflowChangeDraft(ctx, refreshed!, {
      includeDiff: true,
      includeDecisions: true,
    }),
    appliedVersionNumber: newVersion.versionNumber,
  };
}

/**
 * Execution guardrail verifying that an approved fingerprint is still valid before execution.
 * Blocks reusing a stale approval after graph, custom node code, destination, or data scope changed.
 */
export async function verifyApprovalFingerprintForExecution(
  ctx: DbContext,
  params: {
    wfRow: typeof workflows.$inferSelect;
    graph: WorkflowGraph;
    env: EnvType;
    draftId?: string;
    requireApprovedDraft?: boolean;
  }
): Promise<{ draftSnapshot?: WorkflowDraftSnapshot }> {
  const { wfRow, graph, env, draftId, requireApprovedDraft } = params;

  if (draftId) {
    const draftRow = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.id, draftId))
      .get();
    if (!draftRow || draftRow.workflowId !== wfRow.id) {
      throw new Error(`Draft "${draftId}" not found for workflow "${wfRow.id}"`);
    }
    const draftSnapshot = JSON.parse(draftRow.draftSnapshotJson) as WorkflowDraftSnapshot;
    const liveFp = await computeApprovalFingerprint(ctx, draftSnapshot);

    if (env === 'PROD' || requireApprovedDraft) {
      if (
        draftRow.status !== 'approved' ||
        !draftRow.approvedFingerprint ||
        draftRow.approvedFingerprint !== liveFp.combined
      ) {
        throw new Error(
          `Draft "${draftRow.id}" (rev #${draftRow.draftRevision}) is not validly approved (status="${draftRow.status}"). Prior approval cannot be reused after changes — re-review and approve before running.`
        );
      }
    }
    return { draftSnapshot };
  }

  // Executing active workflow on PROD: if it carries an approvedFingerprint, verify nothing mutated underneath!
  if (env === 'PROD' && wfRow.approvedFingerprint) {
    const activeSnapshot: WorkflowDraftSnapshot = {
      name: wfRow.name,
      description: wfRow.description,
      defaultEnv: (wfRow.defaultEnv || 'DEV') as EnvType,
      graph,
    };
    const liveFp = await computeApprovalFingerprint(ctx, activeSnapshot);
    if (liveFp.combined !== wfRow.approvedFingerprint) {
      throw new Error(
        `Approval for workflow "${wfRow.name}" is invalidated because the graph, referenced custom node code, destination connection, or input data scope changed after approval. Re-review and approve before running on PROD.`
      );
    }
  }

  return {};
}

// =========================================================================
// Zero-HTTP / Zero-DB-Write Reference ID Trace & Evidence Preview Engine
// =========================================================================

function extractArrayItems(srcOut: unknown): unknown[] {
  if (Array.isArray(srcOut)) return srcOut;
  if (!srcOut || typeof srcOut !== 'object') return [];
  const o = srcOut as Record<string, unknown>;
  if (Array.isArray(o.items)) return o.items;
  if (Array.isArray(o.rows)) return o.rows;
  return [];
}

function extractTableForPreview(
  srcOut: unknown
): { columns: string[]; rows: Record<string, unknown>[] } {
  const arr = extractArrayItems(srcOut);
  let rows: Record<string, unknown>[] = [];
  if (arr.length > 0) {
    rows = arr.map((r) =>
      r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : { value: r }
    );
  } else if (srcOut && typeof srcOut === 'object') {
    const o = srcOut as Record<string, unknown>;
    if (o.item && typeof o.item === 'object' && !Array.isArray(o.item)) {
      rows = [o.item as Record<string, unknown>];
    }
  }
  const cols =
    srcOut && typeof srcOut === 'object' && Array.isArray((srcOut as { columns?: unknown }).columns)
      ? ((srcOut as { columns: unknown[] }).columns.map(String))
      : Array.from(new Set(rows.slice(0, 10).flatMap((r) => Object.keys(r))));
  return { columns: cols, rows };
}

function getArrayLengths(obj: unknown): Record<string, number> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const lengths: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (Array.isArray(v)) lengths[k] = v.length;
  }
  return lengths;
}

function applySetFieldsPreview(
  cfg: ReturnType<typeof SetFieldsConfigSchema.parse>,
  input: unknown,
  ctx: Record<string, unknown>
): Record<string, unknown> {
  const base: Record<string, unknown> =
    cfg.keepExisting && input && typeof input === 'object' && !Array.isArray(input)
      ? structuredClone(input as Record<string, unknown>)
      : {};
  for (const field of cfg.fields) {
    const k = field.key.trim();
    if (!k) continue;
    let val: unknown;
    if (field.valueType === 'auto') {
      val = resolveTemplatePreservingType(field.value, ctx);
    } else {
      const rendered = resolveTemplateString(field.value, ctx);
      if (field.valueType === 'number') {
        const num = Number(rendered);
        val = Number.isNaN(num) ? rendered : num;
      } else if (field.valueType === 'boolean') {
        val = ['true', '1', 'yes'].includes(rendered.trim().toLowerCase());
      } else if (field.valueType === 'json') {
        try {
          val = JSON.parse(rendered);
        } catch {
          val = rendered;
        }
      } else {
        val = rendered;
      }
    }
    setByPath(base, k, val);
  }
  return base;
}

/**
 * Pure zero-side-effect Reference ID Trace Preview:
 * - Guarantees 0 outbound HTTP requests, 0 external DB queries/writes, and 0 file exports.
 * - Traces a selected Reference ID from source CSV rows through transforms/loops to final outbound payloads.
 * - Explicitly reports which nodes were simulated, preview-only, skipped, or untested.
 */
export async function runDraftTracePreview(
  ctx: DbContext,
  params: {
    workflowId: string;
    draftId?: string | null;
    referenceId?: string | null;
    env?: EnvType;
  }
): Promise<DraftTracePreviewResult> {
  const started = Date.now();
  const wfRow = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, params.workflowId))
    .get();
  if (!wfRow) throw new Error(`Workflow "${params.workflowId}" not found`);

  const { safeConnections, extraSecrets, rawConnectionById } = await buildSafeConnectionContext(ctx);
  const safeConnById = new Map(safeConnections.map((c) => [c.id, c]));

  let draftRow: typeof workflowChangeDrafts.$inferSelect | undefined;
  if (params.draftId) {
    const found = await ctx.db
      .select()
      .from(workflowChangeDrafts)
      .where(eq(workflowChangeDrafts.id, params.draftId))
      .get();
    if (!found || found.workflowId !== params.workflowId) {
      throw new Error(`Draft "${params.draftId}" not found`);
    }
    draftRow = found;
  }

  const baseSnapshot: WorkflowDraftSnapshot = draftRow
    ? (JSON.parse(draftRow.baseSnapshotJson) as WorkflowDraftSnapshot)
    : {
        name: wfRow.name,
        description: wfRow.description,
        defaultEnv: (wfRow.defaultEnv || 'DEV') as EnvType,
        graph: JSON.parse(wfRow.graphJson) as WorkflowGraph,
      };

  const targetSnapshot: WorkflowDraftSnapshot = draftRow
    ? (JSON.parse(draftRow.draftSnapshotJson) as WorkflowDraftSnapshot)
    : baseSnapshot;

  const env: EnvType = params.env ?? targetSnapshot.defaultEnv;
  const graph = targetSnapshot.graph;

  // Build diff map so every trace step knows if this node was added/modified/unchanged
  const diff = computeWorkflowChangeDiff(baseSnapshot, targetSnapshot, {
    connections: safeConnections,
    extraSecrets,
  });
  const diffStatusByNodeId = new Map(diff.nodeDiffs.map((nd) => [nd.id, nd.status]));

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const numMap = resolveNodeNumbers(
    graph.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    graph.edges
  );
  const loopScopes = analyzeLoopScopes(
    graph.nodes.map((n) => ({ id: n.id, type: n.type })),
    graph.edges
  );
  const scopeByLoopId = new Map(loopScopes.map((s) => [s.loopNodeId, s]));
  const allLoopBodyIds = new Set<string>();
  for (const s of loopScopes) {
    for (const bid of s.bodyNodeIds) allLoopBodyIds.add(bid);
  }

  // Detect primary key column & available Reference IDs across inputs
  const candidatePrimaryKeys: string[] = [];
  for (const n of graph.nodes) {
    if (n.type === 'field_mapper') {
      const k = (n.data.config as { primaryKeyColumn?: string })?.primaryKeyColumn?.trim();
      if (k) candidatePrimaryKeys.push(k);
    } else if (n.type === 'sql_query') {
      const k = (n.data.config as { primaryKeyColumn?: string })?.primaryKeyColumn?.trim();
      if (k) candidatePrimaryKeys.push(k);
    }
  }

  const availableRefIds: string[] = [];
  const seenRefs = new Set<string>();
  const addRefId = (val: unknown) => {
    const k = normalizeJoinKey(val);
    if (k && !seenRefs.has(k)) {
      seenRefs.add(k);
      availableRefIds.push(k);
    }
  };

  for (const n of graph.nodes) {
    if (n.type !== 'excel_input' || n.data.disabled) continue;
    const exCfg = ExcelInputConfigSchema.parse(n.data.config);
    const keyCol =
      candidatePrimaryKeys.find((k) => exCfg.columns.includes(k)) ||
      exCfg.columns.find((c) => /ref|key|id/i.test(c)) ||
      exCfg.columns[0];
    if (keyCol) {
      for (const row of exCfg.rows.slice(0, 200)) addRefId(row[keyCol]);
    }
  }

  const selectedRefId =
    params.referenceId && params.referenceId.trim() !== ''
      ? normalizeJoinKey(params.referenceId)
      : availableRefIds[0] ?? null;

  // Source table matching rows for the selected Reference ID
  const sourceTables: DraftTraceSourceTable[] = [];
  for (const n of graph.nodes) {
    if (n.type !== 'excel_input' || n.data.disabled) continue;
    const exCfg = ExcelInputConfigSchema.parse(n.data.config);
    let matchedRows: Record<string, unknown>[] = [];
    if (selectedRefId) {
      const keyCol =
        candidatePrimaryKeys.find((k) => exCfg.columns.includes(k)) ||
        exCfg.columns.find((c) => /ref|key|id/i.test(c));
      if (keyCol) {
        matchedRows = exCfg.rows.filter((r) => normalizeJoinKey(r[keyCol]) === selectedRefId);
      }
      if (matchedRows.length === 0) {
        matchedRows = exCfg.rows.filter((r) =>
          Object.values(r).some((v) => normalizeJoinKey(v) === selectedRefId)
        );
      }
    } else {
      matchedRows = exCfg.rows.slice(0, 3);
    }
    sourceTables.push({
      nodeId: n.id,
      nodeLabel: n.data.label,
      fileName: exCfg.fileName,
      totalRows: exCfg.rows.length,
      matchedRowCount: matchedRows.length,
      columns: exCfg.columns,
      matchedRows: redactSecretsDeep(matchedRows.slice(0, 10), extraSecrets),
    });
  }

  const nodeOutputs: Record<string, unknown> = {};
  const flowOutputs: Record<string, unknown> = {};
  const disabledEdges = new Set<string>();
  const steps: DraftTraceStep[] = [];
  const finalPayloads: DraftTracePreviewResult['finalPayloads'] = [];
  const untestedNodes: DraftTracePreviewResult['untestedNodes'] = [];

  const registerContextAliases = (
    ctxObj: Record<string, unknown>,
    node: WorkflowNode,
    out: unknown
  ) => {
    ctxObj[node.id] = out;
    if (node.data.label) ctxObj[node.data.label] = out;
    const num = numMap[node.id];
    if (num !== undefined) ctxObj[`#${num}`] = out;
  };

  const buildTraceCtx = (baseInput: unknown, extra?: Record<string, unknown>) => {
    const c: Record<string, unknown> = { input: baseInput, $input: baseInput, ...extra };
    for (const [nid, out] of Object.entries(nodeOutputs)) {
      const nd = nodeById.get(nid);
      if (nd) registerContextAliases(c, nd, out);
    }
    return c;
  };

  const matchItemToRefId = (items: unknown[], refId: string | null): { item: unknown; index: number } => {
    if (items.length === 0) return { item: undefined, index: -1 };
    if (!refId) return { item: items[0], index: 0 };
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      const rec = it as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if ((typeof v === 'string' || typeof v === 'number') && normalizeJoinKey(v) === refId) {
          if (/ref|key|id/i.test(k) || candidatePrimaryKeys.includes(k)) {
            return { item: it, index: i };
          }
        }
      }
    }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      if (
        Object.values(it as Record<string, unknown>).some(
          (v) => (typeof v === 'string' || typeof v === 'number') && normalizeJoinKey(v) === refId
        )
      ) {
        return { item: it, index: i };
      }
    }
    return { item: items[0], index: 0 };
  };

  const previewHttpNode = (
    node: WorkflowNode,
    evalCtx: Record<string, unknown>,
    stepInput: unknown
  ): DraftTraceStep => {
    const cfg = HttpRequestConfigSchema.parse(node.data.config);
    const conn = cfg.connectionId ? rawConnectionById.get(cfg.connectionId) : undefined;
    const envCfg = conn?.envs?.[env];
    const baseUrl = envCfg?.baseUrl ?? '';
    const resolvedPath = resolveTemplateString(cfg.path, evalCtx);
    const qpParts: string[] = [];
    for (const q of cfg.queryParams) {
      if (q.enabled && q.key.trim()) {
        qpParts.push(
          `${encodeURIComponent(q.key.trim())}=${encodeURIComponent(resolveTemplateString(q.value, evalCtx))}`
        );
      }
    }
    const baseFull = buildFullUrl(baseUrl, resolvedPath);
    const fullWithQp =
      qpParts.length > 0
        ? `${baseFull}${baseFull.includes('?') ? '&' : '?'}${qpParts.join('&')}`
        : baseFull;
    const targetUrl = redactSecretsDeep(fullWithQp, extraSecrets);

    const rawHeaderMap: Record<string, string> = {};
    const secretKeySet = new Set<string>();
    for (const h of envCfg?.headers ?? []) {
      if (h.enabled && h.key.trim()) {
        rawHeaderMap[h.key.trim()] = h.value;
        if (h.isSecret) secretKeySet.add(h.key.trim().toLowerCase());
      }
    }
    for (const h of cfg.headers) {
      if (h.enabled && h.key.trim()) {
        rawHeaderMap[h.key.trim()] = resolveTemplateString(h.value, evalCtx);
        if (/(auth|secret|token|key|cookie|pass)/i.test(h.key)) {
          secretKeySet.add(h.key.trim().toLowerCase());
        }
      }
    }
    const maskedHeaders = redactSecretsDeep(
      maskHeadersForAudit(rawHeaderMap, secretKeySet),
      extraSecrets
    );

    let body: unknown = undefined;
    if (cfg.method !== 'GET' && cfg.bodyMode !== 'none') {
      if (cfg.bodyMode === 'mapped') {
        const expr = cfg.bodyExpression?.trim() || '{{input}}';
        body = resolveExpressionValue(expr, evalCtx) ?? stepInput;
      } else if (cfg.bodyMode === 'json') {
        body = resolveJsonTemplate(cfg.rawBody || '{}', evalCtx);
      } else if (cfg.bodyMode === 'multipart') {
        body = {
          _multipart: true,
          fields: cfg.multipartFields
            .filter((f) => f.enabled !== false)
            .map((f) =>
              f.type === 'text'
                ? { key: f.key, type: 'text', value: resolveTemplateString(f.value ?? '', evalCtx) }
                : {
                    key: f.key,
                    type: 'file',
                    fileSource: f.fileSource,
                    fileName: resolveTemplateString(f.fileName ?? '', evalCtx),
                    localPath: f.localPath ? resolveTemplateString(f.localPath, evalCtx) : undefined,
                  }
            ),
        };
      }
    }
    const cleanBody = redactSecretsDeep(body, extraSecrets);
    const arrayLengths = getArrayLengths(cleanBody);
    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(cfg.method);

    finalPayloads.push({
      nodeId: node.id,
      nodeLabel: node.data.label,
      nodeType: 'http_request',
      env,
      methodOrOp: cfg.method,
      targetUrlOrDb: targetUrl,
      maskedHeaders,
      payload: cleanBody,
      arrayLengths,
    });

    const reason =
      'Zero-HTTP Preview: request payload & URL verified without calling the live endpoint (0 HTTP requests sent).';
    untestedNodes.push({
      nodeId: node.id,
      nodeLabel: node.data.label,
      nodeType: node.type,
      reason,
    });

    return {
      nodeId: node.id,
      nodeNumber: numMap[node.id],
      nodeLabel: node.data.label,
      nodeType: node.type,
      diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
      traceStatus: 'preview_only',
      summary: `${cfg.method} ${targetUrl} (${env} · 0 requests sent)`,
      reason,
      outputSample: cleanBody,
      arrayLengths,
      requestPreview: {
        kind: 'http',
        env,
        methodOrOp: cfg.method,
        connectionName: conn?.name ?? (cfg.connectionId || '(Direct URL)'),
        targetUrlOrDb: targetUrl,
        maskedHeaders,
        body: cleanBody,
        isMutating,
        outboundSent: false,
      },
    };
  };

  const previewDbNode = (
    node: WorkflowNode,
    evalCtx: Record<string, unknown>
  ): DraftTraceStep => {
    const cfg = DbOperationConfigSchema.parse(node.data.config);
    const connMeta = cfg.connectionId ? safeConnById.get(cfg.connectionId) : undefined;
    const rawConn = cfg.connectionId ? rawConnectionById.get(cfg.connectionId) : undefined;
    const dialect = rawConn?.envs?.[env]?.dbConfig?.dialect ?? 'postgres';
    let sqlPreview = cfg.rawSql || `${cfg.operation.toUpperCase()} ${cfg.table}`;
    let sqlParams: unknown[] = [];
    try {
      const built = buildParameterizedSql(cfg, dialect, evalCtx);
      sqlPreview = built.sql;
      sqlParams = built.params;
    } catch {
      // Keep fallback summary if table/params incomplete
    }
    const cleanSql = redactSecretsDeep(sqlPreview, extraSecrets);
    const cleanParams = redactSecretsDeep(sqlParams, extraSecrets);
    const targetDb = `${connMeta?.envs?.[env]?.dbSummary ?? connMeta?.name ?? '(No DB)'} · ${cfg.table || 'RAW SQL'}`;
    const isMutating = isMutatingDbOperation({ operation: cfg.operation, rawSql: cfg.rawSql });

    finalPayloads.push({
      nodeId: node.id,
      nodeLabel: node.data.label,
      nodeType: 'db_operation',
      env,
      methodOrOp: cfg.operation.toUpperCase(),
      targetUrlOrDb: targetDb,
      payload: { sql: cleanSql, params: cleanParams },
      arrayLengths: {},
    });

    const reason =
      'Zero-Side-Effect Preview: parameterized SQL prepared without connecting to or writing the database (0 DB queries executed).';
    untestedNodes.push({
      nodeId: node.id,
      nodeLabel: node.data.label,
      nodeType: node.type,
      reason,
    });

    return {
      nodeId: node.id,
      nodeNumber: numMap[node.id],
      nodeLabel: node.data.label,
      nodeType: node.type,
      diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
      traceStatus: 'preview_only',
      summary: `${cfg.operation.toUpperCase()} ${targetDb} (${env} · 0 queries executed)`,
      reason,
      outputSample: { sql: cleanSql, params: cleanParams },
      requestPreview: {
        kind: 'database',
        env,
        methodOrOp: cfg.operation.toUpperCase(),
        connectionName: connMeta?.name ?? (cfg.connectionId || '(No DB Connection)'),
        targetUrlOrDb: targetDb,
        sql: cleanSql,
        params: cleanParams,
        isMutating,
        outboundSent: false,
      },
    };
  };

  // Topological walk over top-level nodes (outside loop bodies)
  const topNodes = graph.nodes
    .filter((n) => n.type !== 'sticky_note' && !allLoopBodyIds.has(n.id))
    .sort((a, b) => (numMap[a.id] ?? 999) - (numMap[b.id] ?? 999));

  for (const node of topNodes) {
    const incoming = graph.edges.filter((e) => e.target === node.id && !disabledEdges.has(e.id));
    const allIncoming = graph.edges.filter((e) => e.target === node.id);
    if (allIncoming.length > 0 && incoming.length === 0) {
      steps.push({
        nodeId: node.id,
        nodeNumber: numMap[node.id],
        nodeLabel: node.data.label,
        nodeType: node.type,
        diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
        traceStatus: 'skipped',
        summary: 'Skipped (inactive conditional branch)',
        reason: 'Upstream If/Switch branch did not route to this node for the selected Reference ID.',
      });
      continue;
    }

    if (node.data.disabled) {
      steps.push({
        nodeId: node.id,
        nodeNumber: numMap[node.id],
        nodeLabel: node.data.label,
        nodeType: node.type,
        diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
        traceStatus: 'skipped',
        summary: 'Skipped (node is muted / disabled)',
      });
      continue;
    }

    const primaryIn = incoming[0];
    const primaryOut = primaryIn ? nodeOutputs[primaryIn.source] : undefined;
    const primaryFlow = primaryIn ? flowOutputs[primaryIn.source] : undefined;
    const evalCtx = buildTraceCtx(primaryFlow ?? primaryOut);

    try {
      switch (node.type) {
        case 'excel_input': {
          const cfg = ExcelInputConfigSchema.parse(node.data.config);
          const out = {
            fileName: cfg.fileName ?? 'spreadsheet',
            sheetName: cfg.sheetName ?? '',
            columns: cfg.columns,
            rows: cfg.rows,
            items: cfg.rows,
          };
          nodeOutputs[node.id] = out;
          flowOutputs[node.id] = deriveFlowOutput('excel_input', out);
          const srcEntry = sourceTables.find((t) => t.nodeId === node.id);
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `${cfg.rows.length} total row(s)${
              selectedRefId && srcEntry
                ? ` · ${srcEntry.matchedRowCount} row(s) match "${selectedRefId}"`
                : ''
            }`,
            outputSample: redactSecretsDeep(
              srcEntry ? srcEntry.matchedRows : cfg.rows.slice(0, 3),
              extraSecrets
            ),
          });
          break;
        }

        case 'manual_form': {
          const cfg = ManualFormConfigSchema.parse(node.data.config);
          let record: Record<string, unknown> = {};
          if (cfg.mode === 'json') {
            record = JSON.parse(cfg.rawJson || '{}') as Record<string, unknown>;
          } else {
            for (const f of cfg.fields) {
              if (!f.name.trim()) continue;
              if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
              else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
              else record[f.name] = f.value;
            }
          }
          const out = { ...record, item: record, items: [record], rows: [record] };
          nodeOutputs[node.id] = out;
          flowOutputs[node.id] = record;
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `1 manual payload (${Object.keys(record).length} field(s))`,
            outputSample: redactSecretsDeep(record, extraSecrets),
          });
          break;
        }

        case 'field_mapper': {
          const cfg = FieldMapperConfigSchema.parse(node.data.config);
          const isMulti =
            cfg.inputPorts.length > 0 ||
            cfg.arrayMappings.length > 0 ||
            Boolean(cfg.primaryKeyColumn?.trim());

          if (isMulti) {
            const tables: Record<string, MapperTableInput> = {};
            for (const port of cfg.inputPorts) {
              tables[port.id] = {
                portId: port.id,
                label: port.label || port.id,
                columns: [],
                rows: [],
              };
            }
            for (const e of incoming) {
              const portId =
                (e.targetHandle && e.targetHandle !== '__add_port__' ? e.targetHandle : undefined) ??
                cfg.primaryPortId ??
                cfg.inputPorts[0]?.id ??
                e.source;
              const extracted = extractTableForPreview(nodeOutputs[e.source]);
              if (tables[portId]) {
                tables[portId].rows = [...tables[portId].rows, ...extracted.rows];
                tables[portId].columns = Array.from(
                  new Set([...tables[portId].columns, ...extracted.columns])
                );
              } else {
                tables[portId] = {
                  portId,
                  label: nodeById.get(e.source)?.data.label || portId,
                  columns: extracted.columns,
                  rows: extracted.rows,
                };
              }
            }
            const mapped = applyMultiTableFieldMappings(tables, cfg);
            for (const r of mapped.results) addRefId(r.primaryKey);
            const matched = matchItemToRefId(mapped.items, selectedRefId);
            const out = {
              ...(mapped.items[0] ?? {}),
              item: matched.item ?? mapped.items[0],
              items: mapped.items,
              rows: mapped.items,
              diagnostics: mapped.diagnostics,
            };
            nodeOutputs[node.id] = out;
            flowOutputs[node.id] = matched.item ?? mapped.items[0];
            const cleanSample = redactSecretsDeep(matched.item ?? mapped.items[0] ?? null, extraSecrets);
            const arrayLengths = getArrayLengths(cleanSample);
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: mapped.fatalKeyErrors.length > 0 ? 'error' : 'simulated',
              summary: `Assembled ${mapped.items.length} payload(s)${
                Object.keys(arrayLengths).length > 0
                  ? ` · ${Object.entries(arrayLengths)
                      .map(([k, v]) => `${k}[${v}]`)
                      .join(', ')}`
                  : ''
              }`,
              reason: mapped.fatalKeyErrors.length > 0 ? mapped.fatalKeyErrors[0] : undefined,
              outputSample: cleanSample,
              arrayLengths,
              diagnosticsSummary: {
                payloadCount: mapped.diagnostics.payloadCount,
                emptyPrimaryKeys: mapped.diagnostics.emptyPrimaryKeys.length,
                duplicatePrimaryKeys: mapped.diagnostics.duplicatePrimaryKeys.length,
                orphanChildRows: mapped.diagnostics.orphanChildRows.length,
                parentsWithoutChildren: mapped.diagnostics.parentsWithoutChildren.length,
              },
            });
          } else {
            const extracted = extractTableForPreview(primaryOut);
            const mapped = applyFieldMappings(extracted.rows, cfg);
            const matched = matchItemToRefId(mapped.items, selectedRefId);
            const out = {
              ...(mapped.items[0] ?? {}),
              item: matched.item ?? mapped.items[0],
              items: mapped.items,
              rows: mapped.items,
            };
            nodeOutputs[node.id] = out;
            flowOutputs[node.id] = matched.item ?? mapped.items[0];
            const cleanSample = redactSecretsDeep(matched.item ?? mapped.items[0] ?? null, extraSecrets);
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'simulated',
              summary: `Mapped ${mapped.items.length} row(s)`,
              outputSample: cleanSample,
              arrayLengths: getArrayLengths(cleanSample),
            });
          }
          break;
        }

        case 'sql_query': {
          const cfg = SqlQueryConfigSchema.parse(node.data.config);
          const tablesByPort = new Map<string, SqlTableInput>();
          const usedAliases = new Set<string>();
          for (const port of cfg.inputPorts) {
            const alias = port.alias.trim() || sanitizeSqlAlias(port.label || port.id, usedAliases);
            usedAliases.add(alias.toLowerCase());
            tablesByPort.set(port.id, {
              portId: port.id,
              alias,
              label: port.label || alias,
              columns: [],
              rows: [],
              joinKeyColumn: port.joinKeyColumn,
            });
          }
          for (const e of incoming) {
            const portId =
              (e.targetHandle && e.targetHandle !== '__add_port__' ? e.targetHandle : undefined) ??
              cfg.primaryPortId ??
              cfg.inputPorts[0]?.id ??
              e.source;
            const extracted = extractTableForPreview(nodeOutputs[e.source]);
            const existing = tablesByPort.get(portId);
            if (existing) {
              existing.rows = [...existing.rows, ...extracted.rows];
              existing.columns = Array.from(new Set([...existing.columns, ...extracted.columns]));
            } else {
              const alias = sanitizeSqlAlias(nodeById.get(e.source)?.data.label || portId, usedAliases);
              usedAliases.add(alias.toLowerCase());
              tablesByPort.set(portId, {
                portId,
                alias,
                label: nodeById.get(e.source)?.data.label || alias,
                columns: extracted.columns,
                rows: extracted.rows,
              });
            }
          }
          const tables = Array.from(tablesByPort.values());
          const sqlRes = await runSandboxedSqlQuery({
            sql: cfg.sql,
            tables,
            dialect: cfg.dialect,
            parseJsonColumns: cfg.parseJsonColumns,
            omitNullFields: cfg.omitNullFields,
            timeoutMs: Math.min(cfg.timeoutMs, 5000),
            maxRows: cfg.maxRows,
          });
          const { diagnostics, fatalKeyErrors } = computeSqlQueryDiagnostics(tables, cfg, sqlRes.items);
          if (diagnostics.outputKeyColumn) {
            for (const row of sqlRes.items) addRefId(row[diagnostics.outputKeyColumn]);
          }
          const matched = matchItemToRefId(sqlRes.items, selectedRefId);
          const out = {
            ...(sqlRes.items[0] ?? {}),
            item: matched.item ?? sqlRes.items[0],
            items: sqlRes.items,
            rows: sqlRes.items,
            columns: sqlRes.columns,
            rowCount: sqlRes.rowCount,
            diagnostics,
          };
          nodeOutputs[node.id] = out;
          flowOutputs[node.id] = matched.item ?? sqlRes.items[0];
          const cleanSample = redactSecretsDeep(matched.item ?? sqlRes.items[0] ?? null, extraSecrets);
          const arrayLengths = getArrayLengths(cleanSample);
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: fatalKeyErrors.length > 0 ? 'error' : 'simulated',
            summary: `SQL returned ${sqlRes.rowCount} payload(s) in ${sqlRes.durationMs}ms${
              Object.keys(arrayLengths).length > 0
                ? ` · ${Object.entries(arrayLengths)
                    .map(([k, v]) => `${k}[${v}]`)
                    .join(', ')}`
                : ''
            }`,
            reason: fatalKeyErrors.length > 0 ? fatalKeyErrors[0] : undefined,
            outputSample: cleanSample,
            arrayLengths,
            diagnosticsSummary: {
              payloadCount: diagnostics.payloadCount,
              emptyPrimaryKeys: diagnostics.emptyPrimaryKeys.length,
              duplicatePrimaryKeys: diagnostics.duplicatePrimaryKeys.length,
              orphanChildRows: diagnostics.orphanChildRows.length,
              parentsWithoutChildren: diagnostics.parentsWithoutChildren.length,
            },
          });
          break;
        }

        case 'set_fields': {
          const cfg = SetFieldsConfigSchema.parse(node.data.config);
          const arr = extractArrayItems(primaryOut);
          if (arr.length > 0) {
            const mapped = arr.map((it) => applySetFieldsPreview(cfg, it, buildTraceCtx(it)));
            const matched = matchItemToRefId(mapped, selectedRefId);
            const out = { ...(mapped[0] ?? {}), item: matched.item ?? mapped[0], items: mapped, rows: mapped };
            nodeOutputs[node.id] = out;
            flowOutputs[node.id] = matched.item ?? mapped[0];
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'simulated',
              summary: `Transformed ${mapped.length} item(s)`,
              outputSample: redactSecretsDeep(matched.item ?? mapped[0], extraSecrets),
            });
          } else {
            const res = applySetFieldsPreview(cfg, primaryFlow ?? primaryOut, evalCtx);
            nodeOutputs[node.id] = res;
            flowOutputs[node.id] = res;
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'simulated',
              summary: `Set ${cfg.fields.length} field(s)`,
              outputSample: redactSecretsDeep(res, extraSecrets),
            });
          }
          break;
        }

        case 'code': {
          const cfg = CodeNodeConfigSchema.parse(node.data.config);
          const { inputs: resolvedInputs } = resolveCodeInputs(cfg.inputs, evalCtx);
          const effectiveMode = isLegacyPerItemCodeConfig(cfg) ? 'per_item' : 'all_items';
          const inputItems = extractArrayItems(primaryOut);
          const codeRes = await runUserCode({
            language: cfg.language,
            mode: effectiveMode,
            code: cfg.code,
            timeoutMs: Math.min(cfg.timeoutMs, 5000),
            inputs: resolvedInputs,
            items: inputItems.length > 0 ? inputItems : primaryFlow ? [primaryFlow] : [],
            nodes: nodeOutputs,
            context: evalCtx,
          });
          const arr = Array.isArray(codeRes.result) ? codeRes.result : [codeRes.result];
          const matched = matchItemToRefId(arr, selectedRefId);
          nodeOutputs[node.id] = codeRes.result ?? null;
          flowOutputs[node.id] = matched.item ?? codeRes.result;
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `Simulated ${cfg.language} code (${codeRes.durationMs}ms)`,
            outputSample: redactSecretsDeep(matched.item ?? codeRes.result, extraSecrets),
            arrayLengths: getArrayLengths(matched.item ?? codeRes.result),
          });
          break;
        }

        case 'if_condition': {
          const cfg = IfConditionConfigSchema.parse(node.data.config);
          const passed = evaluateIfCondition(cfg, evalCtx);
          const branch = passed ? 'true' : 'false';
          nodeOutputs[node.id] = { passed, branch };
          flowOutputs[node.id] = primaryFlow ?? primaryOut;
          const offHandle = passed ? 'false' : 'true';
          for (const e of graph.edges) {
            if (e.source === node.id && e.sourceHandle === offHandle) disabledEdges.add(e.id);
          }
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `Evaluated → ${branch.toUpperCase()}`,
            outputSample: { passed, branch },
          });
          break;
        }

        case 'switch': {
          const cfg = SwitchConfigSchema.parse(node.data.config);
          const sw = evaluateSwitchNode(cfg, evalCtx);
          nodeOutputs[node.id] = sw;
          flowOutputs[node.id] = primaryFlow ?? primaryOut;
          for (const e of graph.edges) {
            if (e.source === node.id && (e.sourceHandle || 'default') !== sw.matchedHandle) {
              disabledEdges.add(e.id);
            }
          }
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `Matched case "${sw.matchedLabel}"`,
            outputSample: redactSecretsDeep(sw, extraSecrets),
          });
          break;
        }

        case 'loop': {
          const cfg = LoopConfigSchema.parse(node.data.config);
          let items: unknown[] = [];
          if (cfg.sourceExpression?.trim()) {
            const val = resolveExpressionValue(cfg.sourceExpression, evalCtx);
            items = Array.isArray(val) ? val : extractArrayItems(val);
          } else {
            items = extractArrayItems(primaryOut);
          }
          const matched = matchItemToRefId(items, selectedRefId);
          const sampleItem = matched.item;
          const loopOut = {
            items,
            total: items.length,
            sampledIndex: matched.index,
            item: sampleItem,
          };
          nodeOutputs[node.id] = loopOut;
          flowOutputs[node.id] = sampleItem;

          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `Loop over ${items.length} item(s) — tracing sample #${matched.index + 1}${
              selectedRefId ? ` (${selectedRefId})` : ''
            }`,
            outputSample: redactSecretsDeep(sampleItem, extraSecrets),
            arrayLengths: getArrayLengths(sampleItem),
          });

          // Trace direct body nodes for this single sample item
          const scope = scopeByLoopId.get(node.id);
          if (scope && sampleItem !== undefined) {
            const loopState = {
              item: sampleItem,
              index: Math.max(0, matched.index),
              rowNumber: Math.max(0, matched.index) + 1,
              total: items.length,
              originalRow: sampleItem,
              depth: scope.depth,
            };
            const iterOutputs: Record<string, unknown> = { ...nodeOutputs, [node.id]: loopState };
            const iterFlow: Record<string, unknown> = { ...flowOutputs, [node.id]: sampleItem };
            const iterDisabled = new Set<string>(disabledEdges);

            const bodyNodes = scope.bodyNodeIds
              .map((bid) => nodeById.get(bid))
              .filter((n): n is WorkflowNode => Boolean(n && n.type !== 'sticky_note'))
              .sort((a, b) => (numMap[a.id] ?? 999) - (numMap[b.id] ?? 999));

            for (const bNode of bodyNodes) {
              const bInAll = graph.edges.filter((e) => e.target === bNode.id);
              const bIn = bInAll.filter((e) => !iterDisabled.has(e.id));
              if (bInAll.length > 0 && bIn.length === 0) {
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'skipped',
                  summary: 'Skipped (inactive branch inside Loop)',
                });
                continue;
              }
              if (bNode.data.disabled) {
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'skipped',
                  summary: 'Skipped (muted node inside Loop)',
                });
                continue;
              }

              const srcEdge = bIn[0];
              const stepInput = srcEdge ? (iterFlow[srcEdge.source] ?? iterOutputs[srcEdge.source]) : sampleItem;
              const iterCtx: Record<string, unknown> = {
                input: stepInput,
                $input: stepInput,
                loop: loopState,
              };
              for (const [nid, out] of Object.entries(iterOutputs)) {
                const nd = nodeById.get(nid);
                if (nd) registerContextAliases(iterCtx, nd, out);
              }

              if (bNode.type === 'http_request') {
                const httpStep = previewHttpNode(bNode, iterCtx, stepInput);
                steps.push(httpStep);
                iterOutputs[bNode.id] = { ok: true, status: 0, previewOnly: true, body: httpStep.outputSample };
                iterFlow[bNode.id] = iterOutputs[bNode.id];
              } else if (bNode.type === 'db_operation') {
                const dbStep = previewDbNode(bNode, iterCtx);
                steps.push(dbStep);
                iterOutputs[bNode.id] = { ok: true, previewOnly: true, rows: [] };
                iterFlow[bNode.id] = iterOutputs[bNode.id];
              } else if (bNode.type === 'if_condition') {
                const ifCfg = IfConditionConfigSchema.parse(bNode.data.config);
                const passed = evaluateIfCondition(ifCfg, iterCtx);
                const branch = passed ? 'true' : 'false';
                iterOutputs[bNode.id] = { passed, branch };
                iterFlow[bNode.id] = stepInput;
                const off = passed ? 'false' : 'true';
                for (const e of graph.edges) {
                  if (e.source === bNode.id && e.sourceHandle === off) iterDisabled.add(e.id);
                }
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'simulated',
                  summary: `Evaluated → ${branch.toUpperCase()}`,
                  outputSample: { passed, branch },
                });
              } else if (bNode.type === 'switch') {
                const swCfg = SwitchConfigSchema.parse(bNode.data.config);
                const sw = evaluateSwitchNode(swCfg, iterCtx);
                iterOutputs[bNode.id] = sw;
                iterFlow[bNode.id] = stepInput;
                for (const e of graph.edges) {
                  if (e.source === bNode.id && (e.sourceHandle || 'default') !== sw.matchedHandle) {
                    iterDisabled.add(e.id);
                  }
                }
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'simulated',
                  summary: `Matched case "${sw.matchedLabel}"`,
                  outputSample: redactSecretsDeep(sw, extraSecrets),
                });
              } else if (bNode.type === 'set_fields') {
                const sfCfg = SetFieldsConfigSchema.parse(bNode.data.config);
                const sfOut = applySetFieldsPreview(sfCfg, stepInput, iterCtx);
                iterOutputs[bNode.id] = sfOut;
                iterFlow[bNode.id] = sfOut;
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'simulated',
                  summary: `Set ${sfCfg.fields.length} field(s)`,
                  outputSample: redactSecretsDeep(sfOut, extraSecrets),
                });
              } else if (bNode.type === 'field_mapper') {
                const fmCfg = FieldMapperConfigSchema.parse(bNode.data.config);
                const rowObj =
                  stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
                    ? (stepInput as Record<string, unknown>)
                    : { value: stepInput };
                const mapped = applyFieldMappings([rowObj], fmCfg);
                const first = mapped.items[0] ?? {};
                iterOutputs[bNode.id] = { ...first, item: first, items: mapped.items };
                iterFlow[bNode.id] = first;
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'simulated',
                  summary: 'Mapped item payload inside Loop',
                  outputSample: redactSecretsDeep(first, extraSecrets),
                  arrayLengths: getArrayLengths(first),
                });
              } else if (bNode.type === 'code') {
                const codeCfg = CodeNodeConfigSchema.parse(bNode.data.config);
                const { inputs: resolvedInputs } = resolveCodeInputs(codeCfg.inputs, iterCtx);
                const res = await runUserCode({
                  language: codeCfg.language,
                  mode: 'per_item',
                  singleItemMode: true,
                  code: codeCfg.code,
                  timeoutMs: Math.min(codeCfg.timeoutMs, 5000),
                  inputs: resolvedInputs,
                  item: stepInput,
                  index: Math.max(0, matched.index),
                  originalRow: sampleItem as Record<string, unknown>,
                  nodes: iterCtx,
                  context: iterCtx,
                });
                iterOutputs[bNode.id] = res.result ?? null;
                iterFlow[bNode.id] = res.result;
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'simulated',
                  summary: `Simulated ${codeCfg.language} code inside Loop (${res.durationMs}ms)`,
                  outputSample: redactSecretsDeep(res.result, extraSecrets),
                });
              } else if (bNode.type === 'wait') {
                const wCfg = WaitConfigSchema.parse(bNode.data.config);
                iterFlow[bNode.id] = stepInput;
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'skipped',
                  summary: `Skipped ${wCfg.delayMs}ms delay in preview`,
                });
              } else {
                const reason = `Node type "${bNode.type}" inside loop is not simulated in zero-side-effect preview.`;
                untestedNodes.push({
                  nodeId: bNode.id,
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  reason,
                });
                steps.push({
                  nodeId: bNode.id,
                  nodeNumber: numMap[bNode.id],
                  nodeLabel: bNode.data.label,
                  nodeType: bNode.type,
                  diffStatus: diffStatusByNodeId.get(bNode.id) ?? 'unchanged',
                  traceStatus: 'untested',
                  summary: `Not simulated in preview (${bNode.type})`,
                  reason,
                });
              }
            }
          }
          break;
        }

        case 'http_request': {
          steps.push(previewHttpNode(node, evalCtx, primaryFlow ?? primaryOut));
          break;
        }

        case 'db_operation': {
          steps.push(previewDbNode(node, evalCtx));
          break;
        }

        case 'wait': {
          const wCfg = WaitConfigSchema.parse(node.data.config);
          flowOutputs[node.id] = primaryFlow ?? primaryOut;
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'skipped',
            summary: `Skipped ${wCfg.delayMs}ms delay in preview`,
          });
          break;
        }

        case 'merge': {
          const mCfg = MergeConfigSchema.parse(node.data.config);
          const items = extractArrayItems(primaryOut);
          nodeOutputs[node.id] = { items, count: items.length, mode: mCfg.mode };
          flowOutputs[node.id] = nodeOutputs[node.id];
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'simulated',
            summary: `Merge (${mCfg.mode}) · ${items.length} item(s)`,
          });
          break;
        }

        case 'export_excel': {
          const reason = 'File export skipped in preview (no files written to disk).';
          untestedNodes.push({
            nodeId: node.id,
            nodeLabel: node.data.label,
            nodeType: node.type,
            reason,
          });
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'preview_only',
            summary: 'Export file skipped in preview',
            reason,
          });
          break;
        }

        case 'custom_node': {
          const cnCfg = CustomNodeInstanceConfigSchema.parse(node.data.config);
          const def = cnCfg.customNodeId ? await getCustomNodeById(ctx, cnCfg.customNodeId) : null;
          if (!def) {
            const reason = `Custom node "${cnCfg.customNodeId || '(unbound)'}" not found.`;
            untestedNodes.push({
              nodeId: node.id,
              nodeLabel: node.data.label,
              nodeType: node.type,
              reason,
            });
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'untested',
              summary: 'Unbound custom node (not tested)',
              reason,
            });
          } else if (def.kind === 'composite') {
            const hasExternal = Boolean(
              def.subGraph?.nodes.some((sn) => sn.type === 'http_request' || sn.type === 'db_operation')
            );
            const reason = hasExternal
              ? `Composite component "${def.name}" contains HTTP/DB nodes — skipped in zero-side-effect preview.`
              : `Composite component "${def.name}" not executed in static trace preview — use DEV dry-run to test inner subgraph.`;
            untestedNodes.push({
              nodeId: node.id,
              nodeLabel: node.data.label,
              nodeType: node.type,
              reason,
            });
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'untested',
              summary: `Composite "${def.name}" (not tested in preview)`,
              reason,
            });
          } else {
            const inputItems = extractArrayItems(primaryOut);
            const codeRes = await runUserCode({
              language: def.language,
              mode: def.mode,
              code: def.code,
              timeoutMs: Math.min(def.timeoutMs, 5000),
              items: inputItems.length > 0 ? inputItems : primaryFlow ? [primaryFlow] : [],
              nodes: nodeOutputs,
              context: evalCtx,
              params: cnCfg.params,
            });
            const arr = Array.isArray(codeRes.result) ? codeRes.result : [codeRes.result];
            const matched = matchItemToRefId(arr, selectedRefId);
            nodeOutputs[node.id] = { items: arr, rows: arr, item: matched.item ?? arr[0], result: codeRes.result };
            flowOutputs[node.id] = matched.item ?? codeRes.result;
            steps.push({
              nodeId: node.id,
              nodeNumber: numMap[node.id],
              nodeLabel: node.data.label,
              nodeType: node.type,
              diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
              traceStatus: 'simulated',
              summary: `Simulated custom node "${def.name}" (${codeRes.durationMs}ms)`,
              outputSample: redactSecretsDeep(matched.item ?? codeRes.result, extraSecrets),
            });
          }
          break;
        }

        default: {
          const reason = `Node type "${node.type}" skipped in preview.`;
          untestedNodes.push({
            nodeId: node.id,
            nodeLabel: node.data.label,
            nodeType: node.type,
            reason,
          });
          steps.push({
            nodeId: node.id,
            nodeNumber: numMap[node.id],
            nodeLabel: node.data.label,
            nodeType: node.type,
            diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
            traceStatus: 'untested',
            summary: `Not tested (${node.type})`,
            reason,
          });
          break;
        }
      }
    } catch (err) {
      const errMsg = redactSecretsDeep(
        err instanceof Error ? err.message : String(err),
        extraSecrets
      );
      untestedNodes.push({
        nodeId: node.id,
        nodeLabel: node.data.label,
        nodeType: node.type,
        reason: `Simulation error: ${errMsg}`,
      });
      steps.push({
        nodeId: node.id,
        nodeNumber: numMap[node.id],
        nodeLabel: node.data.label,
        nodeType: node.type,
        diffStatus: diffStatusByNodeId.get(node.id) ?? 'unchanged',
        traceStatus: 'error',
        summary: `Error: ${errMsg.slice(0, 120)}`,
        reason: errMsg,
      });
    }
  }

  // If no HTTP/DB finalPayloads existed (e.g. transform-only workflow), surface the last field_mapper / sql_query payload
  if (finalPayloads.length === 0) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const st = steps[i];
      if ((st.nodeType === 'field_mapper' || st.nodeType === 'sql_query') && st.outputSample) {
        finalPayloads.push({
          nodeId: st.nodeId,
          nodeLabel: st.nodeLabel,
          nodeType: st.nodeType,
          env,
          payload: st.outputSample,
          arrayLengths: st.arrayLengths ?? {},
        });
        break;
      }
    }
  }

  const testedSummary = {
    simulatedCount: steps.filter((s) => s.traceStatus === 'simulated').length,
    previewOnlyCount: steps.filter((s) => s.traceStatus === 'preview_only').length,
    skippedCount: steps.filter((s) => s.traceStatus === 'skipped').length,
    untestedCount: steps.filter((s) => s.traceStatus === 'untested').length,
    errorCount: steps.filter((s) => s.traceStatus === 'error').length,
  };

  return {
    workflowId: params.workflowId,
    draftId: draftRow?.id ?? null,
    draftRevision: draftRow?.draftRevision ?? null,
    env,
    outboundHttpRequestsSent: 0,
    outboundDbWritesSent: 0,
    selectedReferenceId: selectedRefId,
    availableReferenceIds: availableRefIds.slice(0, 500),
    sourceTables,
    steps,
    finalPayloads,
    testedSummary,
    untestedNodes,
    durationMs: Date.now() - started,
  };
}
