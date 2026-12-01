import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  decideRemoteAction,
  type LiveActorType,
  type WorkflowLiveEvent,
} from '@api-ops/shared';
import { api } from '../api/client';

export type RemoteChange =
  | { kind: 'updated'; revision: number; actorType: LiveActorType }
  | { kind: 'deleted' };

export type LiveConnection = 'connected' | 'reconnecting';

export interface WorkflowLiveSyncOptions {
  /** False until auth is resolved / a user is signed in (stream is session-protected). */
  enabled: boolean;
  activeWorkflowId: string | null;
  /** Revision currently held by the canvas; owned by App (set on load and on save). */
  knownRevisionRef: MutableRefObject<number | null>;
  dirty: boolean;
  /** Execution running or component drill-down open: never reload underneath the user. */
  busy: boolean;
  saving: boolean;
  reloadActiveWorkflow: () => Promise<void>;
  refreshWorkflowList: () => Promise<void>;
  refreshDrafts: (workflowId: string) => Promise<void>;
  refreshComments: (workflowId: string) => Promise<void>;
  notify: (
    message: string,
    tone?: 'info' | 'success' | 'error' | 'warning',
    action?: { label: string; onClick: () => void }
  ) => void;
  onReviewDraft: (draftId: string) => void;
}

const LIST_DEBOUNCE_MS = 300;

/**
 * Subscribes once to `/api/events/stream` and keeps the open tab in sync:
 * sidebar list, active workflow (auto-reload when clean, conflict flag when dirty/busy),
 * drafts and comments. Events are thin; all data is refetched via the redacting REST API.
 */
