import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  resolveTemplateString,
  type CodeExecutionMode,
  type CodeLanguage,
  type ComponentPort,
  type CustomNodeDefinition,
  type CustomNodeKind,
  type CustomNodeParam,
  type EnvType,
  type ReviewStatus,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { customNodes } from '../db/schema.js';
import { runUserCode } from './codeRunner.js';

const DEFAULT_IN_PORTS: ComponentPort[] = [{ id: 'in', label: 'In', description: '', color: 'indigo' }];
const DEFAULT_OUT_PORTS: ComponentPort[] = [{ id: 'out', label: 'Out', description: '', color: 'indigo' }];

function parsePorts(raw: string | null | undefined, fallback: ComponentPort[]): ComponentPort[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (Array.isArray(parsed) && parsed.length > 0) return parsed as ComponentPort[];
  } catch {
    // ignore
  }
  return fallback;
}

function rowToCustomNode(row: typeof customNodes.$inferSelect): CustomNodeDefinition {
  const kind: CustomNodeKind = row.kind === 'composite' ? 'composite' : 'code';
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind,
    category: row.category as CustomNodeDefinition['category'],
    color: row.color,
    language: row.language as CodeLanguage,
    mode: row.mode as CodeExecutionMode,
    timeoutMs: row.timeoutMs,
    paramsSchema: JSON.parse(row.paramsSchemaJson || '[]') as CustomNodeParam[],
    code: row.code || '',
    inputPorts: parsePorts(row.inputPortsJson, DEFAULT_IN_PORTS),
    outputPorts: parsePorts(row.outputPortsJson, DEFAULT_OUT_PORTS),
    subGraph: row.subGraphJson ? (JSON.parse(row.subGraphJson) as WorkflowGraph) : undefined,
    sampleInput: JSON.parse(row.sampleInputJson || '[]') as unknown[],
    lastTestOutput: row.lastTestOutputJson ? JSON.parse(row.lastTestOutputJson) : undefined,
    reviewStatus: row.reviewStatus as ReviewStatus,
    createdBy: row.createdBy,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listCustomNodes(
  ctx: DbContext,
  statusFilter?: ReviewStatus
): Promise<CustomNodeDefinition[]> {
  const rows = await ctx.db
    .select()
    .from(customNodes)
    .orderBy(desc(customNodes.updatedAt))
    .all();
  const mapped = rows.map(rowToCustomNode);
  return statusFilter ? mapped.filter((n) => n.reviewStatus === statusFilter) : mapped;
}

export async function getCustomNodeById(
  ctx: DbContext,
  id: string
): Promise<CustomNodeDefinition | null> {
  const row = await ctx.db.select().from(customNodes).where(eq(customNodes.id, id)).get();
  return row ? rowToCustomNode(row) : null;
}

export async function createCustomNode(
  ctx: DbContext,
  input: {
    id?: string;
    name: string;
    description?: string;
    kind?: CustomNodeKind;
    category?: CustomNodeDefinition['category'];
    color?: string;
    language?: CodeLanguage;
    mode?: CodeExecutionMode;
    timeoutMs?: number;
    paramsSchema?: CustomNodeParam[];
    code?: string;
    inputPorts?: ComponentPort[];
    outputPorts?: ComponentPort[];
    subGraph?: WorkflowGraph;
    sampleInput?: unknown[];
    reviewStatus?: ReviewStatus;
    createdBy?: string;
    reviewNote?: string;
  }
): Promise<CustomNodeDefinition> {
  const now = new Date().toISOString();
  const kind: CustomNodeKind = input.kind === 'composite' ? 'composite' : 'code';
  const id = input.id ?? `${kind === 'composite' ? 'comp' : 'cnode'}_${nanoid(10)}`;
  const defaultSubGraph: WorkflowGraph | undefined =
    kind === 'composite'
      ? input.subGraph ?? {
          nodes: [
            {
              id: 'cin_1',
              type: 'component_input',
              position: { x: 80, y: 160 },
              data: {
                label: 'Component Input',
                config: {
                  ports: input.inputPorts?.length ? input.inputPorts : DEFAULT_IN_PORTS,
                  sampleInput: {},
                },
              },
            },
            {
              id: 'cout_1',
              type: 'component_output',
              position: { x: 520, y: 160 },
              data: {
                label: 'Component Output',
                config: {
                  portId: (input.outputPorts?.[0]?.id) ?? 'out',
                  portLabel: (input.outputPorts?.[0]?.label) ?? 'Out',
                  color: (input.outputPorts?.[0]?.color) ?? 'emerald',
                  outputExpression: '{{input}}',
                },
              },
            },
          ],
          edges: [
            {
              id: 'ce_init',
              source: 'cin_1',
              sourceHandle: (input.inputPorts?.[0]?.id) ?? 'in',
              target: 'cout_1',
            },
          ],
        }
      : input.subGraph;

  await ctx.db
    .insert(customNodes)
    .values({
      id,
      name: input.name,
      description: input.description ?? '',
      kind,
      category: input.category ?? (kind === 'composite' ? 'Action' : 'Transform'),
      color: input.color ?? (kind === 'composite' ? 'emerald' : 'fuchsia'),
      language: input.language ?? 'javascript',
      mode: input.mode ?? 'all_items',
      timeoutMs: input.timeoutMs ?? 15000,
      paramsSchemaJson: JSON.stringify(input.paramsSchema ?? []),
      code: input.code ?? '',
      inputPortsJson: JSON.stringify(input.inputPorts?.length ? input.inputPorts : DEFAULT_IN_PORTS),
      outputPortsJson: JSON.stringify(input.outputPorts?.length ? input.outputPorts : DEFAULT_OUT_PORTS),
      subGraphJson: defaultSubGraph ? JSON.stringify(defaultSubGraph) : null,
      sampleInputJson: JSON.stringify(input.sampleInput ?? []),
      lastTestOutputJson: null,
      reviewStatus: input.reviewStatus ?? 'approved',
      createdBy: input.createdBy ?? 'human',
      reviewNote: input.reviewNote ?? '',
      createdAt: now,
      updatedAt: now,
    })
    .run();

  return (await getCustomNodeById(ctx, id))!;
}

export async function updateCustomNode(
  ctx: DbContext,
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    kind: CustomNodeKind;
    category: CustomNodeDefinition['category'];
    color: string;
    language: CodeLanguage;
    mode: CodeExecutionMode;
    timeoutMs: number;
    paramsSchema: CustomNodeParam[];
    code: string;
    inputPorts: ComponentPort[];
    outputPorts: ComponentPort[];
    subGraph: WorkflowGraph;
    sampleInput: unknown[];
    reviewStatus: ReviewStatus;
    reviewNote: string;
  }>
): Promise<CustomNodeDefinition | null> {
  const existing = await ctx.db.select().from(customNodes).where(eq(customNodes.id, id)).get();
  if (!existing) return null;

  const now = new Date().toISOString();
  await ctx.db
    .update(customNodes)
    .set({
      name: patch.name ?? existing.name,
      description: patch.description ?? existing.description,
      kind: patch.kind ?? existing.kind,
      category: patch.category ?? existing.category,
      color: patch.color ?? existing.color,
      language: patch.language ?? existing.language,
      mode: patch.mode ?? existing.mode,
      timeoutMs: patch.timeoutMs ?? existing.timeoutMs,
      paramsSchemaJson:
        patch.paramsSchema !== undefined
          ? JSON.stringify(patch.paramsSchema)
          : existing.paramsSchemaJson,
      code: patch.code !== undefined ? patch.code : existing.code,
      inputPortsJson:
        patch.inputPorts !== undefined
          ? JSON.stringify(patch.inputPorts.length > 0 ? patch.inputPorts : DEFAULT_IN_PORTS)
          : existing.inputPortsJson,
      outputPortsJson:
        patch.outputPorts !== undefined
          ? JSON.stringify(patch.outputPorts.length > 0 ? patch.outputPorts : DEFAULT_OUT_PORTS)
          : existing.outputPortsJson,
      subGraphJson:
        patch.subGraph !== undefined
          ? JSON.stringify(patch.subGraph)
          : existing.subGraphJson,
      sampleInputJson:
        patch.sampleInput !== undefined
          ? JSON.stringify(patch.sampleInput)
          : existing.sampleInputJson,
      reviewStatus: patch.reviewStatus ?? existing.reviewStatus,
      reviewNote: patch.reviewNote !== undefined ? patch.reviewNote : existing.reviewNote,
      updatedAt: now,
    })
    .where(eq(customNodes.id, id))
    .run();

  return await getCustomNodeById(ctx, id);
}

