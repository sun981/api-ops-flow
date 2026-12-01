import type { ReviewStatus, WorkflowDraftStatus } from './types.js';

/**
 * Live workflow sync contract (SSE `/api/events/stream`).
 * Events are intentionally THIN: ids, revision numbers, statuses and actor types only.
 * They MUST NEVER carry graph, node config, header values, summaries, or comment bodies —
 * clients refetch through the existing secret-redacting REST endpoints.
 */
export type LiveActorType = 'human' | 'agent' | 'system';

interface LiveEventBase {
  workflowId: string;
  at: string;
  actorType: LiveActorType;
}

export type WorkflowLiveEvent =
  | (LiveEventBase & {
      type: 'workflow.created' | 'workflow.updated';
      revision: number;
      reviewStatus: ReviewStatus;
      projectId: string | null;
    })
  | (LiveEventBase & { type: 'workflow.deleted' })
  | (LiveEventBase & {
      type: 'draft.updated';
      draftId: string;
      draftRevision: number;
      status: WorkflowDraftStatus;
    })
  | (LiveEventBase & { type: 'comments.changed'; nodeId: string });

export type WorkflowStreamMessage = WorkflowLiveEvent | { type: 'hello'; at: string };

export interface LiveSyncState {
  activeWorkflowId: string | null;
  /** Revision of the workflow currently held by the canvas (null = unknown). */
  knownRevision: number | null;
  /** Canvas has unsaved local edits. */
  dirty: boolean;
  /** Canvas must not be reloaded underneath the user (running execution, component drill-down). */
  busy: boolean;
}

export type RemoteAction =
  | 'refresh_list'
  | 'reload_active'
  | 'flag_conflict'
  | 'active_deleted'
  | 'refresh_drafts'
  | 'refresh_comments';

/** Keys that must never appear in a serialized live event (asserted by backend tests). */
export const LIVE_EVENT_FORBIDDEN_KEYS = [
  'graph',
  'graphJson',
  'config',
  'headers',
  'body',
  'aiSummary',
  'snapshot',
] as const;

/**
 * Decides how an open tab reacts to a live event. Pure — shared by frontend hook and tests.
 */
export function decideRemoteAction(ev: WorkflowLiveEvent, state: LiveSyncState): RemoteAction[] {
  const isActive = state.activeWorkflowId !== null && ev.workflowId === state.activeWorkflowId;

  switch (ev.type) {
    case 'workflow.created':
      return ['refresh_list'];
    case 'workflow.deleted':
      return isActive ? ['refresh_list', 'active_deleted'] : ['refresh_list'];
    case 'workflow.updated': {
      if (!isActive) return ['refresh_list'];
      const isNewer = state.knownRevision === null || ev.revision > state.knownRevision;
      if (!isNewer) return ['refresh_list'];
      return state.dirty || state.busy
        ? ['refresh_list', 'flag_conflict']
        : ['refresh_list', 'reload_active'];
    }
    case 'draft.updated':
      return isActive ? ['refresh_drafts'] : [];
    case 'comments.changed':
      return isActive ? ['refresh_comments'] : [];
  }
}
