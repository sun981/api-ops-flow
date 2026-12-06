import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Bot,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  sanitizeWikiHeaders,
  type Connection,
  type WikiHeaderSpec,
  type WikiHttpMethod,
  type WikiPage,
  type WikiPageSummary,
  type WikiQueryParamSpec,
  type WikiShelf,
  type WikiSource,
} from '@api-ops/shared';
import { api } from '../api/client';
import { MarkdownViewer } from './MarkdownViewer';
import { SyntaxEditor } from './SyntaxEditor';

const METHOD_BADGE: Record<string, string> = {
  GET: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  POST: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  PUT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PATCH: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
  DELETE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
};

export function WikiPeekModal({
  pageId,
  onClose,
  onOpenInWiki,
  onNotify,
}: {
  pageId: string;
  onClose: () => void;
  onOpenInWiki?: (shelfId: string, pageId: string) => void;
  onNotify?: (msg: string) => void;
}) {
  const [page, setPage] = useState<WikiPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .getWikiPage(pageId)
      .then((p) => {
        if (alive) {
          setPage(p);
          setError(null);
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load Wiki page');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [pageId]);

  const handleVerify = async () => {
    if (!page) return;
    try {
      const verified = await api.verifyWikiPage(page.id);
      setPage(verified);
      onNotify?.(`Verified Wiki page "${verified.title}"`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to verify');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="h-4 w-4 shrink-0 text-indigo-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-100">
                {page ? page.title : 'API Wiki Spec'}
              </div>
              {page?.shelfName && (
                <div className="text-[11px] text-slate-400">
                  Shelf: {page.shelfName} {page.section ? `· ${page.section}` : ''}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {page && page.verificationStatus !== 'verified' && (
              <button
                type="button"
                onClick={handleVerify}
                className="flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Verify
              </button>
            )}
            {page && onOpenInWiki && (
              <button
                type="button"
                onClick={() => {
                  onOpenInWiki(page.shelfId, page.id);
                  onClose();
                }}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-indigo-500"
              >
                <ExternalLink className="h-3 w-3" /> Open in Wiki
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading Wiki page...
            </div>
          ) : error || !page ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
              {error ?? 'Wiki page not found'}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {page.pageType === 'endpoint' && page.httpMethod && (
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                      METHOD_BADGE[page.httpMethod] ?? 'bg-slate-800 text-slate-200 border-slate-700'
                    }`}
                  >
                    {page.httpMethod}
                  </span>
                )}
                {page.path && (
                  <code className="rounded bg-slate-950 px-2.5 py-1 font-mono text-xs text-sky-300 border border-slate-800 break-all">
                    {page.path}
                  </code>
                )}
                <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  {page.source === 'network_capture'
                    ? 'Network Capture'
                    : page.source === 'agent_discovered'
                      ? 'AI Discovered'
                      : page.source === 'official_docs'
                        ? 'Official Docs'
                        : 'Other'}
                </span>
                {page.verificationStatus === 'verified' ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" /> Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">
                    <Bot className="h-3 w-3" />{' '}
                    {page.verificationStatus === 'updated_by_ai' ? 'Updated by AI' : 'AI Draft'}
                  </span>
                )}
              </div>

              {page.requiredHeaders.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Headers
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/70">
                    {page.requiredHeaders.map((h, i) => (
                      <div key={i} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                        <div className="font-mono text-indigo-300">
                          {h.key}
                          {h.required && <span className="ml-1 text-rose-400">*</span>}
                        </div>
                        <div className="text-slate-400 truncate flex-1 text-[11px]">{h.description}</div>
                        <code className="font-mono text-[11px] text-slate-300">{h.sampleValue}</code>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {page.queryParams.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Query Parameters
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/70">
                    {page.queryParams.map((q, i) => (
                      <div key={i} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                        <div className="font-mono text-sky-300">
                          {q.key} <span className="text-[10px] text-slate-500">({q.type})</span>
                        </div>
                        <div className="text-slate-400 truncate flex-1 text-[11px]">{q.description}</div>
                        <code className="font-mono text-[11px] text-slate-300">{q.sampleValue}</code>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {page.content && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Notes & Gotchas
                  </div>
                  <MarkdownViewer content={page.content} />
                </div>
              )}

              {(page.requestSampleJson || page.responseSampleJson) && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {page.requestSampleJson && (
                    <div>
                      <div className="mb-1 text-[11px] font-semibold text-slate-400">Request Sample JSON</div>
                      <pre className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200">
                        {page.requestSampleJson}
                      </pre>
                    </div>
                  )}
                  {page.responseSampleJson && (
                    <div>
                      <div className="mb-1 text-[11px] font-semibold text-slate-400">Response Sample JSON</div>
                      <pre className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-sky-200">
                        {page.responseSampleJson}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function WikiEndpointPickerModal({
  onClose,
  onSelect,
}: {
  onClose: () => void;
  onSelect: (page: WikiPage, shelf: WikiShelf | undefined) => void;
}) {
  const [shelves, setShelves] = useState<WikiShelf[]>([]);
  const [pages, setPages] = useState<WikiPageSummary[]>([]);
  const [selectedShelfId, setSelectedShelfId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [pickingId, setPickingId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([api.listWikiShelves(), api.listWikiPages({ pageType: 'endpoint' })])
      .then(([sh, pg]) => {
        if (!alive) return;
        setShelves(sh);
        setPages(pg);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pages.filter((p) => {
      if (selectedShelfId && p.shelfId !== selectedShelfId) return false;
      if (!q) return true;
      return `${p.title} ${p.path} ${p.httpMethod ?? ''} ${p.section} ${p.tags.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [pages, selectedShelfId, query]);

  const handlePick = async (summary: WikiPageSummary) => {
    setPickingId(summary.id);
    try {
      const full = await api.getWikiPage(summary.id);
      const shelf = shelves.find((s) => s.id === full.shelfId);
      onSelect(full, shelf);
      onClose();
    } finally {
      setPickingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[84vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-100">Pick Endpoint from API Wiki</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/50 px-5 py-3">
          <select
            value={selectedShelfId}
            onChange={(e) => setSelectedShelfId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">All Shelves ({shelves.length})</option>
            {shelves.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.pageCount ?? 0})
              </option>
            ))}
          </select>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search endpoint title, path, method, tag..."
              className="w-full rounded-lg border border-slate-700 bg-slate-900 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">Loading endpoints...</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No matching Wiki endpoints found.
            </div>
          ) : (
            filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={pickingId === p.id}
                onClick={() => handlePick(p)}
                className="flex w-full items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-left transition hover:border-indigo-500/60 hover:bg-indigo-500/5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        METHOD_BADGE[p.httpMethod ?? 'GET'] ?? 'bg-slate-800 text-slate-200 border-slate-700'
                      }`}
                    >
                      {p.httpMethod ?? 'GET'}
                    </span>
                    <span className="truncate text-xs font-semibold text-slate-100">{p.title}</span>
                    {p.source === 'network_capture' && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] text-amber-300 border border-amber-500/30">
                        Network Capture
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-sky-300/90">{p.path}</div>
                  <div className="text-[10px] text-slate-500">
                    {p.shelfName} {p.section ? `· ${p.section}` : ''}
                  </div>
                </div>
                {pickingId === p.id ? (
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400 mt-1" />
                ) : (
                  <span className="rounded-md bg-indigo-600/20 px-2 py-1 text-[10px] font-semibold text-indigo-300 border border-indigo-500/30">
                    Apply
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export interface SaveToWikiPrefill {
  title: string;
  method: WikiHttpMethod;
  path: string;
  connectionId?: string;
  queryParams?: WikiQueryParamSpec[];
  requiredHeaders?: WikiHeaderSpec[];
  requestSampleJson?: string;
  responseSampleJson?: string;
  source?: WikiSource;
  content?: string;
}

export function SaveToWikiModal({
  prefill,
  connections,
  onClose,
  onSaved,
}: {
  prefill: SaveToWikiPrefill;
  connections: Connection[];
  onClose: () => void;
  onSaved?: (page: WikiPage) => void;
}) {
  const [shelves, setShelves] = useState<WikiShelf[]>([]);
  const [shelfId, setShelfId] = useState('');
  const [creatingShelf, setCreatingShelf] = useState(false);
  const [newShelfName, setNewShelfName] = useState('');

  const [title, setTitle] = useState(prefill.title);
  const [section, setSection] = useState('');
  const [source, setSource] = useState<WikiSource>(prefill.source ?? 'network_capture');
  const [method, setMethod] = useState<WikiHttpMethod>(prefill.method);
  const [path, setPath] = useState(prefill.path);
  const [requestSampleJson, setRequestSampleJson] = useState(prefill.requestSampleJson ?? '');
  const [responseSampleJson, setResponseSampleJson] = useState(prefill.responseSampleJson ?? '');
  const [content, setContent] = useState(prefill.content ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sanitizedHdrs = useMemo(
    () => sanitizeWikiHeaders(prefill.requiredHeaders ?? []),
    [prefill.requiredHeaders]
  );

  useEffect(() => {
    api.listWikiShelves().then((sh) => {
      setShelves(sh);
      const matched = prefill.connectionId
        ? sh.find((s) => s.connectionId === prefill.connectionId)
        : undefined;
      if (matched) setShelfId(matched.id);
      else if (sh[0]) setShelfId(sh[0].id);
      else setCreatingShelf(true);
    });
  }, [prefill.connectionId]);

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      let targetShelfId = shelfId;
      if (creatingShelf) {
        if (!newShelfName.trim()) {
          setError('กรุณาตั้งชื่อชั้นหนังสือใหม่');
          setSaving(false);
          return;
        }
        const createdShelf = await api.createWikiShelf({
          name: newShelfName.trim(),
          connectionId: prefill.connectionId ?? null,
        });
        targetShelfId = createdShelf.id;
      }
      if (!targetShelfId) {
        setError('กรุณาเลือกหรือสร้างชั้นหนังสือ');
        setSaving(false);
        return;
      }
      const res = await api.createWikiPage({
        shelfId: targetShelfId,
        title: title.trim() || `${method} ${path}`,
        section: section.trim(),
        pageType: 'endpoint',
        source,
        httpMethod: method,
        path: path.trim(),
        queryParams: prefill.queryParams ?? [],
        requiredHeaders: sanitizedHdrs.headers,
        requestSampleJson,
        responseSampleJson,
        content,
      });
      onSaved?.(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save to Wiki');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-100">Save Endpoint to API Wiki</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {sanitizedHdrs.redactedKeys.length > 0 && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
              Auto-masked secret headers: {sanitizedHdrs.redactedKeys.join(', ')}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] font-medium text-slate-400">Bookshelf (หมวดหมู่)</label>
                <button
                  type="button"
                  onClick={() => setCreatingShelf((v) => !v)}
                  className="text-[10px] font-medium text-indigo-400 hover:text-indigo-300 flex items-center gap-0.5"
                >
                  <Plus className="h-3 w-3" /> {creatingShelf ? 'เลือกชั้นเดิม' : 'สร้างชั้นใหม่'}
                </button>
              </div>
              {creatingShelf ? (
                <input
                  type="text"
                  value={newShelfName}
                  onChange={(e) => setNewShelfName(e.target.value)}
                  placeholder="เช่น Kissflow API, ERP Internal"
                  className="w-full rounded-lg border border-indigo-500/50 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:outline-none"
                />
              ) : (
                <select
                  value={shelfId}
                  onChange={(e) => setShelfId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  {shelves.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              {prefill.connectionId && (
                <div className="mt-1 text-[10px] text-slate-500 flex items-center gap-1">
                  <Globe className="h-3 w-3" />
                  Connection:{' '}
                  {connections.find((c) => c.id === prefill.connectionId)?.name ?? prefill.connectionId}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Section / Subgroup (optional)
              </label>
              <input
                type="text"
                value={section}
                onChange={(e) => setSection(e.target.value)}
                placeholder="เช่น Process, Dataset, Users"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="md:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Endpoint Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Source</label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as WikiSource)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="network_capture">Network Capture (แกะจาก DevTools)</option>
                <option value="official_docs">Official Docs</option>
                <option value="agent_discovered">Agent Discovered</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div className="flex gap-2">
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as WikiHttpMethod)}
              className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-sky-300 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Notes & Gotchas (Markdown)
            </label>
            <textarea
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="จดข้อควรระวัง เช่น ต้องยิง GET เอา _id ก่อน, ห้ามใช้ PUT เพราะล้างฟิลด์อื่น..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Request Sample JSON
              </label>
              <div className="overflow-hidden rounded-lg border border-slate-800">
                <SyntaxEditor
                  value={requestSampleJson}
                  onChange={setRequestSampleJson}
                  language="json"
                  height="140px"
                  minHeight="140px"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Response Sample JSON
              </label>
              <div className="overflow-hidden rounded-lg border border-slate-800">
                <SyntaxEditor
                  value={responseSampleJson}
                  onChange={setResponseSampleJson}
                  language="json"
                  height="140px"
                  minHeight="140px"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save to API Wiki
          </button>
        </div>
      </div>
    </div>
  );
}