export async function reviewCustomNode(
  ctx: DbContext,
  id: string,
  status: ReviewStatus,
  reviewNote?: string
): Promise<CustomNodeDefinition | null> {
  return updateCustomNode(ctx, id, {
    reviewStatus: status,
    reviewNote: reviewNote ?? '',
  });
}

export async function deleteCustomNode(ctx: DbContext, id: string): Promise<boolean> {
  const existing = await ctx.db.select().from(customNodes).where(eq(customNodes.id, id)).get();
  if (!existing) return false;
  await ctx.db.delete(customNodes).where(eq(customNodes.id, id)).run();
  return true;
}

export function resolveCustomNodeParams(
  paramsSchema: CustomNodeParam[],
  instanceParams: Record<string, unknown>,
  runtimeContext: Record<string, unknown> = {}
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const field of paramsSchema) {
    let rawVal =
      instanceParams[field.name] !== undefined && instanceParams[field.name] !== ''
        ? instanceParams[field.name]
        : field.defaultValue;

    if (typeof rawVal === 'string' && rawVal.includes('{{')) {
      rawVal = resolveTemplateString(rawVal, runtimeContext);
    }

    if (field.type === 'number') {
      const n = Number(rawVal);
      resolved[field.name] = rawVal === '' || rawVal === undefined || Number.isNaN(n) ? null : n;
    } else if (field.type === 'boolean') {
      if (typeof rawVal === 'boolean') resolved[field.name] = rawVal;
      else resolved[field.name] = ['true', '1', 'yes'].includes(String(rawVal ?? '').toLowerCase());
    } else if (field.type === 'json') {
      if (typeof rawVal === 'string') {
        try {
          resolved[field.name] = rawVal.trim() ? JSON.parse(rawVal) : null;
        } catch {
          resolved[field.name] = rawVal;
        }
      } else {
        resolved[field.name] = rawVal;
      }
    } else {
      resolved[field.name] = rawVal ?? '';
    }
  }
  // Keep any extra ad-hoc params passed in
  for (const [k, v] of Object.entries(instanceParams)) {
    if (!(k in resolved)) resolved[k] = v;
  }
  return resolved;
}

