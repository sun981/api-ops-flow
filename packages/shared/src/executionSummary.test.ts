import { describe, expect, it } from 'vitest';
import type { ExecutionDetail, ExecutionItemLog } from './types.js';
import {
  applyPatchSetFields,
  buildExecutionFailureSummary,
  computeChangedPayloadPaths,
  normalizeFailureMessage,
} from './executionSummary.js';

function makeDetail(itemLogs: ExecutionItemLog[]): ExecutionDetail {
  const successCount = itemLogs.filter((i) => i.status === 'success').length;
  const failedCount = itemLogs.filter((i) => i.status === 'failed').length;
  return {
    id: 'exec_test_1',
    workflowId: 'wf_test_1',
    workflowName: 'Test Workflow',
    env: 'DEV',
    mode: 'full',
    targetNodeId: null,
    parentExecutionId: null,
    status: 'completed',
    totalItems: itemLogs.length,
    successCount,
    failedCount,
    skippedCount: 0,
    exportFileName: null,
    error: null,
    startedAt: '2026-12-01T00:00:00.000Z',
    finishedAt: '2026-12-01T00:01:00.000Z',
    nodeRuns: [],
    itemLogs,
  };
}

describe('executionSummary & patch helpers', () => {
  it('groups rows failing with different per-row values into a single failure group while keeping distinct errors separate', () => {
    const items: ExecutionItemLog[] = [
      // 3 rows failing with 422 taxId invalid (different quoted values & URLs)
      ...[0, 1, 2].map((idx): ExecutionItemLog => ({
        id: `item_tax_${idx}`,
        executionId: 'exec_test_1',
        loopNodeId: 'lp1',
        itemIndex: idx,
        status: 'failed',
        originalRow: { taxId: `BAD-${idx}` },
        mappedPayload: { taxId: `BAD-${idx}` },
        httpMethod: 'PUT',
        requestUrl: `http://mock/api/v1/users/usr_abc_${idx}`,
        maskedHeaders: {},
        requestBody: { taxId: `BAD-${idx}` },
        httpStatus: 422,
        responseBody: {
          status: 'error',
          field: 'taxId',
          message: `Invalid taxId format: "BAD-${idx}"`,
        },
        errorMessage: 'HTTP 422',
        durationMs: 12,
        steps: [
          {
            nodeId: 'http_post',
            nodeLabel: 'POST Create',
            nodeType: 'http_request',
            ok: true,
            httpMethod: 'POST',
            requestUrl: 'http://mock/api/v1/users',
            maskedHeaders: {},
            requestBody: {},
            httpStatus: 201,
            responseBody: { id: `usr_abc_${idx}` },
            errorMessage: null,
            durationMs: 5,
          },
          {
            nodeId: 'http_put',
            nodeLabel: 'PUT Update',
            nodeType: 'http_request',
            ok: false,
            httpMethod: 'PUT',
            requestUrl: `http://mock/api/v1/users/usr_abc_${idx}`,
            maskedHeaders: {},
            requestBody: { taxId: `BAD-${idx}` },
            httpStatus: 422,
            responseBody: {
              status: 'error',
              field: 'taxId',
              message: `Invalid taxId format: "BAD-${idx}"`,
            },
            errorMessage: 'HTTP 422',
            durationMs: 7,
          },
        ],
        createdAt: `2026-12-01T00:00:0${idx}.000Z`,
      })),
      // 1 distinct error (400 INVALID_EMAIL)
      {
        id: 'item_email_3',
        executionId: 'exec_test_1',
        loopNodeId: 'lp1',
        itemIndex: 3,
        status: 'failed',
        originalRow: { email: 'not-an-email' },
        mappedPayload: { email: 'not-an-email' },
        httpMethod: 'PUT',
        requestUrl: 'http://mock/api/v1/users/usr_abc_3',
        maskedHeaders: {},
        requestBody: { email: 'not-an-email' },
        httpStatus: 400,
        responseBody: {
          status: 'error',
          code: 'INVALID_EMAIL',
          message: 'Invalid email "not-an-email"',
        },
        errorMessage: 'HTTP 400',
        durationMs: 8,
        steps: [
          {
            nodeId: 'http_put',
            nodeLabel: 'PUT Update',
            nodeType: 'http_request',
            ok: false,
            httpMethod: 'PUT',
            requestUrl: 'http://mock/api/v1/users/usr_abc_3',
            maskedHeaders: {},
            requestBody: { email: 'not-an-email' },
            httpStatus: 400,
            responseBody: {
              status: 'error',
              code: 'INVALID_EMAIL',
              message: 'Invalid email "not-an-email"',
            },
            errorMessage: 'HTTP 400',
            durationMs: 8,
          },
        ],
        createdAt: '2026-12-01T00:00:03.000Z',
      },
    ];

    const summary = buildExecutionFailureSummary(makeDetail(items), { sampleSize: 2 });
    expect(summary.totalFailedItems).toBe(4);
    expect(summary.groupCount).toBe(2);
    expect(summary.groups[0].count).toBe(3);
    expect(summary.groups[0].httpStatus).toBe(422);
    expect(summary.groups[0].field).toBe('taxId');
    expect(summary.groups[0].failedNodeId).toBe('http_put');
    expect(summary.groups[0].itemIds).toEqual(['item_tax_0', 'item_tax_1', 'item_tax_2']);
    expect(summary.groups[0].sampleItems).toHaveLength(2);
    expect(summary.groups[0].sampleItems[0].succeededStepsCount).toBe(1);
    expect(summary.groups[0].sampleItems[0].failedStepIndex).toBe(1);
    expect(summary.groups[0].summary).toContain('422');
    expect(summary.groups[0].summary).toContain('3 rows');

    expect(summary.groups[1].count).toBe(1);
    expect(summary.groups[1].errorCode).toBe('INVALID_EMAIL');
  });

  it('deduplicates multi-attempt items by latest attempt so retried-and-succeeded items are cleared', () => {
    const items: ExecutionItemLog[] = [
      {
        id: 'item_first_fail',
        executionId: 'exec_test_1',
        loopNodeId: 'lp1',
        itemIndex: 0,
        status: 'failed',
        originalRow: null,
        mappedPayload: { email: 'bad' },
        httpMethod: 'POST',
        requestUrl: 'http://mock/users',
        maskedHeaders: {},
        requestBody: { email: 'bad' },
        httpStatus: 400,
        responseBody: { message: 'Invalid email' },
        errorMessage: 'HTTP 400',
        durationMs: 10,
        createdAt: '2026-12-01T00:00:01.000Z',
      },
      {
        id: 'item_second_ok',
        executionId: 'exec_test_1',
        loopNodeId: 'lp1',
        itemIndex: 0,
        status: 'success',
        originalRow: null,
        mappedPayload: { email: 'good@corp.local' },
        httpMethod: 'POST',
        requestUrl: 'http://mock/users',
        maskedHeaders: {},
        requestBody: { email: 'good@corp.local' },
        httpStatus: 201,
        responseBody: { ok: true },
        errorMessage: null,
        durationMs: 10,
        createdAt: '2026-12-01T00:00:05.000Z',
      },
    ];

    const summary = buildExecutionFailureSummary(makeDetail(items));
    expect(summary.totalFailedItems).toBe(0);
    expect(summary.groupCount).toBe(0);
  });

  it('applies dot-path setFields safely, rejects prototype pollution, and computes changed paths', () => {
    const before = {
      email: 'bad-email',
      profile: { firstName: '', lastName: 'Dee' },
      creditLimit: 50000,
    };
    const after = applyPatchSetFields(before, {
      email: 'somchai@corp.local',
      'profile.firstName': 'Somchai',
    });

    // Original object is not mutated
    expect(before.email).toBe('bad-email');
    expect(before.profile.firstName).toBe('');
    expect(after).toEqual({
      email: 'somchai@corp.local',
      profile: { firstName: 'Somchai', lastName: 'Dee' },
      creditLimit: 50000,
    });
    expect(computeChangedPayloadPaths(before, after)).toEqual(['email', 'profile.firstName']);

    expect(() => applyPatchSetFields(before, { '__proto__.polluted': true })).toThrow(
      /Invalid or unsafe field path/i
    );
    expect(() => applyPatchSetFields(before, { 'constructor.prototype.x': 1 })).toThrow(
      /Invalid or unsafe field path/i
    );
  });

  it('normalizes row-specific literals, emails, UUIDs, and prefixed IDs consistently', () => {
    expect(
      normalizeFailureMessage('User usr_abc123_x1 with email alice@corp.local failed: "bad1"')
    ).toBe('User <id> with email <email> failed: "<value>"');
  });
});
