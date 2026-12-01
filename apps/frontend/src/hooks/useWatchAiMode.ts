import { useEffect, useRef, useState } from 'react';
import {
  buildDiffOverlayGraph,
  changedNodeIdsBetween,
  type DiffOverlayGraph,
  type WorkflowChangeDraft,
  type WorkflowLiveEvent,
} from '@api-ops/shared';
import { api } from '../api/client';

const PULSE_MS = 2000;

export interface WatchAiModeOptions {
  activeWorkflowId: string | null;
  /** Controlled by App so `effectiveLocked` can include "watching" early in render. */
  followedDraftId: string | null;
  setFollowedDraftId: (id: string | null) => void;
  addEventListener: (fn: (ev: WorkflowLiveEvent) => void) => () => void;
  onExit: (reason: string) => void;
}

/** Picks the most recently updated pending draft to follow when Watch AI starts. */
export function pickDraftToWatch(drafts: WorkflowChangeDraft[]): WorkflowChangeDraft | null {
  const pending = drafts.filter((d) => d.status === 'pending_review');
  if (pending.length === 0) return null;
  return [...pending].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

function exitReasonFor(status: WorkflowChangeDraft['status']): string {
  if (status === 'approved') return 'Draft was approved';
  if (status === 'changes_requested') return 'Draft changes were requested';
  if (status === 'needs_re_review') return 'Draft was invalidated';
  return 'Draft is no longer pending review';
}

/**
 * Watch AI: follows one pending AI draft of the active workflow and keeps a diff overlay of it
 * up to date on every `draft.updated` revision. Data comes from the redacting drafts endpoint.
 */
export function useWatchAiMode(opts: WatchAiModeOptions) {
  const { activeWorkflowId, followedDraftId, setFollowedDraftId, addEventListener } = opts;
  const [followedDraft, setFollowedDraft] = useState<WorkflowChangeDraft | null>(null);
  const [overlay, setOverlay] = useState<DiffOverlayGraph | null>(null);
  const [pulseIds, setPulseIds] = useState<Set<string>>(() => new Set());
  const [fitToken, setFitToken] = useState(0);

  const optsRef = useRef(opts);
  optsRef.current = opts;
  const overlayRef = useRef<DiffOverlayGraph | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);

  // Leaving the workflow ends the watch.
  const watchedWorkflowRef = useRef<string | null>(null);
  useEffect(() => {
    if (followedDraftId && watchedWorkflowRef.current && watchedWorkflowRef.current !== activeWorkflowId) {
      setFollowedDraftId(null);
    }
    watchedWorkflowRef.current = activeWorkflowId;
  }, [activeWorkflowId, followedDraftId, setFollowedDraftId]);

  useEffect(() => {
    if (!followedDraftId || !activeWorkflowId) {
      overlayRef.current = null;
      setOverlay(null);
      setFollowedDraft(null);
      setPulseIds(new Set());
      return;
    }

    const workflowId = activeWorkflowId;
    const draftId = followedDraftId;
    let cancelled = false;

    const load = async (isInitial: boolean) => {
      const seq = ++loadSeqRef.current;
      try {
        const draft = await api.getWorkflowDraft(workflowId, draftId);
        // Stale-response guard: workflow switched, watch stopped, or a newer load started.
        if (cancelled || seq !== loadSeqRef.current) return;
        if (draft.status !== 'pending_review') {
          optsRef.current.setFollowedDraftId(null);
          optsRef.current.onExit(exitReasonFor(draft.status));
          return;
        }
        if (!draft.diff) return;
        const next = buildDiffOverlayGraph(draft.diff);
        const changed = changedNodeIdsBetween(isInitial ? null : overlayRef.current, next);
        overlayRef.current = next;
        setFollowedDraft(draft);
        setOverlay(next);
        if (isInitial) setFitToken((t) => t + 1);
        if (!isInitial && changed.length > 0) {
          setPulseIds(new Set(changed));
          if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
          pulseTimerRef.current = window.setTimeout(() => setPulseIds(new Set()), PULSE_MS);
        }
      } catch (err) {
        if (cancelled || seq !== loadSeqRef.current) return;
        const status = (err as { status?: number }).status;
        if (status === 404) {
          optsRef.current.setFollowedDraftId(null);
          optsRef.current.onExit('Draft no longer exists');
        }
      }
    };

    void load(true);
    const off = addEventListener((ev) => {
      if (ev.type === 'draft.updated' && ev.workflowId === workflowId && ev.draftId === draftId) {
        void load(false);
      }
    });

    return () => {
      cancelled = true;
      off();
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    };
  }, [activeWorkflowId, addEventListener, followedDraftId]);

  return {
    watching: followedDraftId !== null,
    followedDraft,
    overlay,
    pulseIds,
    /** Increments when the canvas should fit the view (first overlay after starting). */
    fitToken,
  };
}
