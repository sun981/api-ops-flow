import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  FileText,
  FolderSync,
  Globe,
  History,
  Library,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  Upload,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import type {
  Connection,
  HandbookPage,
  HandbookPageSummary,
  ParsedDevToolsSnippet,
  ProjectColor,
  WikiExportBundle,
  WikiHeaderSpec,
  WikiHttpMethod,
  WikiPage,
  WikiPageRevision,
  WikiPageSummary,
  WikiPageType,
  WikiQueryParamSpec,
  WikiShelf,
  WikiSource,
} from '@api-ops/shared';
import { api } from '../api/client';
import { MarkdownViewer } from '../components/MarkdownViewer';
import { CurlImportModal } from '../components/CurlImportModal';
import { SyntaxEditor } from '../components/SyntaxEditor';
import { HandbookSidebarGroup } from '../components/HandbookSidebarGroup';

const SHELF_COLORS: Array<{ key: ProjectColor; dot: string; activeBg: string; border: string }> = [
  { key: 'indigo', dot: 'bg-indigo-400', activeBg: 'bg-indigo-500/15 text-indigo-200', border: 'border-indigo-500/40' },
  { key: 'sky', dot: 'bg-sky-400', activeBg: 'bg-sky-500/15 text-sky-200', border: 'border-sky-500/40' },
  { key: 'emerald', dot: 'bg-emerald-400', activeBg: 'bg-emerald-500/15 text-emerald-200', border: 'border-emerald-500/40' },
  { key: 'amber', dot: 'bg-amber-400', activeBg: 'bg-amber-500/15 text-amber-200', border: 'border-amber-500/40' },
  { key: 'rose', dot: 'bg-rose-400', activeBg: 'bg-rose-500/15 text-rose-200', border: 'border-rose-500/40' },
  { key: 'violet', dot: 'bg-violet-400', activeBg: 'bg-violet-500/15 text-violet-200', border: 'border-violet-500/40' },
  { key: 'cyan', dot: 'bg-cyan-400', activeBg: 'bg-cyan-500/15 text-cyan-200', border: 'border-cyan-500/40' },
  { key: 'slate', dot: 'bg-slate-400', activeBg: 'bg-slate-500/15 text-slate-200', border: 'border-slate-500/40' },
];

const METHOD_BADGE: Record<string, string> = {
  GET: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  POST: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  PUT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PATCH: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
  DELETE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  HEAD: 'bg-slate-600/30 text-slate-300 border-slate-600',
  OPTIONS: 'bg-slate-600/30 text-slate-300 border-slate-600',
};

function getShelfStyle(color?: string) {
  return SHELF_COLORS.find((c) => c.key === color) ?? SHELF_COLORS[0];
}

function sourceLabel(src: WikiSource): { text: string; cls: string } {
  switch (src) {
    case 'network_capture':
      return {
        text: 'Network Capture',
        cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
      };
    case 'agent_discovered':
      return {
        text: 'AI Discovered',
        cls: 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300',
      };
    case 'official_docs':
      return {
        text: 'Official Docs',
        cls: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      };
    default:
      return {
        text: 'Other',
        cls: 'border-slate-700 bg-slate-800 text-slate-300',
      };
  }
}

interface PageDraft {
  id?: string;
  shelfId: string;
  title: string;
  section: string;
  pageType: WikiPageType;
  source: WikiSource;
  httpMethod: WikiHttpMethod | null;
  path: string;
  queryParams: WikiQueryParamSpec[];
  requiredHeaders: WikiHeaderSpec[];
  requestSampleJson: string;
  responseSampleJson: string;
  tagsText: string;
  content: string;
  changeSummary: string;
}

interface WikiPageProps {
  connections: Connection[];
  canEdit: boolean;
  initialTarget?: { shelfId?: string; pageId?: string; handbookId?: string } | null;
  onConsumeInitialTarget?: () => void;
  onUseEndpointInWorkflow?: (page: WikiPage, shelf?: WikiShelf) => void;
  onJumpToWorkflowNode?: (workflowId: string, nodeId: string) => void;
  onNotify: (msg: string) => void;
}

