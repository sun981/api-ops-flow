import { describe, expect, it } from 'vitest';
import { decideRemoteAction, type LiveSyncState, type WorkflowLiveEvent } from './index.js';

const AT = '2026-12-01T00:00:00.000Z';

function updated(workflowId: string, revision: number, actorType: 'human' | 'agent' | 'system' = 'agent'): WorkflowLiveEvent {
  return { type: 'workflow.updated', workflowId, at: AT, actorType, revision, reviewStatus: 'pending_review', projectId: null };
}

function state(partial: Partial<LiveSyncState> = {}): LiveSyncState {
  return { activeWorkflowId: 'wf_a', knownRevision: 3, dirty: false, busy: false, ...partial };
}

describe('liveSync', () => {
  it('event for another workflow only refreshes list', () => {
    expect(decideRemoteAction(updated('wf_b', 9), state())).toEqual(['refresh_list']);
  });

  it('own echo ignored', () => {
    expect(decideRemoteAction(updated('wf_a', 3), state())).toEqual(['refresh_list']);
    expect(decideRemoteAction(updated('wf_a', 2), state())).toEqual(['refresh_list']);
  });

  it('clean canvas reloads on newer revision', () => {
    expect(decideRemoteAction(updated('wf_a', 4), state())).toEqual(['refresh_list', 'reload_active']);
  });

  it('dirty canvas flags conflict', () => {
    expect(decideRemoteAction(updated('wf_a', 4), state({ dirty: true }))).toEqual(['refresh_list', 'flag_conflict']);
  });

  it('busy canvas flags instead of reloading', () => {
    expect(decideRemoteAction(updated('wf_a', 4), state({ busy: true }))).toEqual(['refresh_list', 'flag_conflict']);
  });

  it('deleted active workflow', () => {
    const del = (workflowId: string): WorkflowLiveEvent => ({ type: 'workflow.deleted', workflowId, at: AT, actorType: 'human' });
    expect(decideRemoteAction(del('wf_a'), state())).toEqual(['refresh_list', 'active_deleted']);
    expect(decideRemoteAction(del('wf_b'), state())).toEqual(['refresh_list']);
  });

  it('workflow.created refreshes list', () => {
    const ev: WorkflowLiveEvent = { type: 'workflow.created', workflowId: 'wf_new', at: AT, actorType: 'agent', revision: 1, reviewStatus: 'pending_review', projectId: null };
    expect(decideRemoteAction(ev, state())).toEqual(['refresh_list']);
  });

  it('draft and comment events for active workflow', () => {
    const draft = (workflowId: string): WorkflowLiveEvent => ({ type: 'draft.updated', workflowId, at: AT, actorType: 'agent', draftId: 'd1', draftRevision: 2, status: 'pending_review' });
    const comments = (workflowId: string): WorkflowLiveEvent => ({ type: 'comments.changed', workflowId, at: AT, actorType: 'human', nodeId: 'n1' });
    expect(decideRemoteAction(draft('wf_a'), state())).toEqual(['refresh_drafts']);
    expect(decideRemoteAction(comments('wf_a'), state())).toEqual(['refresh_comments']);
    expect(decideRemoteAction(draft('wf_b'), state())).toEqual([]);
    expect(decideRemoteAction(comments('wf_b'), state())).toEqual([]);
  });

  it('null knownRevision treats any revision as newer', () => {
    expect(decideRemoteAction(updated('wf_a', 1), state({ knownRevision: null }))).toEqual(['refresh_list', 'reload_active']);
  });
});
