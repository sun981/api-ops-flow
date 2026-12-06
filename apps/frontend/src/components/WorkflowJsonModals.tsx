import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileJson,
  FileUp,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  WorkflowExportBundleSchema,
  type Connection,
  type Project,
  type Workflow,
  type WorkflowExportBundle,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from './SyntaxEditor';

interface ExportWorkflowModalProps {
  open: boolean;
  workflowId: string | null;
  workflowName: string;
  onClose: () => void;
}

export function ExportWorkflowModal({
  open,
  workflowId,
  workflowName,
  onClose,
}: ExportWorkflowModalProps) {
  const [stripRows, setStripRows] = useState(true);
  const [bundle, setBundle] = useState<WorkflowExportBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !workflowId) return;
    setLoading(true);
    void api
      .exportWorkflowJson(workflowId, stripRows)
      .then(setBundle)
      .finally(() => setLoading(false));
  }, [open, workflowId, stripRows]);

  if (!open || !workflowId) return null;

  const jsonText = bundle ? JSON.stringify(bundle, null, 2) : '';

  const handleDownload = () => {
    if (!bundle) return;
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (workflowName || 'workflow').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
    a.href = url;
    a.download = `${safeName}.workflow.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(jsonText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <FileJson className="h-5 w-5 text-indigo-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-50">Export Workflow JSON</h2>
              <p className="text-xs text-slate-400">{workflowName}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                checked={stripRows}
                onChange={(e) => setStripRows(e.target.checked)}
                className="h-4 w-4 accent-indigo-500"
              />
              <span>Strip Excel sample rows (ลบข้อมูลรายชื่อ User/PII เหลือเฉพาะชื่อคอลัมน์)</span>
            </label>

            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" /> API Keys Never Exported
            </span>
          </div>

          {bundle && (
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="rounded-lg bg-slate-800 px-2.5 py-1 text-slate-300">
                Nodes: <strong>{bundle.workflow.graph.nodes.length}</strong>
              </span>
              <span className="rounded-lg bg-slate-800 px-2.5 py-1 text-slate-300">
                Edges: <strong>{bundle.workflow.graph.edges.length}</strong>
              </span>
              <span className="rounded-lg bg-fuchsia-500/15 px-2.5 py-1 text-fuchsia-300">
                Bundled Custom Nodes: <strong>{bundle.customNodes.length}</strong>
              </span>
              <span className="rounded-lg bg-sky-500/15 px-2.5 py-1 text-sky-300">
                Connection Refs: <strong>{bundle.connectionRefs.length}</strong>
              </span>
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-slate-400">Generating JSON bundle...</div>
          ) : (
            <SyntaxEditor value={jsonText} onChange={() => {}} language="json" readOnly height="360px" />
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/70 px-5 py-3">
          <button
            type="button"
            disabled={!bundle}
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied!' : 'Copy JSON'}
          </button>
          <button
            type="button"
            disabled={!bundle}
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Download className="h-3.5 w-3.5" />
            Download .json
          </button>
        </div>
      </div>
    </div>
  );
}

interface ImportWorkflowModalProps {
  open: boolean;
  connections: Connection[];
  projects?: Project[];
  defaultProjectId?: string | null;
  onClose: () => void;
  onImported: (wf: Workflow, stats: { customNodes: number }) => void;
}

export function ImportWorkflowModal({
  open,
  connections,
  projects = [],
  defaultProjectId = null,
  onClose,
  onImported,
}: ImportWorkflowModalProps) {
  const [rawJson, setRawJson] = useState('');
  const [parsedBundle, setParsedBundle] = useState<WorkflowExportBundle | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [nameOverride, setNameOverride] = useState('');
  const [targetProjectId, setTargetProjectId] = useState<string>(defaultProjectId ?? '');
  const [connectionMap, setConnectionMap] = useState<Record<string, string>>({});
  const [autoApproveNodes, setAutoApproveNodes] = useState(false);
  const [importing, setImporting] = useState(false);

  if (!open) return null;

  const tryParseJson = (text: string) => {
    setRawJson(text);
    setParseError(null);
    if (!text.trim()) {
      setParsedBundle(null);
      return;
    }
    try {
      const obj = JSON.parse(text);
      const res = WorkflowExportBundleSchema.safeParse(obj);
      if (!res.success) {
        setParsedBundle(null);
        setParseError('Invalid Workflow JSON Bundle schema (requires schemaVersion "1.0" + workflow.graph)');
        return;
      }
      const b = res.data;
      setParsedBundle(b);
      setNameOverride(b.workflow.name);
      if (defaultProjectId) {
        setTargetProjectId(defaultProjectId);
      } else if (b.workflow.projectName) {
        const matchedProj = projects.find(
          (p) => p.name.trim().toLowerCase() === b.workflow.projectName!.trim().toLowerCase()
        );
        setTargetProjectId(matchedProj?.id ?? '');
      } else {
        setTargetProjectId('');
      }

      // Auto-match connections by ID or name
      const map: Record<string, string> = {};
      for (const ref of b.connectionRefs) {
        const match =
          connections.find((c) => c.id === ref.id) ??
          connections.find((c) => c.name.trim().toLowerCase() === ref.name.trim().toLowerCase());
        if (match) map[ref.id] = match.id;
      }
      setConnectionMap(map);
    } catch (err) {
      setParsedBundle(null);
      setParseError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleFile = async (file: File) => {
    const text = await file.text();
    tryParseJson(text);
  };

  const handleImport = async () => {
    if (!parsedBundle) return;
    setImporting(true);
    try {
      const res = await api.importWorkflowJson({
        bundle: parsedBundle,
        nameOverride: nameOverride.trim() || undefined,
        projectId: targetProjectId || null,
        connectionMap,
        importCustomNodesAsApproved: autoApproveNodes,
      });
      onImported(res.item, { customNodes: res.importedCustomNodesCount });
      setRawJson('');
      setParsedBundle(null);
      onClose();
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <FileUp className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-50">Import Workflow JSON</h2>
              <p className="text-xs text-slate-400">
                อัปโหลดไฟล์ `.workflow.json` หรือวาง JSON จากเครื่องอื่น / AI Agent
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25">
              <FileUp className="h-3.5 w-3.5" />
              Choose .json File
              <input
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                  e.target.value = '';
                }}
              />
            </label>
            <span className="text-[11px] text-slate-400">หรือวาง JSON ในช่องด้านล่างได้เลย</span>
          </div>

          <SyntaxEditor
            value={rawJson}
            onChange={tryParseJson}
            language="json"
            height="210px"
            placeholder='{ "schemaVersion": "1.0", "workflow": { ... } }'
          />

          {parseError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-rose-300">
              {parseError}
            </div>
          )}

          {parsedBundle && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-slate-400">Workflow Name</label>
                  <input
                    value={nameOverride}
                    onChange={(e) => setNameOverride(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Project</label>
                  <select
                    value={targetProjectId}
                    onChange={(e) => setTargetProjectId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="">Unassigned</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="rounded bg-slate-800 px-2 py-1 text-slate-300">
                  {parsedBundle.workflow.graph.nodes.length} nodes
                </span>
                <span className="rounded bg-fuchsia-500/15 px-2 py-1 text-fuchsia-300">
                  {parsedBundle.customNodes.length} custom node(s)
                </span>
                {parsedBundle.workflow.projectName && (
                  <span className="rounded bg-indigo-500/15 px-2 py-1 text-indigo-300">
                    Exported from: {parsedBundle.workflow.projectName}
                  </span>
                )}
              </div>

              {parsedBundle.connectionRefs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-300">
                    Map Connections to Local Environment:
                  </div>
                  {parsedBundle.connectionRefs.map((ref) => (
                    <div key={ref.id} className="flex items-center gap-2">
                      <span className="w-48 truncate text-slate-300">
                        {ref.name}{' '}
                        <span className="font-mono text-[10px] text-slate-500">
                          ({ref.headerKeys.join(', ') || 'no headers'})
                        </span>
                      </span>
                      <span className="text-slate-500">→</span>
                      <select
                        value={connectionMap[ref.id] ?? ''}
                        onChange={(e) =>
                          setConnectionMap((prev) => ({ ...prev, [ref.id]: e.target.value }))
                        }
                        className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value="">-- Keep original / Unbound --</option>
                        {connections.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}

              {parsedBundle.customNodes.length > 0 && (
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={autoApproveNodes}
                    onChange={(e) => setAutoApproveNodes(e.target.checked)}
                    className="accent-fuchsia-500"
                  />
                  Auto-approve bundled Custom Nodes (ไม่ติ๊ก = นำเข้าเป็น Pending Review เพื่อตรวจโค้ดก่อน)
                </label>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/70 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!parsedBundle || importing}
            onClick={() => void handleImport()}
            className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            {importing ? 'Importing...' : 'Import Workflow'}
          </button>
        </div>
      </div>
    </div>
  );
}
