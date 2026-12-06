import { useEffect, useState } from 'react';
import { Bell, Check, Clock, Copy, RefreshCw, Webhook, X } from 'lucide-react';
import type { NotifyOn, WorkflowAutomationSettings } from '@api-ops/shared';
import { api } from '../api/client';

interface WorkflowAutomationModalProps {
  open: boolean;
  workflowId: string | null;
  workflowName: string;
  isLocked: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

const CRON_PRESETS = [
  { label: 'Every 5 min', expr: '*/5 * * * *' },
  { label: 'Every hour', expr: '0 * * * *' },
  { label: 'Daily 08:00', expr: '0 8 * * *' },
  { label: 'Mon-Fri 09:00', expr: '0 9 * * 1-5' },
];

export function WorkflowAutomationModal({
  open,
  workflowId,
  workflowName,
  isLocked,
  onClose,
  onSaved,
}: WorkflowAutomationModalProps) {
  const [settings, setSettings] = useState<WorkflowAutomationSettings>({
    scheduleEnabled: false,
    scheduleCron: '0 8 * * *',
    webhookEnabled: false,
    webhookToken: '',
    notifyWebhookUrl: '',
    notifyOn: 'never',
  });
  const [webhookUrl, setWebhookUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !workflowId) return;
    setLoading(true);
    setError(null);
    void api
      .getWorkflowAutomation(workflowId)
      .then((res) => {
        setSettings(res.settings);
        setWebhookUrl(res.webhookUrl);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [open, workflowId]);

  if (!open || !workflowId) return null;

  const copyText = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1500);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateWorkflowAutomation(workflowId, {
        scheduleEnabled: settings.scheduleEnabled,
        scheduleCron: settings.scheduleCron,
        webhookEnabled: settings.webhookEnabled,
        notifyWebhookUrl: settings.notifyWebhookUrl,
        notifyOn: settings.notifyOn,
      });
      setSettings(res.settings);
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRotateToken = async () => {
    setConfirmRotate(false);
    setRotating(true);
    setError(null);
    try {
      const res = await api.rotateWorkflowWebhookToken(workflowId);
      setSettings((prev) => ({ ...prev, webhookToken: res.webhookToken }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRotating(false);
    }
  };

  const curlSnippet = `curl -X POST "${webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Webhook-Token: ${settings.webhookToken ?? '<TOKEN>'}" \\\n  -d '{"source":"external-trigger"}'`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-slate-50">Triggers & Notifications</h2>
            <p className="text-[11px] text-slate-400">
              {workflowName} — Automate via Cron schedule, incoming Webhook, and Slack/Teams/LINE alerts.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-slate-500">Loading automation settings...</div>
          ) : (
            <>
              {/* 1. Cron Schedule */}
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-semibold text-amber-300">
                    <Clock className="h-4 w-4" />
                    Cron Schedule Trigger
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={isLocked}
                      checked={settings.scheduleEnabled}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, scheduleEnabled: e.target.checked }))
                      }
                      className="accent-amber-500"
                    />
                    <span className="text-slate-200">Enabled</span>
                  </label>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    5-Field Cron Expression (minute hour day month weekday)
                  </label>
                  <input
                    value={settings.scheduleCron}
                    disabled={isLocked}
                    onChange={(e) => setSettings((p) => ({ ...p, scheduleCron: e.target.value }))}
                    placeholder="0 8 * * *"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-amber-200 outline-none focus:border-amber-500"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {CRON_PRESETS.map((pr) => (
                      <button
                        key={pr.expr}
                        type="button"
                        disabled={isLocked}
                        onClick={() => setSettings((p) => ({ ...p, scheduleCron: pr.expr }))}
                        className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:border-amber-500/50 hover:text-amber-200"
                      >
                        {pr.label} ({pr.expr})
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 2. Incoming Webhook Trigger */}
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-semibold text-sky-300">
                    <Webhook className="h-4 w-4" />
                    Incoming Webhook Trigger
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={isLocked}
                      checked={settings.webhookEnabled}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, webhookEnabled: e.target.checked }))
                      }
                      className="accent-sky-500"
                    />
                    <span className="text-slate-200">Enabled</span>
                  </label>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Webhook Endpoint</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      readOnly
                      value={webhookUrl}
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-sky-200"
                    />
                    <button
                      type="button"
                      onClick={() => copyText('url', webhookUrl)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      {copiedKey === 'url' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Copy
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    Secret Token (AES-256-GCM encrypted at rest)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      readOnly
                      value={settings.webhookToken ?? ''}
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300"
                    />
                    <button
                      type="button"
                      onClick={() => copyText('token', settings.webhookToken ?? '')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      {copiedKey === 'token' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Copy
                    </button>
                    {!isLocked &&
                      (confirmRotate ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={rotating}
                            onClick={() => void handleRotateToken()}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-amber-500 disabled:opacity-50"
                          >
                            Confirm Rotate
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRotate(false)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={rotating}
                          onClick={() => setConfirmRotate(true)}
                          title="Rotate Webhook Token"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-200 hover:bg-amber-500/25"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${rotating ? 'animate-spin' : ''}`} />
                          Rotate
                        </button>
                      ))}
                  </div>
                </div>

                <div className="relative">
                  <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-[10px] text-slate-300">
                    {curlSnippet}
                  </pre>
                  <button
                    type="button"
                    onClick={() => copyText('curl', curlSnippet)}
                    className="absolute right-2 top-2 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                  >
                    {copiedKey === 'curl' ? 'Copied!' : 'Copy curl'}
                  </button>
                </div>
              </div>

              {/* 3. Completion Notifications */}
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div className="flex items-center gap-2 font-semibold text-emerald-300">
                  <Bell className="h-4 w-4" />
                  Completion Notification Webhook (Slack / MS Teams / LINE / Generic)
                </div>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">Notify On</label>
                    <select
                      value={settings.notifyOn}
                      disabled={isLocked}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, notifyOn: e.target.value as NotifyOn }))
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                    >
                      <option value="never">Never</option>
                      <option value="errors_only">Errors Only (Recommended)</option>
                      <option value="always">Always (Success & Error)</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Outgoing Webhook URL
                    </label>
                    <input
                      value={settings.notifyWebhookUrl}
                      disabled={isLocked}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, notifyWebhookUrl: e.target.value }))
                      }
                      placeholder="https://hooks.slack.com/services/..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-slate-800 bg-slate-950/80 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            Cancel
          </button>
          {!isLocked && (
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void handleSave()}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Automation Settings'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