export function WikiPage({
  connections,
  canEdit,
  initialTarget,
  onConsumeInitialTarget,
  onUseEndpointInWorkflow,
  onJumpToWorkflowNode,
  onNotify,
}: WikiPageProps) {
  const [shelves, setShelves] = useState<WikiShelf[]>([]);
  const [pages, setPages] = useState<WikiPageSummary[]>([]);
  const [selectedShelfId, setSelectedShelfId] = useState<string>('');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<WikiPage | null>(null);
  // Built-in Handbook (read-only, served from the backend, never part of the user's shelves)
  const [handbookPages, setHandbookPages] = useState<HandbookPageSummary[]>([]);
  const [selectedHandbookId, setSelectedHandbookId] = useState<string | null>(null);
  const [handbookPage, setHandbookPage] = useState<HandbookPage | null>(null);
  const [loadingHandbook, setLoadingHandbook] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | WikiPageType>('all');
  const [filterSource, setFilterSource] = useState<'all' | WikiSource>('all');
  const [filterUnverifiedOnly, setFilterUnverifiedOnly] = useState(false);

  // Editing states
  const [editingDraft, setEditingDraft] = useState<PageDraft | null>(null);
  const [savingPage, setSavingPage] = useState(false);
  const [editorPreviewMode, setEditorPreviewMode] = useState<'split' | 'write' | 'preview'>('split');

  // Modals / Drawers
  const [showCurlModal, setShowCurlModal] = useState(false);
  const [shelfModal, setShelfModal] = useState<{
    mode: 'create' | 'edit';
    shelf?: WikiShelf;
  } | null>(null);
  const [shelfForm, setShelfForm] = useState<{
    name: string;
    description: string;
    color: ProjectColor;
    connectionId: string;
    overviewNotes: string;
  }>({ name: '', description: '', color: 'indigo', connectionId: '', overviewNotes: '' });

  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<WikiPageRevision[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmDeletePageId, setConfirmDeletePageId] = useState<string | null>(null);
  const [confirmDeleteShelfId, setConfirmDeleteShelfId] = useState<string | null>(null);
  const [confirmRevertRevId, setConfirmRevertRevId] = useState<string | null>(null);

  // Markdown Folder Sync (.md) state
  const [mdSyncSettings, setMdSyncSettings] = useState<{
    enabled: boolean;
    dirPath: string;
    resolvedDir: string;
    exists: boolean;
    fileCount: number;
    lastSyncedAt: string | null;
  } | null>(null);
  const [showMdSyncModal, setShowMdSyncModal] = useState(false);
  const [mdDirInput, setMdDirInput] = useState('wiki-kb');
  const [mdSyncBusy, setMdSyncBusy] = useState<'push' | 'pull' | 'save' | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const refreshMdSyncSettings = useCallback(async () => {
    try {
      const s = await api.getWikiMdSyncSettings();
      setMdSyncSettings(s);
      setMdDirInput(s.dirPath);
    } catch {
      // ignore
    }
  }, []);

  const loadShelvesAndPages = useCallback(async (preferredShelfId?: string) => {
    try {
      const [sh, pg] = await Promise.all([api.listWikiShelves(), api.listWikiPages()]);
      setShelves(sh);
      setPages(pg);
      setSelectedShelfId((prev) => {
        if (preferredShelfId && sh.some((s) => s.id === preferredShelfId)) return preferredShelfId;
        if (prev && sh.some((s) => s.id === prev)) return prev;
        return sh[0]?.id ?? '';
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load API Wiki');
    }
  }, [onNotify]);

  useEffect(() => {
    void loadShelvesAndPages();
    void refreshMdSyncSettings();
  }, [loadShelvesAndPages, refreshMdSyncSettings]);

  useEffect(() => {
    if (!initialTarget) return;
    if (initialTarget.shelfId) setSelectedShelfId(initialTarget.shelfId);
    if (initialTarget.pageId) {
      setSelectedPageId(initialTarget.pageId);
      setSelectedHandbookId(null);
      setEditingDraft(null);
    }
    if (initialTarget.handbookId) {
      setSelectedHandbookId(initialTarget.handbookId);
      setEditingDraft(null);
    }
    onConsumeInitialTarget?.();
  }, [initialTarget, onConsumeInitialTarget]);

  useEffect(() => {
    let alive = true;
    api
      .listHandbookPages()
      .then((items) => {
        if (alive) setHandbookPages(items);
      })
      .catch(() => {
        if (alive) setHandbookPages([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedHandbookId) {
      setHandbookPage(null);
      return;
    }
    let alive = true;
    setLoadingHandbook(true);
    api
      .getHandbookPage(selectedHandbookId)
      .then((p) => {
        if (alive) setHandbookPage(p);
      })
      .catch((err) => {
        if (!alive) return;
        setHandbookPage(null);
        onNotify(err instanceof Error ? err.message : 'Failed to load Handbook page');
      })
      .finally(() => {
        if (alive) setLoadingHandbook(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedHandbookId, onNotify]);

  // Starting an edit always leaves the read-only Handbook view.
  useEffect(() => {
    if (editingDraft) setSelectedHandbookId(null);
  }, [editingDraft]);

  const loadPageDetail = useCallback(async (pageId: string) => {
    setLoadingPage(true);
    setShowRevisions(false);
    try {
      const full = await api.getWikiPage(pageId);
      setActivePage(full);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load Wiki page');
      setActivePage(null);
    } finally {
      setLoadingPage(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (selectedPageId) {
      void loadPageDetail(selectedPageId);
    } else {
      setActivePage(null);
    }
  }, [selectedPageId, loadPageDetail]);

  const selectedShelf = useMemo(
    () => shelves.find((s) => s.id === selectedShelfId),
    [shelves, selectedShelfId]
  );

  const filteredPages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pages.filter((p) => {
      if (selectedShelfId && p.shelfId !== selectedShelfId) return false;
      if (filterType !== 'all' && p.pageType !== filterType) return false;
      if (filterSource !== 'all' && p.source !== filterSource) return false;
      if (filterUnverifiedOnly && p.verificationStatus === 'verified') return false;
      if (q) {
        const hay = `${p.title} ${p.section} ${p.path} ${p.httpMethod ?? ''} ${p.tags.join(' ')} ${p.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pages, selectedShelfId, filterType, filterSource, filterUnverifiedOnly, searchQuery]);

  const groupedPages = useMemo(() => {
    const map = new Map<string, WikiPageSummary[]>();
    for (const p of filteredPages) {
      const sec = p.section?.trim() || 'General';
      if (!map.has(sec)) map.set(sec, []);
      map.get(sec)!.push(p);
    }
    return Array.from(map.entries());
  }, [filteredPages]);

  // Auto-select first page when shelf changes and current selection is not in shelf
  useEffect(() => {
    if (editingDraft) return;
    if (selectedPageId && filteredPages.some((p) => p.id === selectedPageId)) return;
    if (filteredPages.length > 0) {
      setSelectedPageId(filteredPages[0].id);
    } else {
      setSelectedPageId(null);
    }
  }, [filteredPages, selectedPageId, editingDraft]);

  const startNewPage = (pageType: WikiPageType, parsedSnippet?: ParsedDevToolsSnippet) => {
    if (!selectedShelfId) {
      onNotify('กรุณาสร้างชั้นหนังสือ (Bookshelf) ก่อนเพิ่มหน้าเอกสาร');
      return;
    }
    setEditingDraft({
      shelfId: selectedShelfId,
      title: parsedSnippet?.suggestedTitle ?? '',
      section: parsedSnippet?.suggestedSection ?? '',
      pageType,
      source: parsedSnippet ? 'network_capture' : 'official_docs',
      httpMethod: pageType === 'endpoint' ? (parsedSnippet?.method ?? 'POST') : null,
      path: pageType === 'endpoint' ? (parsedSnippet?.path ?? '/api/v1/') : '',
      queryParams: parsedSnippet?.queryParams ?? [],
      requiredHeaders: parsedSnippet?.headers ?? [],
      requestSampleJson: parsedSnippet?.requestSampleJson ?? '',
      responseSampleJson: '',
      tagsText: parsedSnippet ? 'network-capture' : '',
      content: parsedSnippet
        ? `### Captured from Browser DevTools (${parsedSnippet.detectedFormat})\n${
            parsedSnippet.baseUrl ? `- Base URL: \`${parsedSnippet.baseUrl}\`\n` : ''
          }- ระบุเงื่อนไขหรือข้อควรระวังเพิ่มเติมที่นี่...`
        : '',
      changeSummary: '',
    });
  };

  const startEditActivePage = () => {
    if (!activePage) return;
    setEditingDraft({
      id: activePage.id,
      shelfId: activePage.shelfId,
      title: activePage.title,
      section: activePage.section,
      pageType: activePage.pageType,
      source: activePage.source,
      httpMethod: activePage.httpMethod ?? (activePage.pageType === 'endpoint' ? 'GET' : null),
      path: activePage.path,
      queryParams: structuredClone(activePage.queryParams),
      requiredHeaders: structuredClone(activePage.requiredHeaders),
      requestSampleJson: activePage.requestSampleJson,
      responseSampleJson: activePage.responseSampleJson,
      tagsText: activePage.tags.join(', '),
      content: activePage.content,
      changeSummary: '',
    });
  };

  const applySnippetToDraft = (parsed: ParsedDevToolsSnippet) => {
    if (editingDraft) {
      setEditingDraft({
        ...editingDraft,
        pageType: 'endpoint',
        source: 'network_capture',
        title: editingDraft.title.trim() ? editingDraft.title : parsed.suggestedTitle,
        section: editingDraft.section.trim() ? editingDraft.section : parsed.suggestedSection,
        httpMethod: parsed.method,
        path: parsed.path,
        queryParams: parsed.queryParams,
        requiredHeaders: parsed.headers,
        requestSampleJson: parsed.requestSampleJson || editingDraft.requestSampleJson,
      });
    } else {
      startNewPage('endpoint', parsed);
    }
    if (parsed.redactedHeaders.length > 0) {
      onNotify(`Parsed DevTools snippet & auto-masked secrets: ${parsed.redactedHeaders.join(', ')}`);
    } else {
      onNotify(`Parsed ${parsed.method} ${parsed.path} from DevTools snippet`);
    }
  };

  const handleSaveDraft = async () => {
    if (!editingDraft) return;
    if (!editingDraft.title.trim()) {
      onNotify('กรุณาระบุชื่อหน้าเอกสาร (Title)');
      return;
    }
    setSavingPage(true);
    try {
      const tags = editingDraft.tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const payload = {
        shelfId: editingDraft.shelfId,
        title: editingDraft.title.trim(),
        section: editingDraft.section.trim(),
        pageType: editingDraft.pageType,
        source: editingDraft.source,
        httpMethod: editingDraft.pageType === 'endpoint' ? (editingDraft.httpMethod ?? 'GET') : null,
        path: editingDraft.pageType === 'endpoint' ? editingDraft.path.trim() : '',
        queryParams: editingDraft.queryParams.filter((q) => q.key.trim()),
        requiredHeaders: editingDraft.requiredHeaders.filter((h) => h.key.trim()),
        requestSampleJson: editingDraft.requestSampleJson,
        responseSampleJson: editingDraft.responseSampleJson,
        tags,
        content: editingDraft.content,
        changeSummary: editingDraft.changeSummary.trim() || undefined,
      };

      const res = editingDraft.id
        ? await api.updateWikiPage(editingDraft.id, payload)
        : await api.createWikiPage(payload);

      await loadShelvesAndPages(res.item.shelfId);
      setSelectedPageId(res.item.id);
      setActivePage(res.item);
      setEditingDraft(null);
      if (res.redactedHeaders.length > 0) {
        onNotify(`Saved "${res.item.title}" (auto-masked secrets: ${res.redactedHeaders.join(', ')})`);
      } else {
        onNotify(`Saved Wiki page "${res.item.title}"`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save Wiki page');
    } finally {
      setSavingPage(false);
    }
  };

  const handleVerifyPage = async () => {
    if (!activePage) return;
    try {
      const verified = await api.verifyWikiPage(activePage.id);
      setActivePage(verified);
      await loadShelvesAndPages(verified.shelfId);
      onNotify(`Verified "${verified.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to verify');
    }
  };

  const handleDeletePage = async () => {
    if (!activePage) return;
    if (confirmDeletePageId !== activePage.id) {
      setConfirmDeletePageId(activePage.id);
      return;
    }
    setConfirmDeletePageId(null);
    try {
      await api.deleteWikiPage(activePage.id);
      setSelectedPageId(null);
      setActivePage(null);
      await loadShelvesAndPages();
      onNotify(`Deleted Wiki page "${activePage.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete');
    }
  };

  const handleOpenRevisions = async () => {
    if (!activePage) return;
    if (showRevisions) {
      setShowRevisions(false);
      return;
    }
    setShowRevisions(true);
    setLoadingRevisions(true);
    try {
      const list = await api.listWikiPageRevisions(activePage.id);
      setRevisions(list);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load revisions');
    } finally {
      setLoadingRevisions(false);
    }
  };

  const handleRevertRevision = async (rev: WikiPageRevision) => {
    if (!activePage) return;
    if (confirmRevertRevId !== rev.id) {
      setConfirmRevertRevId(rev.id);
      return;
    }
    setConfirmRevertRevId(null);
    try {
      const reverted = await api.revertWikiPageRevision(activePage.id, rev.id);
      setActivePage(reverted);
      setShowRevisions(false);
      await loadShelvesAndPages(reverted.shelfId);
      onNotify(`Reverted "${reverted.title}" to Revision #${rev.revisionNumber}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to revert');
    }
  };

  // Shelf Modal Handlers
  const openCreateShelfModal = () => {
    setShelfForm({ name: '', description: '', color: 'indigo', connectionId: '', overviewNotes: '' });
    setShelfModal({ mode: 'create' });
  };

  const openEditShelfModal = (shelf: WikiShelf) => {
    setShelfForm({
      name: shelf.name,
      description: shelf.description,
      color: shelf.color,
      connectionId: shelf.connectionId ?? '',
      overviewNotes: shelf.overviewNotes,
    });
    setShelfModal({ mode: 'edit', shelf });
  };

  const handleSaveShelf = async () => {
    if (!shelfForm.name.trim()) {
      onNotify('กรุณาระบุชื่อชั้นหนังสือ');
      return;
    }
    try {
      if (shelfModal?.mode === 'edit' && shelfModal.shelf) {
        const updated = await api.updateWikiShelf(shelfModal.shelf.id, {
          name: shelfForm.name.trim(),
          description: shelfForm.description.trim(),
          color: shelfForm.color,
          connectionId: shelfForm.connectionId || null,
          overviewNotes: shelfForm.overviewNotes,
        });
        await loadShelvesAndPages(updated.id);
        onNotify(`Updated shelf "${updated.name}"`);
      } else {
        const created = await api.createWikiShelf({
          name: shelfForm.name.trim(),
          description: shelfForm.description.trim(),
          color: shelfForm.color,
          connectionId: shelfForm.connectionId || null,
          overviewNotes: shelfForm.overviewNotes,
        });
        await loadShelvesAndPages(created.id);
        onNotify(`Created shelf "${created.name}"`);
      }
      setShelfModal(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save shelf');
    }
  };

  const handleDeleteShelf = async (shelf: WikiShelf) => {
    if (confirmDeleteShelfId !== shelf.id) {
      setConfirmDeleteShelfId(shelf.id);
      return;
    }
    setConfirmDeleteShelfId(null);
    try {
      await api.deleteWikiShelf(shelf.id);
      if (selectedShelfId === shelf.id) {
        setSelectedShelfId('');
        setSelectedPageId(null);
      }
      await loadShelvesAndPages();
      onNotify(`Deleted shelf "${shelf.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete shelf');
    }
  };

  // Export / Import .wiki.json
  const handleExportWiki = async (shelfOnly = false) => {
    try {
      const bundle = await api.exportWikiBundle(shelfOnly ? selectedShelfId || undefined : undefined);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = shelfOnly && selectedShelf ? selectedShelf.slug : 'all-shelves';
      a.href = url;
      a.download = `api-wiki-${slug}.wiki.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Exported ${bundle.shelves.length} shelf(s) to .wiki.json (secret-safe)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleImportWikiFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WikiExportBundle;
      const res = await api.importWikiBundle(parsed, false);
      await loadShelvesAndPages();
      onNotify(
        `Imported Wiki: +${res.createdShelves} shelves, +${res.createdPages} pages (${res.skippedPages} existing skipped)`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid .wiki.json file');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 bg-slate-950 text-slate-100">
      {/* Left Sidebar: Bookshelves */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/60">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Library className="h-4 w-4 text-indigo-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
              API Bookshelves
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateShelfModal}
              title="สร้างชั้นหนังสือใหม่ (เช่น Kissflow API)"
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
            >
              <Plus className="h-3 w-3" /> Shelf
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
          <HandbookSidebarGroup
            pages={handbookPages}
            selectedId={selectedHandbookId}
            searchQuery={searchQuery}
            onSelect={(id) => {
              setEditingDraft(null);
              setSelectedHandbookId(id);
            }}
          />

          <button
            type="button"
            onClick={() => {
              setSelectedShelfId('');
              setSelectedHandbookId(null);
              setEditingDraft(null);
            }}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition ${
              selectedShelfId === ''
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/40'
                : 'text-slate-300 border border-transparent hover:bg-slate-800/70'
            }`}
          >
            <span className="font-medium">All Bookshelves</span>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
              {pages.length}
            </span>
          </button>

          <div className="pt-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 px-2">
            Vendors / Systems ({shelves.length})
          </div>

          {shelves.map((shelf) => {
            const st = getShelfStyle(shelf.color);
            const isSelected = selectedShelfId === shelf.id;
            return (
              <div
                key={shelf.id}
                onClick={() => {
                  setSelectedShelfId(shelf.id);
                  setSelectedHandbookId(null);
                  setEditingDraft(null);
                }}
                className={`group cursor-pointer rounded-xl border px-3 py-2.5 transition ${
                  isSelected
                    ? `${st.activeBg} ${st.border}`
                    : 'border-transparent hover:bg-slate-800/60 text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} />
                    <span className="truncate text-xs font-semibold">{shelf.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(shelf.unverifiedCount ?? 0) > 0 && (
                      <span
                        title={`${shelf.unverifiedCount} AI Draft / Unverified page(s)`}
                        className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold text-amber-300 border border-amber-500/40"
                      >
                        AI {shelf.unverifiedCount}
                      </span>
                    )}
                    <span className="rounded-full bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                      {shelf.pageCount ?? 0}
                    </span>
                  </div>
                </div>
                {shelf.connectionName && (
                  <div className="mt-1 flex items-center gap-1 truncate text-[10px] text-slate-400">
                    <Globe className="h-2.5 w-2.5 shrink-0 text-sky-400" />
                    <span className="truncate">{shelf.connectionName}</span>
                  </div>
                )}
                {canEdit && (
                  <div className="mt-1.5 hidden items-center justify-end gap-1 group-hover:flex">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditShelfModal(shelf);
                      }}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-900/80"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteShelf(shelf);
                      }}
                      onBlur={() => setConfirmDeleteShelfId(null)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        confirmDeleteShelfId === shelf.id
                          ? 'bg-rose-600 font-bold text-white'
                          : 'text-rose-400 hover:bg-rose-500/15'
                      }`}
                    >
                      {confirmDeleteShelfId === shelf.id ? 'Confirm?' : 'Delete'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Backup / Markdown Sync / Portability Footer */}
        <div className="border-t border-slate-800 p-2.5 space-y-1.5">
          <button
            type="button"
            onClick={() => {
              void refreshMdSyncSettings();
              setShowMdSyncModal(true);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20"
            title="Auto-mirror Wiki as Markdown (.md) files for Git / VS Code / Obsidian"
          >
            <span className="flex items-center gap-1.5 truncate">
              <FolderSync className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="truncate">Markdown Sync</span>
            </span>
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.2 text-[9px] font-bold ${
                mdSyncSettings?.enabled
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {mdSyncSettings?.enabled ? `ON · ${mdSyncSettings.fileCount}md` : 'OFF'}
            </span>
          </button>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => void handleExportWiki(Boolean(selectedShelfId))}
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] text-slate-300 hover:border-indigo-500 hover:text-slate-50"
              title="Export current shelf (or all) to secret-safe .wiki.json"
            >
              <Download className="h-3 w-3" /> JSON
            </button>
            <a
              href={api.getWikiMarkdownZipUrl(selectedShelfId || undefined)}
              download
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] text-slate-300 hover:border-sky-500 hover:text-slate-50"
              title="Download clean Markdown (.md) files as .zip"
            >
              <Download className="h-3 w-3 text-sky-400" /> MD.zip
            </a>
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] text-slate-300 hover:border-indigo-500 hover:text-slate-50"
                  title="Import .wiki.json bundle"
                >
                  <Upload className="h-3 w-3" />
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,.wiki.json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportWikiFile(f);
                    e.target.value = '';
                  }}
                />
              </>
            )}
          </div>
          <div className="text-center text-[10px] text-slate-500">
            SQLite + Auto `.md` mirror · MCP ready
          </div>
        </div>
      </aside>

      {/* Middle Column: Search & Pages List */}
      <section className="flex w-80 shrink-0 flex-col border-r border-slate-800 bg-slate-900/30">
        <div className="border-b border-slate-800 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-bold text-slate-100">
                {selectedShelf ? selectedShelf.name : 'All API Pages'}
              </div>
              {selectedShelf?.description && (
                <div className="truncate text-[10px] text-slate-400">{selectedShelf.description}</div>
              )}
            </div>
          </div>

          {canEdit && (
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={!selectedShelfId}
                onClick={() => startNewPage('endpoint')}
                className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <Plus className="h-3 w-3" /> Endpoint
              </button>
              <button
                type="button"
                disabled={!selectedShelfId}
                onClick={() => startNewPage('guide')}
                className="flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-indigo-500 disabled:opacity-40"
              >
                <FileText className="h-3 w-3" /> Guide
              </button>
              <button
                type="button"
                disabled={!selectedShelfId}
                onClick={() => setShowCurlModal(true)}
                title="Paste Copy as cURL / Copy as fetch from Chrome DevTools"
                className="flex items-center justify-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
              >
                <Terminal className="h-3 w-3" /> cURL
              </button>
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหา endpoint, path, tag, notes..."
              className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(['all', 'endpoint', 'guide'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setFilterType(t)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                  filterType === t
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-800/80 text-slate-400 hover:text-slate-200'
                }`}
              >
                {t === 'all' ? 'All' : t === 'endpoint' ? 'Endpoints' : 'Guides'}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                setFilterSource((s) => (s === 'network_capture' ? 'all' : 'network_capture'))
              }
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                filterSource === 'network_capture'
                  ? 'bg-amber-500/25 text-amber-200 border border-amber-500/50'
                  : 'bg-slate-800/80 text-slate-400 hover:text-amber-300'
              }`}
            >
              Network Capture
            </button>
            <button
              type="button"
              onClick={() => setFilterUnverifiedOnly((v) => !v)}
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                filterUnverifiedOnly
                  ? 'bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-500/50'
                  : 'bg-slate-800/80 text-slate-400 hover:text-fuchsia-300'
              }`}
            >
              AI Unverified
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
          {selectedShelf?.overviewNotes && !searchQuery && (
            <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-3 py-2 text-[11px] text-indigo-200/90">
              <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                Shelf Overview Note
              </div>
              <p className="leading-relaxed">{selectedShelf.overviewNotes}</p>
            </div>
          )}

          {groupedPages.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 space-y-2">
              <BookOpen className="mx-auto h-7 w-7 text-slate-700" />
              <div>ยังไม่มีเอกสารในเงื่อนไขนี้</div>
              {canEdit && selectedShelfId && (
                <button
                  type="button"
                  onClick={() => setShowCurlModal(true)}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300 hover:bg-amber-500/20"
                >
                  Paste cURL / fetch จาก DevTools
                </button>
              )}
            </div>
          ) : (
            groupedPages.map(([sectionName, sectionPages]) => (
              <div key={sectionName} className="space-y-1">
                <div className="px-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  {sectionName} ({sectionPages.length})
                </div>
                {sectionPages.map((p) => {
                  const isSelected = !editingDraft && !selectedHandbookId && selectedPageId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setEditingDraft(null);
                        setSelectedHandbookId(null);
                        setSelectedPageId(p.id);
                      }}
                      className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                        isSelected
                          ? 'border-indigo-500/50 bg-indigo-500/10'
                          : 'border-transparent hover:border-slate-800 hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {p.pageType === 'endpoint' ? (
                            <span
                              className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                                METHOD_BADGE[p.httpMethod ?? 'GET'] ??
                                'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {p.httpMethod ?? 'GET'}
                            </span>
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                          )}
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {p.title}
                          </span>
                        </div>
                        {p.verificationStatus !== 'verified' && (
                          <Bot
                            className="h-3.5 w-3.5 shrink-0 text-amber-400"
                            aria-label={p.verificationStatus}
                          />
                        )}
                      </div>
                      {p.path && (
                        <div className="mt-1 truncate font-mono text-[10.5px] text-sky-300/85">
                          {p.path}
                        </div>
                      )}
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-500">
                        {p.source === 'network_capture' && (
                          <span className="text-amber-400/90">Network Capture</span>
                        )}
                        {!selectedShelfId && p.shelfName && (
                          <span className="truncate">· {p.shelfName}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </section>

      {/* Right Pane: Reader OR Editor */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
        {editingDraft ? (
          /* ---- EDITOR MODE ---- */
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-5 py-3">
              <div className="flex items-center gap-2">
                <Edit3 className="h-4 w-4 text-indigo-400" />
                <span className="text-sm font-semibold text-slate-100">
                  {editingDraft.id ? 'Edit Wiki Page' : 'New Wiki Page'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCurlModal(true)}
                  className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
                >
                  <Terminal className="h-3.5 w-3.5" /> Paste cURL / fetch
                </button>
                <button
                  type="button"
                  onClick={() => setEditingDraft(null)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingPage}
                  onClick={handleSaveDraft}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {savingPage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Save Page
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <div className="md:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Title *</label>
                  <input
                    type="text"
                    value={editingDraft.title}
                    onChange={(e) => setEditingDraft({ ...editingDraft, title: e.target.value })}
                    placeholder="เช่น Update PO Item Status (Kissflow Internal)"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Page Type</label>
                  <select
                    value={editingDraft.pageType}
                    onChange={(e) =>
                      setEditingDraft({
                        ...editingDraft,
                        pageType: e.target.value as WikiPageType,
                        httpMethod: e.target.value === 'endpoint' ? (editingDraft.httpMethod ?? 'POST') : null,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="endpoint">Endpoint Spec</option>
                    <option value="guide">Guide / Overview</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Source</label>
                  <select
                    value={editingDraft.source}
                    onChange={(e) => setEditingDraft({ ...editingDraft, source: e.target.value as WikiSource })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="network_capture">Network Capture (DevTools)</option>
                    <option value="official_docs">Official Docs</option>
                    <option value="agent_discovered">AI Discovered</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Bookshelf</label>
                  <select
                    value={editingDraft.shelfId}
                    onChange={(e) => setEditingDraft({ ...editingDraft, shelfId: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    {shelves.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Section / Group</label>
                  <input
                    type="text"
                    value={editingDraft.section}
                    onChange={(e) => setEditingDraft({ ...editingDraft, section: e.target.value })}
                    placeholder="เช่น Process, Dataset, Auth"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Tags (comma separated)
                  </label>
                  <input
                    type="text"
                    value={editingDraft.tagsText}
                    onChange={(e) => setEditingDraft({ ...editingDraft, tagsText: e.target.value })}
                    placeholder="kissflow, po, quirk, optimistic-lock"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {editingDraft.pageType === 'endpoint' && (
                <>
                  <div className="flex gap-2">
                    <select
                      value={editingDraft.httpMethod ?? 'GET'}
                      onChange={(e) =>
                        setEditingDraft({ ...editingDraft, httpMethod: e.target.value as WikiHttpMethod })
                      }
                      className="w-28 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-100 focus:border-indigo-500 focus:outline-none"
                    >
                      {(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={editingDraft.path}
                      onChange={(e) => setEditingDraft({ ...editingDraft, path: e.target.value })}
                      placeholder="/process/2/{{account_id}}/admin/{{process_id}}/item"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-sky-300 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  {/* Headers & Query Params Editor */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-slate-300">
                          Required / Custom Headers (secrets auto-masked)
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingDraft({
                              ...editingDraft,
                              requiredHeaders: [
                                ...editingDraft.requiredHeaders,
                                { key: '', required: true, description: '', sampleValue: '' },
                              ],
                            })
                          }
                          className="text-[10px] text-indigo-400 hover:text-indigo-300 flex items-center gap-0.5"
                        >
                          <Plus className="h-3 w-3" /> Add Header
                        </button>
                      </div>
                      {editingDraft.requiredHeaders.length === 0 ? (
                        <div className="text-[11px] text-slate-500">No custom headers documented</div>
                      ) : (
                        editingDraft.requiredHeaders.map((h, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              value={h.key}
                              onChange={(e) => {
                                const next = [...editingDraft.requiredHeaders];
                                next[idx] = { ...h, key: e.target.value };
                                setEditingDraft({ ...editingDraft, requiredHeaders: next });
                              }}
                              placeholder="Header Key"
                              className="col-span-4 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-indigo-300"
                            />
                            <input
                              type="text"
                              value={h.sampleValue}
                              onChange={(e) => {
                                const next = [...editingDraft.requiredHeaders];
                                next[idx] = { ...h, sampleValue: e.target.value };
                                setEditingDraft({ ...editingDraft, requiredHeaders: next });
                              }}
                              placeholder="Sample / Placeholder"
                              className="col-span-4 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-300"
                            />
                            <input
                              type="text"
                              value={h.description}
                              onChange={(e) => {
                                const next = [...editingDraft.requiredHeaders];
                                next[idx] = { ...h, description: e.target.value };
                                setEditingDraft({ ...editingDraft, requiredHeaders: next });
                              }}
                              placeholder="Note"
                              className="col-span-3 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const next = editingDraft.requiredHeaders.filter((_, i) => i !== idx);
                                setEditingDraft({ ...editingDraft, requiredHeaders: next });
                              }}
                              className="col-span-1 text-slate-500 hover:text-rose-400 flex justify-center"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-slate-300">Query Parameters</span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingDraft({
                              ...editingDraft,
                              queryParams: [
                                ...editingDraft.queryParams,
                                { key: '', required: false, type: 'string', description: '', sampleValue: '' },
                              ],
                            })
                          }
                          className="text-[10px] text-indigo-400 hover:text-indigo-300 flex items-center gap-0.5"
                        >
                          <Plus className="h-3 w-3" /> Add Param
                        </button>
                      </div>
                      {editingDraft.queryParams.length === 0 ? (
                        <div className="text-[11px] text-slate-500">No query params documented</div>
                      ) : (
                        editingDraft.queryParams.map((q, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              value={q.key}
                              onChange={(e) => {
                                const next = [...editingDraft.queryParams];
                                next[idx] = { ...q, key: e.target.value };
                                setEditingDraft({ ...editingDraft, queryParams: next });
                              }}
                              placeholder="Param Key"
                              className="col-span-4 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-sky-300"
                            />
                            <input
                              type="text"
                              value={q.sampleValue}
                              onChange={(e) => {
                                const next = [...editingDraft.queryParams];
                                next[idx] = { ...q, sampleValue: e.target.value };
                                setEditingDraft({ ...editingDraft, queryParams: next });
                              }}
                              placeholder="Sample"
                              className="col-span-3 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-300"
                            />
                            <input
                              type="text"
                              value={q.description}
                              onChange={(e) => {
                                const next = [...editingDraft.queryParams];
                                next[idx] = { ...q, description: e.target.value };
                                setEditingDraft({ ...editingDraft, queryParams: next });
                              }}
                              placeholder="Description"
                              className="col-span-4 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const next = editingDraft.queryParams.filter((_, i) => i !== idx);
                                setEditingDraft({ ...editingDraft, queryParams: next });
                              }}
                              className="col-span-1 text-slate-500 hover:text-rose-400 flex justify-center"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Request & Response Sample JSON (CodeMirror 6 SyntaxEditor) */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-400">
                        Request Sample JSON
                      </label>
                      <div className="overflow-hidden rounded-xl border border-slate-800">
                        <SyntaxEditor
                          value={editingDraft.requestSampleJson}
                          onChange={(v) => setEditingDraft({ ...editingDraft, requestSampleJson: v })}
                          language="json"
                          height="180px"
                          minHeight="180px"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-400">
                        Response Sample JSON
                      </label>
                      <div className="overflow-hidden rounded-xl border border-slate-800">
                        <SyntaxEditor
                          value={editingDraft.responseSampleJson}
                          onChange={(v) => setEditingDraft({ ...editingDraft, responseSampleJson: v })}
                          language="json"
                          height="180px"
                          minHeight="180px"
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Markdown Notes / Guide Editor with Live Split Preview */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-300">
                    {editingDraft.pageType === 'guide'
                      ? 'Guide Content (Markdown)'
                      : 'Notes, Prerequisites & Gotchas (Markdown)'}
                  </label>
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
                    {(['write', 'split', 'preview'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setEditorPreviewMode(m)}
                        className={`rounded px-2 py-0.5 capitalize ${
                          editorPreviewMode === m
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                <div
                  className={`grid gap-3 ${
                    editorPreviewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
                  }`}
                >
                  {editorPreviewMode !== 'preview' && (
                    <textarea
                      rows={10}
                      value={editingDraft.content}
                      onChange={(e) => setEditingDraft({ ...editingDraft, content: e.target.value })}
                      placeholder="# Notes & Gotchas&#10;- ต้องเรียก GET เพื่อเอา `_id` ก่อนยิง POST นี้&#10;- Field `Status` ต้องเป็นตัวพิมพ์ใหญ่เท่านั้น"
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-indigo-500 focus:outline-none"
                    />
                  )}
                  {editorPreviewMode !== 'write' && (
                    <div className="min-h-[210px] rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 overflow-y-auto">
                      <MarkdownViewer content={editingDraft.content} />
                    </div>
                  )}
                </div>
              </div>

              {editingDraft.id && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Change Summary (recorded in revision history)
                  </label>
                  <input
                    type="text"
                    value={editingDraft.changeSummary}
                    onChange={(e) => setEditingDraft({ ...editingDraft, changeSummary: e.target.value })}
                    placeholder="เช่น เพิ่มหมายเหตุเรื่อง _version และอัปเดตตัวอย่าง response"
                    className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              )}
            </div>
          </div>
        ) : selectedHandbookId ? (
          /* ---- BUILT-IN HANDBOOK (read-only: no edit / verify / delete / revisions) ---- */
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-6 py-3.5">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] text-teal-300">
                  <Lock className="h-3 w-3" /> Built-in · read-only
                  {handbookPage ? <span className="text-slate-500">· {handbookPage.group}</span> : null}
                </div>
                <h1 className="truncate text-lg font-bold text-slate-100">
                  {handbookPage?.title ?? selectedHandbookId}
                </h1>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-5">
              {loadingHandbook ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading Handbook...
                </div>
              ) : handbookPage ? (
                <MarkdownViewer content={handbookPage.markdown} />
              ) : (
                <div className="text-xs text-slate-400">Handbook page not found.</div>
              )}
            </div>
          </div>
        ) : loadingPage ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading Wiki page...
          </div>
        ) : !activePage ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-500/30 bg-indigo-500/10 text-indigo-400">
              <Library className="h-7 w-7" />
            </div>
            <h2 className="text-base font-bold text-slate-100">API Wiki Knowledge Bookshelf</h2>
            <p className="max-w-md text-xs leading-relaxed text-slate-400">
              เก็บเอกสาร Endpoint ทั้งจาก Docs ทางการและ API ที่แงะมาจาก Browser Network Tab แยกตามชั้นหนังสือ
              เพื่อให้ทั้งทีมงานและ AI Agent (ผ่าน MCP) ค้นอ่านและสร้าง Workflow ได้แม่นยำขึ้น
            </p>
            {canEdit && (
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={openCreateShelfModal}
                  className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 hover:border-indigo-500"
                >
                  + สร้างชั้นหนังสือใหม่
                </button>
                {selectedShelfId && (
                  <button
                    type="button"
                    onClick={() => setShowCurlModal(true)}
                    className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    <Terminal className="h-3.5 w-3.5" /> Paste cURL / fetch
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          /* ---- READER MODE ---- */
          <div className="flex h-full flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-6 py-3.5">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-400">
                    {activePage.shelfName} {activePage.section ? `/ ${activePage.section}` : ''}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                      sourceLabel(activePage.source).cls
                    }`}
                  >
                    {sourceLabel(activePage.source).text}
                  </span>
                  {activePage.verificationStatus === 'verified' ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> Verified
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      <Bot className="h-3 w-3" />{' '}
                      {activePage.verificationStatus === 'updated_by_ai'
                        ? 'Updated by AI — Needs Review'
                        : 'AI Draft — Unverified'}
                    </span>
                  )}
                </div>
                <h1 className="text-lg font-bold text-slate-100">{activePage.title}</h1>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {canEdit && activePage.verificationStatus !== 'verified' && (
                  <button
                    type="button"
                    onClick={handleVerifyPage}
                    className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Verify
                  </button>
                )}
                {activePage.pageType === 'endpoint' && onUseEndpointInWorkflow && (
                  <button
                    type="button"
                    onClick={() =>
                      onUseEndpointInWorkflow(
                        activePage,
                        shelves.find((s) => s.id === activePage.shelfId)
                      )
                    }
                    className="flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Use in Workflow
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenRevisions}
                  className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${
                    showRevisions
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-200'
                      : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:text-slate-50'
                  }`}
                >
                  <History className="h-3.5 w-3.5" /> Revisions ({activePage.revisionCount ?? 0})
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={startEditActivePage}
                      className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500"
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={handleDeletePage}
                      onBlur={() => setConfirmDeletePageId(null)}
                      className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs ${
                        confirmDeletePageId === activePage.id
                          ? 'border-rose-500 bg-rose-600 font-bold text-white'
                          : 'border-slate-800 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400'
                      }`}
                      title="Delete page"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {confirmDeletePageId === activePage.id && <span>Confirm?</span>}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                {/* Endpoint URL Banner */}
                {activePage.pageType === 'endpoint' && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`shrink-0 rounded-md border px-2.5 py-1 font-mono text-xs font-bold ${
                          METHOD_BADGE[activePage.httpMethod ?? 'GET'] ??
                          'bg-slate-800 text-slate-200 border-slate-700'
                        }`}
                      >
                        {activePage.httpMethod ?? 'GET'}
                      </span>
                      <code className="truncate font-mono text-sm text-sky-300">
                        {activePage.path || '/'}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(activePage.path);
                        setCopiedPath(true);
                        setTimeout(() => setCopiedPath(false), 1500);
                      }}
                      className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:text-slate-50"
                    >
                      {copiedPath ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copiedPath ? 'Copied' : 'Copy Path'}
                    </button>
                  </div>
                )}

                {/* Tags & Meta */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activePage.tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300"
                      >
                        <Tag className="h-2.5 w-2.5 text-indigo-400" /> {t}
                      </span>
                    ))}
                  </div>
                  <div className="text-[10.5px] text-slate-500">
                    Updated by <span className="text-slate-300">{activePage.updatedBy}</span> ·{' '}
                    {new Date(activePage.updatedAt).toLocaleString()}
                    {activePage.lastVerifiedAt && (
                      <>
                        {' '}
                        · Verified {new Date(activePage.lastVerifiedAt).toLocaleDateString()}
                      </>
                    )}
                  </div>
                </div>

                {/* Used in Workflows reverse lookup */}
                {activePage.usages && activePage.usages.length > 0 && (
                  <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-3.5">
                    <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-indigo-300">
                      <WorkflowIcon className="h-3.5 w-3.5" />
                      Used in {activePage.usages.length} Workflow Node(s)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activePage.usages.map((u, idx) => (
                        <button
                          key={`${u.workflowId}-${u.nodeId}-${idx}`}
                          type="button"
                          onClick={() => onJumpToWorkflowNode?.(u.workflowId, u.nodeId)}
                          className="flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-slate-900/90 px-2.5 py-1 text-xs text-slate-200 hover:border-indigo-400 hover:text-slate-50"
                        >
                          <span className="font-medium">{u.workflowName}</span>
                          <span className="text-slate-500">→</span>
                          <span className="text-indigo-300">{u.nodeLabel}</span>
                          {u.matchType === 'path_match' && (
                            <span className="text-[9px] text-slate-500">(path match)</span>
                          )}
                          <ArrowUpRight className="h-3 w-3 text-slate-400" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Headers & Query Params */}
                {(activePage.requiredHeaders.length > 0 || activePage.queryParams.length > 0) && (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {activePage.requiredHeaders.length > 0 && (
                      <div className="rounded-xl border border-slate-800 bg-slate-900/40 overflow-hidden">
                        <div className="border-b border-slate-800 bg-slate-900/80 px-3.5 py-2 text-[11px] font-semibold text-slate-300">
                          Headers ({activePage.requiredHeaders.length})
                        </div>
                        <div className="divide-y divide-slate-800/70">
                          {activePage.requiredHeaders.map((h, i) => (
                            <div key={i} className="px-3.5 py-2 text-xs space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-medium text-indigo-300">
                                  {h.key}
                                  {h.required && <span className="ml-1 text-rose-400">*</span>}
                                </span>
                                <code
                                  className={`font-mono text-[11px] ${
                                    h.sampleValue.includes('REDACTED')
                                      ? 'text-emerald-400'
                                      : 'text-slate-300'
                                  }`}
                                >
                                  {h.sampleValue || '-'}
                                </code>
                              </div>
                              {h.description && (
                                <div className="text-[11px] text-slate-400">{h.description}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activePage.queryParams.length > 0 && (
                      <div className="rounded-xl border border-slate-800 bg-slate-900/40 overflow-hidden">
                        <div className="border-b border-slate-800 bg-slate-900/80 px-3.5 py-2 text-[11px] font-semibold text-slate-300">
                          Query Parameters ({activePage.queryParams.length})
                        </div>
                        <div className="divide-y divide-slate-800/70">
                          {activePage.queryParams.map((q, i) => (
                            <div key={i} className="px-3.5 py-2 text-xs space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-medium text-sky-300">
                                  {q.key}{' '}
                                  <span className="text-[10px] font-normal text-slate-500">
                                    ({q.type})
                                  </span>
                                </span>
                                <code className="font-mono text-[11px] text-slate-300">
                                  {q.sampleValue || '-'}
                                </code>
                              </div>
                              {q.description && (
                                <div className="text-[11px] text-slate-400">{q.description}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Markdown Content */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/35 p-5">
                  <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    {activePage.pageType === 'guide' ? 'Documentation Guide' : 'Notes & Gotchas'}
                  </div>
                  <MarkdownViewer content={activePage.content} />
                </div>

                {/* Request / Response JSON Samples */}
                {(activePage.requestSampleJson || activePage.responseSampleJson) && (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {activePage.requestSampleJson && (
                      <div className="rounded-xl border border-slate-800 bg-[var(--surface-code)] overflow-hidden">
                        <div className="border-b border-slate-800 bg-slate-900/80 px-3.5 py-2 text-[11px] font-semibold text-emerald-300">
                          Request Sample JSON
                        </div>
                        <pre className="max-h-72 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-emerald-100">
                          {activePage.requestSampleJson}
                        </pre>
                      </div>
                    )}
                    {activePage.responseSampleJson && (
                      <div className="rounded-xl border border-slate-800 bg-[var(--surface-code)] overflow-hidden">
                        <div className="border-b border-slate-800 bg-slate-900/80 px-3.5 py-2 text-[11px] font-semibold text-sky-300">
                          Response Sample JSON
                        </div>
                        <pre className="max-h-72 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-sky-100">
                          {activePage.responseSampleJson}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Revisions Side Panel */}
              {showRevisions && (
                <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-900/70">
                  <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <History className="h-3.5 w-3.5 text-indigo-400" />
                      Revision History
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowRevisions(false)}
                      className="text-slate-400 hover:text-slate-50"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                    {loadingRevisions ? (
                      <div className="py-8 text-center text-xs text-slate-400">Loading...</div>
                    ) : revisions.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-500">
                        ยังไม่มีประวัติการแก้ไข (จะบันทึกอัตโนมัติเมื่อคนหรือ AI แก้ทับหน้านี้)
                      </div>
                    ) : (
                      revisions.map((rev) => (
                        <div
                          key={rev.id}
                          className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[11px] font-bold text-indigo-300">
                              Rev #{rev.revisionNumber}
                            </span>
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                                rev.authorType === 'agent'
                                  ? 'bg-fuchsia-500/20 text-fuchsia-300'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              {rev.authorType === 'agent' ? 'AI Agent' : rev.author}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-300">{rev.changeSummary}</div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(rev.createdAt).toLocaleString()}
                          </div>
                          <div className="rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-400">
                            <div className="truncate text-slate-200">{rev.snapshot.title}</div>
                            {rev.snapshot.path && (
                              <div className="truncate text-sky-400">
                                {rev.snapshot.httpMethod} {rev.snapshot.path}
                              </div>
                            )}
                          </div>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleRevertRevision(rev)}
                              onBlur={() => setConfirmRevertRevId(null)}
                              className={`flex w-full items-center justify-center gap-1 rounded-lg border py-1 text-[11px] font-medium ${
                                confirmRevertRevId === rev.id
                                  ? 'border-amber-400 bg-amber-600 font-bold text-white'
                                  : 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                              }`}
                            >
                              <RotateCcw className="h-3 w-3" />{' '}
                              {confirmRevertRevId === rev.id
                                ? `Confirm Revert to #${rev.revisionNumber}?`
                                : `Revert to Rev #${rev.revisionNumber}`}
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </aside>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Paste cURL / fetch Modal */}
      {showCurlModal && (
        <CurlImportModal
          onClose={() => setShowCurlModal(false)}
          onApply={applySnippetToDraft}
        />
      )}

      {/* Markdown (.md) Folder Sync & Export Modal */}
      {showMdSyncModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FolderSync className="h-4 w-4 text-sky-400" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Markdown Folder Auto-Mirror & Sync (`.md`)
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Mirror เอกสาร Wiki ออกเป็นไฟล์ `.md` (YAML frontmatter + secret-safe) เพื่อ commit ขึ้น Git หรือเปิดใน VS Code / Obsidian
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMdSyncModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              {/* Auto-Mirror Toggle */}
              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
                <div>
                  <div className="font-semibold text-slate-100">Auto-Mirror on Save / MCP Update</div>
                  <div className="text-[11px] text-slate-400">
                    อัปเดตไฟล์ `.md` และ `INDEX.md` อัตโนมัติทุกครั้งที่คนหรือ AI Agent แก้ไข Wiki
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!canEdit || mdSyncBusy !== null}
                  onClick={async () => {
                    if (!mdSyncSettings) return;
                    setMdSyncBusy('save');
                    try {
                      const updated = await api.updateWikiMdSyncSettings({
                        enabled: !mdSyncSettings.enabled,
                      });
                      setMdSyncSettings(updated);
                      onNotify(
                        updated.enabled
                          ? `Auto-Mirror ON (${updated.fileCount} .md files synced)`
                          : 'Auto-Mirror paused'
                      );
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Failed to update setting');
                    } finally {
                      setMdSyncBusy(null);
                    }
                  }}
                  className={`rounded-full px-3.5 py-1 text-[11px] font-bold transition ${
                    mdSyncSettings?.enabled
                      ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                  } disabled:opacity-50`}
                >
                  {mdSyncSettings?.enabled ? 'ENABLED' : 'DISABLED'}
                </button>
              </div>

              {/* Target Folder Path */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-slate-400">
                  Target Markdown Folder (relative to project root or absolute path)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={mdDirInput}
                    disabled={!canEdit}
                    onChange={(e) => setMdDirInput(e.target.value)}
                    placeholder="wiki-kb"
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-sky-300 focus:border-sky-500 focus:outline-none disabled:opacity-50"
                  />
                  {canEdit && (
                    <button
                      type="button"
                      disabled={mdSyncBusy !== null}
                      onClick={async () => {
                        setMdSyncBusy('save');
                        try {
                          const updated = await api.updateWikiMdSyncSettings({
                            dirPath: mdDirInput.trim(),
                          });
                          setMdSyncSettings(updated);
                          setMdDirInput(updated.dirPath);
                          onNotify(`Saved Markdown folder: ${updated.resolvedDir}`);
                        } catch (err) {
                          onNotify(err instanceof Error ? err.message : 'Invalid folder path');
                        } finally {
                          setMdSyncBusy(null);
                        }
                      }}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      Save Path
                    </button>
                  )}
                </div>
                {mdSyncSettings && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-[10.5px] text-slate-400 space-y-0.5">
                    <div className="truncate">
                      Path: <span className="text-slate-200">{mdSyncSettings.resolvedDir}</span>
                    </div>
                    <div>
                      Files: <span className="text-sky-300">{mdSyncSettings.fileCount} .md file(s)</span>
                      {mdSyncSettings.lastSyncedAt && (
                        <> · Last synced: {new Date(mdSyncSettings.lastSyncedAt).toLocaleString()}</>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Action Buttons: Push / Pull / Download ZIP */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={!canEdit || mdSyncBusy !== null}
                  onClick={async () => {
                    setMdSyncBusy('push');
                    try {
                      const res = await api.pushWikiToMarkdown();
                      setMdSyncSettings(res.settings);
                      onNotify(`Synced ${res.writtenCount} .md file(s) to ${res.resolvedDir}`);
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Push to .md failed');
                    } finally {
                      setMdSyncBusy(null);
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                >
                  {mdSyncBusy === 'push' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Push DB → .md
                </button>

                <button
                  type="button"
                  disabled={!canEdit || mdSyncBusy !== null}
                  onClick={async () => {
                    setMdSyncBusy('pull');
                    try {
                      const res = await api.pullWikiFromMarkdown();
                      setMdSyncSettings(res.settings);
                      await loadShelvesAndPages();
                      if (selectedPageId) {
                        void loadPageDetail(selectedPageId);
                      }
                      onNotify(
                        `Pulled from .md: +${res.createdShelves} shelves, +${res.createdPages} new, ${res.updatedPages} updated, ${res.unchangedPages} unchanged`
                      );
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Pull from .md failed');
                    } finally {
                      setMdSyncBusy(null);
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  {mdSyncBusy === 'pull' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Pull .md → DB
                </button>

                <a
                  href={api.getWikiMarkdownZipUrl()}
                  download
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-indigo-500 hover:text-slate-50"
                >
                  <Download className="h-3.5 w-3.5 text-indigo-400" />
                  Export .md ZIP
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Shelf Modal */}
      {shelfModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Library className="h-4 w-4 text-indigo-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  {shelfModal.mode === 'edit' ? 'Edit Bookshelf' : 'Create New API Bookshelf'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShelfModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5 p-5">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Shelf Name (ชื่อระบบ / เจ้า API) *
                </label>
                <input
                  type="text"
                  value={shelfForm.name}
                  onChange={(e) => setShelfForm({ ...shelfForm, name: e.target.value })}
                  placeholder="เช่น Kissflow API, SAP OData, Line Messaging"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">Description</label>
                <input
                  type="text"
                  value={shelfForm.description}
                  onChange={(e) => setShelfForm({ ...shelfForm, description: e.target.value })}
                  placeholder="คำอธิบายสั้นๆ ของชั้นหนังสือนี้"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Link HTTP Connection (optional)
                  </label>
                  <select
                    value={shelfForm.connectionId}
                    onChange={(e) => setShelfForm({ ...shelfForm, connectionId: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">— None —</option>
                    {connections
                      .filter((c) => (c.kind ?? 'http') === 'http')
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">Color</label>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {SHELF_COLORS.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() => setShelfForm({ ...shelfForm, color: c.key })}
                        className={`h-6 w-6 rounded-full ${c.dot} transition ${
                          shelfForm.color === c.key
                            ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900 scale-110'
                            : 'opacity-60 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Global Overview Notes (Auth / Rate Limit / Rules for Agent)
                </label>
                <textarea
                  rows={3}
                  value={shelfForm.overviewNotes}
                  onChange={(e) => setShelfForm({ ...shelfForm, overviewNotes: e.target.value })}
                  placeholder="เช่น Kissflow ใช้ X-Access-Key-Id + X-Access-Key-Secret และจำกัด 60 req/min"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button
                type="button"
                onClick={() => setShelfModal(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveShelf}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                {shelfModal.mode === 'edit' ? 'Save Changes' : 'Create Shelf'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