export function useWorkflowLiveSync(opts: WorkflowLiveSyncOptions) {
  const [connection, setConnection] = useState<LiveConnection>('reconnecting');
  const [remoteChange, setRemoteChange] = useState<RemoteChange | null>(null);

  const optsRef = useRef(opts);
  optsRef.current = opts;

  const listenersRef = useRef(new Set<(ev: WorkflowLiveEvent) => void>());
  const queueRef = useRef<WorkflowLiveEvent[]>([]);
  /** Own non-Save writes in flight (lock toggle, …): their echoes are queued like Save's. */
  const ownWritesRef = useRef(0);
  const listTimerRef = useRef<number | null>(null);
  const failureNotifiedRef = useRef(false);

  const reportFailure = useCallback(() => {
    if (failureNotifiedRef.current) return;
    failureNotifiedRef.current = true;
    optsRef.current.notify('Live sync refresh failed — will retry', 'warning');
  }, []);

  const runSafely = useCallback(
    async (fn: () => Promise<void>) => {
      try {
        await fn();
        failureNotifiedRef.current = false;
      } catch {
        reportFailure();
      }
    },
    [reportFailure]
  );

  const scheduleListRefresh = useCallback(() => {
    if (listTimerRef.current !== null) window.clearTimeout(listTimerRef.current);
    listTimerRef.current = window.setTimeout(() => {
      listTimerRef.current = null;
      void runSafely(() => optsRef.current.refreshWorkflowList());
    }, LIST_DEBOUNCE_MS);
  }, [runSafely]);

  const applyEvent = useCallback(
    (ev: WorkflowLiveEvent) => {
      const o = optsRef.current;
      const workflowIdAtStart = o.activeWorkflowId;
      const actions = decideRemoteAction(ev, {
        activeWorkflowId: o.activeWorkflowId,
        knownRevision: o.knownRevisionRef.current,
        dirty: o.dirty,
        busy: o.busy,
      });
      const stillActive = () => optsRef.current.activeWorkflowId === workflowIdAtStart;

      for (const action of actions) {
        switch (action) {
          case 'refresh_list':
            scheduleListRefresh();
            break;
          case 'reload_active':
            void runSafely(async () => {
              if (!stillActive()) return;
              await o.reloadActiveWorkflow();
              if (!stillActive()) return;
              setRemoteChange(null);
              o.notify(
                'actorType' in ev && ev.actorType === 'agent'
                  ? 'Workflow updated by AI Agent'
                  : 'Workflow updated elsewhere',
                'info'
              );
            });
            break;
          case 'flag_conflict':
            if (ev.type === 'workflow.updated') {
              setRemoteChange({ kind: 'updated', revision: ev.revision, actorType: ev.actorType });
            }
            break;
          case 'active_deleted':
            setRemoteChange({ kind: 'deleted' });
            break;
          case 'refresh_drafts':
            void runSafely(async () => {
              if (!workflowIdAtStart || !stillActive()) return;
              await o.refreshDrafts(workflowIdAtStart);
              if (!stillActive()) return;
              if (ev.type === 'draft.updated' && ev.status === 'pending_review') {
                o.notify(`AI proposed changes (rev ${ev.draftRevision})`, 'info', {
                  label: 'Review',
                  onClick: () => optsRef.current.onReviewDraft(ev.draftId),
                });
              }
            });
            break;
          case 'refresh_comments':
            void runSafely(async () => {
              if (!workflowIdAtStart || !stillActive()) return;
              await o.refreshComments(workflowIdAtStart);
            });
            break;
        }
      }

      for (const listener of listenersRef.current) {
        try {
          listener(ev);
        } catch {
          // listener errors never break live sync
        }
      }
    },
    [runSafely, scheduleListRefresh]
  );

  const handleEvent = useCallback(
    (ev: WorkflowLiveEvent) => {
      // Our own write's echo can arrive before its HTTP response: hold events until it resolves
      // (and knownRevision has been advanced).
      if (optsRef.current.saving || ownWritesRef.current > 0) {
        queueRef.current.push(ev);
        return;
      }
      applyEvent(ev);
    },
    [applyEvent]
  );

  const resync = useCallback(() => {
    const o = optsRef.current;
    scheduleListRefresh();
    const id = o.activeWorkflowId;
    if (!id) return;
    void runSafely(async () => {
      await o.refreshDrafts(id);
      await o.refreshComments(id);
      const wf = await api.getWorkflow(id);
      if (optsRef.current.activeWorkflowId !== id) return;
      handleEvent({
        type: 'workflow.updated',
        workflowId: wf.id,
        at: new Date().toISOString(),
        actorType: 'human',
        revision: wf.revision,
        reviewStatus: wf.reviewStatus,
        projectId: wf.projectId ?? null,
      });
    });
  }, [handleEvent, runSafely, scheduleListRefresh]);

  useEffect(() => {
    if (!opts.enabled) {
      setConnection('reconnecting');
      return;
    }
    const unsubscribe = api.subscribeWorkflowEvents(handleEvent, (status, isResync) => {
      setConnection(status);
      if (status === 'connected' && isResync) resync();
    });
    return () => {
      unsubscribe();
      if (listTimerRef.current !== null) window.clearTimeout(listTimerRef.current);
    };
  }, [opts.enabled, handleEvent, resync]);

  const drainQueue = useCallback(() => {
    if (optsRef.current.saving || ownWritesRef.current > 0 || queueRef.current.length === 0) return;
    const pending = queueRef.current;
    queueRef.current = [];
    for (const ev of pending) applyEvent(ev);
  }, [applyEvent]);

  // Drain events held while a save was in flight (knownRevision is updated by then).
  useEffect(() => {
    if (!opts.saving) drainQueue();
  }, [opts.saving, drainQueue]);

  /**
   * Wraps an own write other than Save (e.g. lock toggle). The caller must advance
   * knownRevisionRef inside `fn` from the response; echoes are applied afterwards.
   */
  const withOwnWrite = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      ownWritesRef.current += 1;
      try {
        return await fn();
      } finally {
        ownWritesRef.current -= 1;
        drainQueue();
      }
    },
    [drainQueue]
  );

  // A different workflow means a different conflict context.
  useEffect(() => {
    setRemoteChange(null);
  }, [opts.activeWorkflowId]);

  const addEventListener = useCallback((fn: (ev: WorkflowLiveEvent) => void) => {
    listenersRef.current.add(fn);
    return () => {
      listenersRef.current.delete(fn);
    };
  }, []);

  return { connection, remoteChange, setRemoteChange, addEventListener, withOwnWrite };
}
