import { useState } from 'react';
import { Check, Edit3, FolderKanban, Plus, Trash2, X } from 'lucide-react';
import type { Project, ProjectColor } from '@api-ops/shared';
import { api } from '../api/client';

export const PROJECT_COLORS: ProjectColor[] = [
  'indigo',
  'emerald',
  'sky',
  'amber',
  'rose',
  'violet',
  'cyan',
  'slate',
];

export const PROJECT_COLOR_STYLES: Record<
  ProjectColor,
  { dot: string; badge: string; ring: string }
> = {
  indigo: {
    dot: 'bg-indigo-400',
    badge: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200',
    ring: 'ring-indigo-400',
  },
  emerald: {
    dot: 'bg-emerald-400',
    badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    ring: 'ring-emerald-400',
  },
  sky: {
    dot: 'bg-sky-400',
    badge: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
    ring: 'ring-sky-400',
  },
  amber: {
    dot: 'bg-amber-400',
    badge: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    ring: 'ring-amber-400',
  },
  rose: {
    dot: 'bg-rose-400',
    badge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
    ring: 'ring-rose-400',
  },
  violet: {
    dot: 'bg-violet-400',
    badge: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
    ring: 'ring-violet-400',
  },
  cyan: {
    dot: 'bg-cyan-400',
    badge: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
    ring: 'ring-cyan-400',
  },
  slate: {
    dot: 'bg-slate-400',
    badge: 'border-slate-500/40 bg-slate-500/15 text-slate-200',
    ring: 'ring-slate-400',
  },
};

export function getProjectColorStyle(color?: string) {
  return PROJECT_COLOR_STYLES[(color as ProjectColor) ?? 'indigo'] ?? PROJECT_COLOR_STYLES.indigo;
}

interface ProjectManagerModalProps {
  open: boolean;
  projects: Project[];
  workflowCountByProject: Record<string, number>;
  onClose: () => void;
  onChanged: (opts?: { selectProjectId?: string | null; deletedProjectId?: string }) => Promise<void> | void;
  onNotify?: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function ProjectManagerModal({
  open,
  projects,
  workflowCountByProject,
  onClose,
  onChanged,
  onNotify,
}: ProjectManagerModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<ProjectColor>('indigo');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editColor, setEditColor] = useState<ProjectColor>('indigo');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (!open) return null;

  const handleCreate = async () => {
    const clean = name.trim();
    if (!clean) return;
    setSaving(true);
    setError(null);
    try {
      const created = await api.createProject({
        name: clean,
        description: description.trim(),
        color,
      });
      setName('');
      setDescription('');
      setColor('indigo');
      await onChanged({ selectProjectId: created.id });
      onNotify?.(`Created project "${created.name}"`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (proj: Project) => {
    setEditingId(proj.id);
    setEditName(proj.name);
    setEditDescription(proj.description);
    setEditColor(proj.color);
    setConfirmDeleteId(null);
    setError(null);
  };

  const handleSaveEdit = async () => {
    if (!editingId || !editName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(editingId, {
        name: editName.trim(),
        description: editDescription.trim(),
        color: editColor,
      });
      setEditingId(null);
      await onChanged();
      onNotify?.(`Updated project "${updated.name}"`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update project');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (proj: Project) => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.deleteProject(proj.id);
      setConfirmDeleteId(null);
      await onChanged({ deletedProjectId: proj.id });
      onNotify?.(
        res.unassignedWorkflowCount > 0
          ? `Deleted project "${proj.name}" (${res.unassignedWorkflowCount} workflow(s) moved to Unassigned)`
          : `Deleted project "${proj.name}"`,
        'info'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
              <FolderKanban className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-50">Manage Projects</h2>
              <p className="text-[11px] text-slate-400">
                จัดกลุ่ม Workflow เป็นโปรเจกต์เพื่อกรองและดูแลง่ายขึ้น (Connections / Custom Nodes ยังแชร์ใช้ร่วมกันได้)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-rose-300">
              {error}
            </div>
          )}

          {/* Create new project */}
          <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/80 p-3.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">
              Create New Project
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder="Project name (e.g. HR Migration, ERP Sync)"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-50 outline-none focus:border-indigo-500"
              />
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder="Optional description..."
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">Color:</span>
                {PROJECT_COLORS.map((c) => {
                  const st = PROJECT_COLOR_STYLES[c];
                  return (
                    <button
                      key={c}
                      type="button"
                      title={c}
                      onClick={() => setColor(c)}
                      className={`h-5 w-5 rounded-full ${st.dot} transition ${
                        color === c ? `ring-2 ring-offset-2 ring-offset-slate-950 ${st.ring}` : 'opacity-65 hover:opacity-100'
                      }`}
                    />
                  );
                })}
              </div>
              <button
                type="button"
                disabled={saving || !name.trim()}
                onClick={() => void handleCreate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" /> Create Project
              </button>
            </div>
          </div>

          {/* Existing projects list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Projects ({projects.length})
              </span>
              <span className="text-[10px] text-slate-500">
                การลบ Project จะย้าย Workflow ข้างในกลับไป Unassigned อย่างปลอดภัย
              </span>
            </div>

            {projects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-slate-500">
                ยังไม่มี Project — สร้างด้านบนเพื่อเริ่มจัดหมวดหมู่ Workflow ได้เลย
              </div>
            ) : (
              <div className="space-y-1.5">
                {projects.map((proj) => {
                  const st = getProjectColorStyle(proj.color);
                  const count = workflowCountByProject[proj.id] ?? proj.workflowCount ?? 0;
                  const isEditing = editingId === proj.id;
                  const isConfirmingDel = confirmDeleteId === proj.id;

                  if (isEditing) {
                    return (
                      <div
                        key={proj.id}
                        className="space-y-2 rounded-xl border border-indigo-500/50 bg-slate-950 p-3"
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <input
                            autoFocus
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-50 outline-none focus:border-indigo-500"
                          />
                          <input
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            placeholder="Description..."
                            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 outline-none focus:border-indigo-500"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {PROJECT_COLORS.map((c) => {
                              const cst = PROJECT_COLOR_STYLES[c];
                              return (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => setEditColor(c)}
                                  className={`h-4 w-4 rounded-full ${cst.dot} ${
                                    editColor === c
                                      ? `ring-2 ring-offset-2 ring-offset-slate-950 ${cst.ring}`
                                      : 'opacity-60 hover:opacity-100'
                                  }`}
                                />
                              );
                            })}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={saving || !editName.trim()}
                              onClick={() => void handleSaveEdit()}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-45"
                            >
                              <Check className="h-3 w-3" /> Save
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={proj.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={`h-3 w-3 shrink-0 rounded-full ${st.dot}`} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-semibold text-slate-100">{proj.name}</span>
                            <span className="rounded-full border border-slate-700 bg-slate-900 px-1.5 py-0.2 font-mono text-[10px] text-slate-400">
                              {count} workflow{count === 1 ? '' : 's'}
                            </span>
                          </div>
                          {proj.description && (
                            <div className="truncate text-[11px] text-slate-400">{proj.description}</div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {isConfirmingDel ? (
                          <>
                            <span className="mr-1 text-[10px] text-amber-300">
                              {count > 0 ? `ย้าย ${count} wf → Unassigned?` : 'Delete?'}
                            </span>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleDelete(proj)}
                              className="rounded bg-rose-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-500"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded bg-slate-700 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-600"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              title="Edit Project"
                              onClick={() => startEdit(proj)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Delete Project"
                              onClick={() => setConfirmDeleteId(proj.id)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 bg-slate-950/70 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
