import { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  Pin,
  RotateCcw,
  Send,
  Trash2,
  User,
} from 'lucide-react';
import type { WorkflowNodeComment } from '@api-ops/shared';
import { api } from '../api/client';
import { MarkdownViewer } from './MarkdownViewer';

interface NodeCommentsPanelProps {
  workflowId: string | null;
  nodeId: string;
  note: string;
  showNoteOnCanvas: boolean;
  isLocked: boolean;
  canEditNote: boolean;
  canComment: boolean;
  canDeleteComment: boolean;
  comments: WorkflowNodeComment[];
  onChangeNote: (note: string, showNoteOnCanvas: boolean) => void;
  onCommentsChanged: () => void;
  onNotify?: (msg: string) => void;
}

export function NodeCommentsPanel({
  workflowId,
  nodeId,
  note,
  showNoteOnCanvas,
  isLocked,
  canEditNote,
  canComment,
  canDeleteComment,
  comments,
  onChangeNote,
  onCommentsChanged,
  onNotify,
}: NodeCommentsPanelProps) {
  const [newBody, setNewBody] = useState('');
  const [newPinned, setNewPinned] = useState(false);
  const [posting, setPosting] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteMode, setNoteMode] = useState<'preview' | 'edit'>(() =>
    note.trim().length > 0 ? 'preview' : 'edit'
  );

  useEffect(() => {
    setNoteMode(note.trim().length > 0 ? 'preview' : 'edit');
  }, [nodeId]);

  const sortedComments = useMemo(() => {
    const filtered = showResolved ? comments : comments.filter((c) => !c.resolved);
    return [...filtered].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [comments, showResolved]);

  const resolvedCount = useMemo(() => comments.filter((c) => c.resolved).length, [comments]);
  const unresolvedCount = comments.length - resolvedCount;

  const handlePost = async () => {
    if (!workflowId || !newBody.trim()) return;
    setPosting(true);
    try {
      await api.createWorkflowNodeComment(workflowId, {
        nodeId,
        body: newBody.trim(),
        pinned: newPinned,
      });
      setNewBody('');
      setNewPinned(false);
      onCommentsChanged();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to post comment');
    } finally {
      setPosting(false);
    }
  };

  const handlePatch = async (
    commentId: string,
    patch: { body?: string; pinned?: boolean; resolved?: boolean }
  ) => {
    if (!workflowId) return;
    setBusyId(commentId);
    try {
      await api.updateWorkflowNodeComment(workflowId, commentId, patch);
      setEditingId(null);
      onCommentsChanged();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to update comment');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (commentId: string) => {
    if (!workflowId) return;
    setBusyId(commentId);
    try {
      await api.deleteWorkflowNodeComment(workflowId, commentId);
      onCommentsChanged();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to delete comment');
    } finally {
      setBusyId(null);
    }
  };

  const noteReadOnly = isLocked || !canEditNote;

  return (
    <div className="space-y-4">
      {/* Section 1: Node Note (stored in graphJson) */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">
              Node Note (Purpose & Gotchas)
            </div>
            <div className="text-[10px] text-slate-500">
              เก็บไว้ในโหนดโดยตรง — AI Agent อ่านได้ทันทีจาก get_workflow และติดไปกับ Version / Export
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!noteReadOnly && (
              <button
                type="button"
                onClick={() => setNoteMode((m) => (m === 'preview' ? 'edit' : 'preview'))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-indigo-500 hover:text-slate-50"
              >
                {noteMode === 'preview' ? (
                  <>
                    <Edit3 className="h-3 w-3" /> Edit MD
                  </>
                ) : (
                  <>
                    <Eye className="h-3 w-3" /> Preview
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              disabled={noteReadOnly}
              onClick={() => onChangeNote(note, !showNoteOnCanvas)}
              title="ปักหมุดแสดง Note ใต้การ์ดโหนดบน Canvas"
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                showNoteOnCanvas
                  ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
              } disabled:opacity-40`}
            >
              {showNoteOnCanvas ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              {showNoteOnCanvas ? 'Pinned' : 'Pin'}
            </button>
          </div>
        </div>

        {noteMode === 'preview' || noteReadOnly ? (
          <div
            onDoubleClick={() => {
              if (!noteReadOnly) setNoteMode('edit');
            }}
            className="min-h-[60px] rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 cursor-text"
            title={noteReadOnly ? undefined : 'Double-click to edit Markdown note'}
          >
            <MarkdownViewer
              compact
              content={note}
              emptyText="ยังไม่มี Node Note — กด Edit MD เพื่อเขียนคำอธิบาย (รองรับ Markdown)"
            />
          </div>
        ) : (
          <textarea
            rows={4}
            value={note}
            disabled={noteReadOnly}
            onChange={(e) => onChangeNote(e.target.value, showNoteOnCanvas)}
            placeholder="รองรับ Markdown: **ตัวหนา**, `field_name`, - รายการ, - [ ] checklist&#10;เช่น: ยิง `GET` ดึง `_version` ก่อนส่งต่อไปโหนด `PUT`"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
          />
        )}

        {isLocked && (
          <div className="text-[10px] text-amber-400/90">
            Workflow ถูกล็อกอยู่ — แก้ Node Note ไม่ได้ แต่ยังคอมเมนต์ใน Comment Thread ด้านล่างได้ทันที
          </div>
        )}
      </div>

      {/* Section 2: Threaded Comments (DB table — works even when Locked / Approved) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200">
              Comment Thread
            </span>
            <span className="rounded-full bg-sky-500/20 px-1.5 py-0.2 font-mono text-[10px] text-sky-300">
              {unresolvedCount}
            </span>
          </div>
          {resolvedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowResolved((v) => !v)}
              className="text-[10px] text-slate-400 hover:text-slate-200"
            >
              {showResolved ? 'ซ่อน Resolved' : `แสดง Resolved (${resolvedCount})`}
            </button>
          )}
        </div>

        {!workflowId ? (
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-500">
            กรุณาบันทึก Workflow ก่อนใช้งาน Comment Thread
          </div>
        ) : (
          <>
            {sortedComments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-3 py-5 text-center text-[11px] text-slate-500">
                ยังไม่มีคอมเมนต์ในโหนดนี้ — แปะบันทึกคุยระหว่างทีมกับ AI Agent ได้เลย (ไม่กระทบสถานะ PROD Approved)
              </div>
            ) : (
              <div className="space-y-2">
                {sortedComments.map((c) => {
                  const isAgent = c.authorType === 'agent';
                  const isEditing = editingId === c.id;
                  const isBusy = busyId === c.id;
                  return (
                    <div
                      key={c.id}
                      className={`rounded-xl border p-3 space-y-2 transition ${
                        c.resolved
                          ? 'border-slate-800/70 bg-slate-950/40 opacity-65'
                          : c.pinned
                            ? 'border-amber-500/40 bg-amber-500/5'
                            : isAgent
                              ? 'border-fuchsia-500/30 bg-fuchsia-500/5'
                              : 'border-slate-800 bg-slate-950/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                              isAgent
                                ? 'bg-fuchsia-500/20 text-fuchsia-300'
                                : 'bg-sky-500/20 text-sky-300'
                            }`}
                          >
                            {isAgent ? <Bot className="h-3 w-3" /> : <User className="h-3 w-3" />}
                          </span>
                          <span className="truncate text-[11px] font-semibold text-slate-200">
                            {c.author}
                          </span>
                          {isAgent && (
                            <span className="rounded bg-fuchsia-500/20 px-1.5 py-0.2 text-[9px] font-semibold text-fuchsia-300">
                              AI
                            </span>
                          )}
                          {c.pinned && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.2 text-[9px] font-semibold text-amber-300">
                              <Pin className="h-2.5 w-2.5" /> Pinned
                            </span>
                          )}
                          {c.resolved && (
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.2 text-[9px] font-semibold text-emerald-300">
                              Resolved
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 text-[9.5px] text-slate-500">
                          {new Date(c.createdAt).toLocaleString()}
                        </span>
                      </div>

                      {isEditing ? (
                        <div className="space-y-1.5">
                          <textarea
                            rows={3}
                            value={editingBody}
                            onChange={(e) => setEditingBody(e.target.value)}
                            className="w-full rounded-lg border border-indigo-500/60 bg-slate-900 p-2 text-xs text-slate-100 focus:outline-none"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded px-2 py-1 text-[10px] text-slate-400 hover:bg-slate-800"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !editingBody.trim()}
                              onClick={() => void handlePatch(c.id, { body: editingBody.trim() })}
                              className="rounded bg-indigo-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="pt-0.5">
                          <MarkdownViewer compact content={c.body} />
                        </div>
                      )}

                      {!isEditing && canComment && (
                        <div className="flex items-center justify-end gap-1 pt-0.5 border-t border-slate-800/60">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePatch(c.id, { pinned: !c.pinned })}
                            title={c.pinned ? 'Unpin' : 'Pin comment'}
                            className={`rounded px-1.5 py-0.5 text-[10px] flex items-center gap-1 ${
                              c.pinned
                                ? 'text-amber-300 bg-amber-500/15'
                                : 'text-slate-400 hover:bg-slate-800 hover:text-amber-300'
                            }`}
                          >
                            <Pin className="h-2.5 w-2.5" /> {c.pinned ? 'Unpin' : 'Pin'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePatch(c.id, { resolved: !c.resolved })}
                            className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-emerald-300 flex items-center gap-1"
                          >
                            {c.resolved ? (
                              <>
                                <RotateCcw className="h-2.5 w-2.5" /> Reopen
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="h-2.5 w-2.5" /> Resolve
                              </>
                            )}
                          </button>
                          {!isAgent && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingId(c.id);
                                setEditingBody(c.body);
                              }}
                              className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-100 flex items-center gap-1"
                            >
                              <Edit3 className="h-2.5 w-2.5" /> Edit
                            </button>
                          )}
                          {canDeleteComment && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(c.id)}
                              className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                              title="Delete comment"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* New Comment Composer */}
            {canComment && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5 space-y-2">
                <textarea
                  rows={2}
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && newBody.trim()) {
                      e.preventDefault();
                      void handlePost();
                    }
                  }}
                  placeholder="พิมพ์คอมเมนต์ถึงทีมงานหรือ AI Agent (รองรับ Markdown: **bold**, `code`, - list · Ctrl+Enter เพื่อส่ง)"
                  className="w-full resize-none rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[10.5px] text-slate-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={newPinned}
                      onChange={(e) => setNewPinned(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-amber-500"
                    />
                    <Pin className="h-3 w-3 text-amber-400" /> Pin comment
                  </label>
                  <button
                    type="button"
                    disabled={posting || !newBody.trim()}
                    onClick={() => void handlePost()}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    {posting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                    Comment
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