export async function testCustomNode(
  ctx: DbContext,
  id: string,
  overrides?: {
    sampleInput?: unknown[];
    params?: Record<string, unknown>;
    nodes?: Record<string, unknown>;
  }
) {
  const nodeDef = await getCustomNodeById(ctx, id);
  if (!nodeDef) throw new Error(`Custom node "${id}" not found`);

  const items = overrides?.sampleInput ?? nodeDef.sampleInput ?? [];
  const effectiveParams = resolveCustomNodeParams(
    nodeDef.paramsSchema,
    overrides?.params ?? {},
    overrides?.nodes ?? {}
  );

  const runRes = await runUserCode({
    language: nodeDef.language,
    mode: nodeDef.mode,
    code: nodeDef.code,
    timeoutMs: nodeDef.timeoutMs,
    items,
    params: effectiveParams,
    nodes: overrides?.nodes ?? {},
    context: overrides?.nodes ?? {},
  });

  const savedTestRecord = {
    testedAt: new Date().toISOString(),
    durationMs: runRes.durationMs,
    logs: runRes.logs,
    result: runRes.result,
  };

  await ctx.db
    .update(customNodes)
    .set({
      lastTestOutputJson: JSON.stringify(savedTestRecord),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(customNodes.id, id))
    .run();

  return runRes;
}
