import { useEffect, useMemo, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';
import { Blocks, Loader2, Plus, Trash2, X } from 'lucide-react';
import {
  UNSUPPORTED_COMPOSITE_NODE_TYPES,
  type ComponentPort,
  type CustomNodeDefinition,
  type CustomNodeParam,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import { api } from '../api/client';
import type { CanvasNodeData } from './WorkflowNodeCard';

export interface GroupComponentResult {
  componentDef: CustomNodeDefinition;
  centerPos: { x: number; y: number };
  externalIncomingRemap: Array<{ edge: Edge; targetPortId: string }>;
  externalOutgoingRemap: Array<{ edge: Edge; sourcePortId: string }>;
}

interface GroupToComponentModalProps {
  open: boolean;
  selectedNodes: Node<CanvasNodeData>[];
  allEdges: Edge[];
  onClose: () => void;
  onCreated: (result: GroupComponentResult) => void;
}

const PORT_COLORS = ['emerald', 'indigo', 'amber', 'rose', 'sky', 'violet', 'cyan'];

export function GroupToComponentModal({
  open,
  selectedNodes,
  allEdges,
  onClose,
  onCreated,
}: GroupToComponentModalProps) {
  const [name, setName] = useState('Custom DB / API Component');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<CustomNodeDefinition['category']>('Action');
  const [inputPorts, setInputPorts] = useState<ComponentPort[]>([
    { id: 'in', label: 'In', description: '', color: 'indigo' },
  ]);
  const [outputPorts, setOutputPorts] = useState<ComponentPort[]>([
    { id: 'out', label: 'Out', description: '', color: 'emerald' },
  ]);
  const [paramsSchema, setParamsSchema] = useState<CustomNodeParam[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedIds = useMemo(() => new Set(selectedNodes.map((n) => n.id)), [selectedNodes]);
  const unsupportedNodes = useMemo(
    () => selectedNodes.filter((n) => UNSUPPORTED_COMPOSITE_NODE_TYPES.has(n.data.nodeType)),
    [selectedNodes]
  );

  // Analyze boundary edges entering & leaving the selected cluster
  const boundary = useMemo(() => {
    const incoming = allEdges.filter(
      (e) => !selectedIds.has(e.source) && selectedIds.has(e.target)
    );
    const outgoing = allEdges.filter(
      (e) => selectedIds.has(e.source) && !selectedIds.has(e.target)
    );
    const internal = allEdges.filter(
      (e) => selectedIds.has(e.source) && selectedIds.has(e.target)
    );
    return { incoming, outgoing, internal };
  }, [allEdges, selectedIds]);

  useEffect(() => {
    if (!open || selectedNodes.length === 0) return;
    setError(null);
    const firstLabel = selectedNodes[0]?.data.label ?? 'Component';
    setName(`${firstLabel} Component`);
    setDescription(`Grouped from ${selectedNodes.length} workflow node(s)`);

    // Auto-detect distinct input targets
    const uniqueInTargets = Array.from(new Set(boundary.incoming.map((e) => e.target)));
    if (uniqueInTargets.length <= 1) {
      setInputPorts([{ id: 'in', label: 'In', description: '', color: 'indigo' }]);
    } else {
      setInputPorts(
        uniqueInTargets.map((tid, idx) => {
          const n = selectedNodes.find((x) => x.id === tid);
          return {
            id: idx === 0 ? 'in' : `in_${idx + 1}`,
            label: n?.data.label.slice(0, 14) || `In ${idx + 1}`,
            description: `Wired to ${n?.data.label ?? tid}`,
            color: PORT_COLORS[idx % PORT_COLORS.length],
          };
        })
      );
    }

    // Auto-detect distinct output sources / handles
    const outKeys: Array<{ source: string; sourceHandle: string | null }> = [];
    const seenOut = new Set<string>();
    for (const e of boundary.outgoing) {
      const k = `${e.source}::${e.sourceHandle ?? ''}`;
      if (!seenOut.has(k)) {
        seenOut.add(k);
        outKeys.push({ source: e.source, sourceHandle: e.sourceHandle ?? null });
      }
    }
    if (outKeys.length <= 1) {
      setOutputPorts([{ id: 'out', label: 'Out', description: '', color: 'emerald' }]);
    } else {
      setOutputPorts(
        outKeys.map((ok, idx) => {
          const h = ok.sourceHandle;
          const id =
            h === 'true'
              ? 'success'
              : h === 'false'
                ? 'error'
                : h
                  ? h.replace(/[^a-zA-Z0-9_]/g, '_')
                  : `out_${idx + 1}`;
          const label =
            h === 'true'
              ? 'Success'
              : h === 'false'
                ? 'Error'
                : h
                  ? h.toUpperCase()
                  : `Out ${idx + 1}`;
          const color = h === 'true' ? 'emerald' : h === 'false' ? 'rose' : PORT_COLORS[idx % PORT_COLORS.length];
          return { id, label, description: '', color };
        })
      );
    }
    setParamsSchema([]);
  }, [boundary.incoming, boundary.outgoing, open, selectedNodes]);

  if (!open) return null;

  const handleCreate = async () => {
    if (!name.trim() || selectedNodes.length === 0) return;
    if (unsupportedNodes.length > 0) {
      setError(
        `Cannot group unsupported node type(s) into a Composite Component: ${unsupportedNodes
          .map((n) => `"${n.data.label}" (${n.data.nodeType})`)
          .join(', ')}`
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Compute bounding box of selected nodes
      const minX = Math.min(...selectedNodes.map((n) => n.position.x));
      const minY = Math.min(...selectedNodes.map((n) => n.position.y));
      const maxX = Math.max(...selectedNodes.map((n) => n.position.x));
      const avgX = selectedNodes.reduce((s, n) => s + n.position.x, 0) / selectedNodes.length;
      const avgY = selectedNodes.reduce((s, n) => s + n.position.y, 0) / selectedNodes.length;

      const cleanInPorts = inputPorts.filter((p) => p.id.trim());
      const finalInPorts: ComponentPort[] =
        cleanInPorts.length > 0
          ? cleanInPorts
          : [{ id: 'in', label: 'In', description: '', color: 'indigo' }];

      const cleanOutPorts = outputPorts.filter((p) => p.id.trim());
      const finalOutPorts: ComponentPort[] =
        cleanOutPorts.length > 0
          ? cleanOutPorts
          : [{ id: 'out', label: 'Out', description: '', color: 'emerald' }];

      const innerNodes: WorkflowNode[] = selectedNodes.map((n) => ({
        id: n.id,
        type: n.data.nodeType,
        position: {
          x: Math.round(n.position.x - minX + 340),
          y: Math.round(n.position.y - minY + 120),
        },
        data: {
          label: n.data.label,
          ...(n.data.disabled ? { disabled: true } : {}),
          config: structuredClone(n.data.config),
        },
      }));

      const innerEdges: WorkflowEdge[] = boundary.internal.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
        label: typeof e.label === 'string' ? e.label : undefined,
      }));

      // Add Component Input node on the left
      const cinId = 'cin_1';
      innerNodes.unshift({
        id: cinId,
        type: 'component_input',
        position: { x: 40, y: 160 },
        data: {
          label: 'Component Input',
          config: {
            ports: finalInPorts,
            sampleInput: {},
          },
        },
      });

      // Connect Component Input -> entry nodes
      const externalIncomingRemap: Array<{ edge: Edge; targetPortId: string }> = [];
      const uniqueInTargets = Array.from(new Set(boundary.incoming.map((e) => e.target)));
      if (uniqueInTargets.length > 0) {
        uniqueInTargets.forEach((tid, idx) => {
          const port = finalInPorts[Math.min(idx, finalInPorts.length - 1)];
          innerEdges.push({
            id: `ce_in_${idx}`,
            source: cinId,
            sourceHandle: port.id,
            target: tid,
          });
        });
        for (const edge of boundary.incoming) {
          const tIdx = uniqueInTargets.indexOf(edge.target);
          const port = finalInPorts[Math.min(Math.max(0, tIdx), finalInPorts.length - 1)];
          externalIncomingRemap.push({ edge, targetPortId: port.id });
        }
      } else {
        // Connect cin_1 to selected nodes with no internal incoming edge
        const hasInternalIn = new Set(boundary.internal.map((e) => e.target));
        const roots = selectedNodes.filter((n) => !hasInternalIn.has(n.id));
        roots.forEach((r, idx) => {
          innerEdges.push({
            id: `ce_in_root_${idx}`,
            source: cinId,
            sourceHandle: finalInPorts[0].id,
            target: r.id,
          });
        });
      }

      // Add Component Output node(s) on the right
      const outX = Math.round(maxX - minX + 680);
      const externalOutgoingRemap: Array<{ edge: Edge; sourcePortId: string }> = [];
      const outSourcePairs: Array<{ source: string; sourceHandle: string | null }> = [];
      const seenOutKey = new Set<string>();
      for (const e of boundary.outgoing) {
        const k = `${e.source}::${e.sourceHandle ?? ''}`;
        if (!seenOutKey.has(k)) {
          seenOutKey.add(k);
          outSourcePairs.push({ source: e.source, sourceHandle: e.sourceHandle ?? null });
        }
      }

      finalOutPorts.forEach((port, idx) => {
        const coutId = `cout_${idx + 1}`;
        innerNodes.push({
          id: coutId,
          type: 'component_output',
          position: { x: outX, y: 100 + idx * 170 },
          data: {
            label: `Out: ${port.label || port.id}`,
            config: {
              portId: port.id,
              portLabel: port.label || port.id,
              color: port.color || 'emerald',
              outputExpression: '{{input}}',
            },
          },
        });

        const matchedPair = outSourcePairs[idx];
        if (matchedPair) {
          innerEdges.push({
            id: `ce_out_${idx}`,
            source: matchedPair.source,
            sourceHandle: matchedPair.sourceHandle,
            target: coutId,
          });
        } else if (idx === 0) {
          // Connect leaf nodes (no internal outgoing edge) to first component_output
          const hasInternalOut = new Set(boundary.internal.map((e) => e.source));
          const leaves = selectedNodes.filter((n) => !hasInternalOut.has(n.id));
          if (leaves[0]) {
            innerEdges.push({
              id: `ce_out_leaf_0`,
              source: leaves[0].id,
              target: coutId,
            });
          }
        }
      });

      for (const edge of boundary.outgoing) {
        const pairIdx = outSourcePairs.findIndex(
          (p) => p.source === edge.source && (p.sourceHandle ?? null) === (edge.sourceHandle ?? null)
        );
        const port = finalOutPorts[Math.min(Math.max(0, pairIdx), finalOutPorts.length - 1)];
        externalOutgoingRemap.push({ edge, sourcePortId: port.id });
      }

      const subGraph: WorkflowGraph = { nodes: innerNodes, edges: innerEdges };

      const componentDef = await api.createCustomNode({
        name: name.trim(),
        description: description.trim(),
        kind: 'composite',
        category,
        color: 'emerald',
        paramsSchema: paramsSchema.filter((p) => p.name.trim()),
        inputPorts: finalInPorts,
        outputPorts: finalOutPorts,
        subGraph,
        reviewStatus: 'approved',
      });

      onCreated({
        componentDef,
        centerPos: { x: Math.round(avgX), y: Math.round(avgY) },
        externalIncomingRemap,
        externalOutgoingRemap,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-emerald-500/45 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/90 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
              <Blocks className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-50">
                Group {selectedNodes.length} Nodes into Reusable Component
              </h2>
              <p className="text-[11px] text-slate-400">
                รวมโหนดที่เลือกเป็นกล่อง Component เดียวแบบ ComfyUI Subgraph พร้อมต่อสาย Input/Output อัตโนมัติ
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-slate-400">Component Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. DB: Add Customer (Safe)"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-50 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Category</label>
              <select
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as CustomNodeDefinition['category'])
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-50 outline-none focus:border-emerald-500"
              >
                <option value="Action">Action</option>
                <option value="Transform">Transform</option>
                <option value="Control">Control</option>
                <option value="Input">Input</option>
                <option value="Output">Output</option>
              </select>
            </div>
            <div className="col-span-3">
              <label className="mb-1 block text-slate-400">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="อธิบายหน้าที่ของ Component นี้..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-50 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Input & Output Ports */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-cyan-300">Input Ports ({inputPorts.length})</span>
                <button
                  type="button"
                  onClick={() =>
                    setInputPorts([
                      ...inputPorts,
                      {
                        id: `in_${inputPorts.length + 1}`,
                        label: `In ${inputPorts.length + 1}`,
                        description: '',
                        color: PORT_COLORS[inputPorts.length % PORT_COLORS.length],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-0.5 text-[11px] text-cyan-400 hover:text-cyan-300"
                >
                  <Plus className="h-3 w-3" /> Add
                </button>
              </div>
              {inputPorts.map((p, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    value={p.id}
                    onChange={(e) =>
                      setInputPorts(
                        inputPorts.map((it, i) => (i === idx ? { ...it, id: e.target.value } : it))
                      )
                    }
                    placeholder="id"
                    className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-cyan-200"
                  />
                  <input
                    value={p.label}
                    onChange={(e) =>
                      setInputPorts(
                        inputPorts.map((it, i) =>
                          i === idx ? { ...it, label: e.target.value } : it
                        )
                      )
                    }
                    placeholder="Label"
                    className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-50"
                  />
                  {inputPorts.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setInputPorts(inputPorts.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-emerald-300">
                  Output Ports ({outputPorts.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setOutputPorts([
                      ...outputPorts,
                      {
                        id: `out_${outputPorts.length + 1}`,
                        label: `Out ${outputPorts.length + 1}`,
                        description: '',
                        color: PORT_COLORS[outputPorts.length % PORT_COLORS.length],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-0.5 text-[11px] text-emerald-400 hover:text-emerald-300"
                >
                  <Plus className="h-3 w-3" /> Add
                </button>
              </div>
              {outputPorts.map((p, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    value={p.id}
                    onChange={(e) =>
                      setOutputPorts(
                        outputPorts.map((it, i) => (i === idx ? { ...it, id: e.target.value } : it))
                      )
                    }
                    placeholder="id"
                    className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-emerald-200"
                  />
                  <input
                    value={p.label}
                    onChange={(e) =>
                      setOutputPorts(
                        outputPorts.map((it, i) =>
                          i === idx ? { ...it, label: e.target.value } : it
                        )
                      )
                    }
                    placeholder="Label"
                    className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-50"
                  />
                  <select
                    value={p.color}
                    onChange={(e) =>
                      setOutputPorts(
                        outputPorts.map((it, i) =>
                          i === idx ? { ...it, color: e.target.value } : it
                        )
                      )
                    }
                    className="rounded border border-slate-700 bg-slate-900 px-1 py-1 text-[10px] text-slate-300"
                  >
                    {PORT_COLORS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  {outputPorts.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setOutputPorts(outputPorts.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Exposed Form Parameters */}
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-fuchsia-300">
                Exposed Parameters (accessible via <code className="text-fuchsia-200">{'{{params.*}}'}</code>)
              </span>
              <button
                type="button"
                onClick={() =>
                  setParamsSchema([
                    ...paramsSchema,
                    {
                      name: '',
                      label: '',
                      type: 'string',
                      required: false,
                      defaultValue: '',
                      description: '',
                      options: [],
                    },
                  ])
                }
                className="inline-flex items-center gap-0.5 text-[11px] text-fuchsia-400 hover:text-fuchsia-300"
              >
                <Plus className="h-3 w-3" /> Add Parameter
              </button>
            </div>
            {paramsSchema.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                (Optional) เพิ่มพารามิเตอร์ที่ให้ผู้ใช้งานกรอกบนกล่อง Component เช่น tableName, defaultRole
              </div>
            ) : (
              paramsSchema.map((param, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-1.5">
                  <input
                    value={param.name}
                    onChange={(e) =>
                      setParamsSchema(
                        paramsSchema.map((p, i) =>
                          i === idx ? { ...p, name: e.target.value } : p
                        )
                      )
                    }
                    placeholder="paramName"
                    className="col-span-3 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px]"
                  />
                  <input
                    value={param.label}
                    onChange={(e) =>
                      setParamsSchema(
                        paramsSchema.map((p, i) =>
                          i === idx ? { ...p, label: e.target.value } : p
                        )
                      )
                    }
                    placeholder="Label"
                    className="col-span-3 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px]"
                  />
                  <select
                    value={param.type}
                    onChange={(e) =>
                      setParamsSchema(
                        paramsSchema.map((p, i) =>
                          i === idx
                            ? { ...p, type: e.target.value as CustomNodeParam['type'] }
                            : p
                        )
                      )
                    }
                    className="col-span-2 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px]"
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="select">select</option>
                    <option value="json">json</option>
                  </select>
                  <input
                    value={param.defaultValue}
                    onChange={(e) =>
                      setParamsSchema(
                        paramsSchema.map((p, i) =>
                          i === idx ? { ...p, defaultValue: e.target.value } : p
                        )
                      )
                    }
                    placeholder="Default"
                    className="col-span-3 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => setParamsSchema(paramsSchema.filter((_, i) => i !== idx))}
                    className="col-span-1 flex justify-center text-slate-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          {unsupportedNodes.length > 0 && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-[11px] text-rose-200">
              ไม่สามารถจัดกลุ่มโหนดเหล่านี้เข้า Composite Component ได้:{' '}
              <strong>
                {unsupportedNodes.map((n) => `${n.data.label} (${n.data.nodeType})`).join(', ')}
              </strong>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-400">
            Included nodes:{' '}
            <strong className="text-slate-200">
              {selectedNodes.map((n) => n.data.label).join(', ')}
            </strong>{' '}
            · External incoming edges: <strong>{boundary.incoming.length}</strong> · External
            outgoing edges: <strong>{boundary.outgoing.length}</strong>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/80 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !name.trim() || unsupportedNodes.length > 0}
            onClick={() => void handleCreate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Blocks className="h-3.5 w-3.5" />}
            Create Component & Replace Selection
          </button>
        </div>
      </div>
    </div>
  );
}
