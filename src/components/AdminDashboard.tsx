import { Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { authFetch } from '../lib/firebase.ts';
import { formatBytes, formatDate } from '../lib/utils.ts';

interface AdminOverviewData {
  totals: {
    users: number;
    projects: number;
    clips: number;
    storageBytes: number;
    creditsConsumed: number;
  };
  jobStats: Array<{ status: string; total: number }>;
  planStats: Array<{ plan: string; total: number }>;
  failedJobs: Array<{
    id: string;
    projectId: string;
    currentStep: string;
    errorMessage: string | null;
    createdAt: string;
    ownerEmail: string;
  }>;
  users: Array<{
    id: string;
    email: string;
    fullName: string | null;
    role: 'user' | 'admin';
    createdAt: string;
    plan: string | null;
    creditBalance: number | null;
    creditsUsed: number | null;
  }>;
}

export function AdminDashboard() {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/overview');
      const json = (await res.json().catch(() => ({}))) as AdminOverviewData & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Could not load admin console.');
      setData(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin access denied.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const grantCredits = async (userId: string, delta: number) => {
    setBusyUserId(userId);
    try {
      const res = await authFetch(`/api/admin/users/${userId}/credits`, {
        method: 'PATCH',
        body: JSON.stringify({
          delta,
          reason: delta > 0 ? 'Admin credit grant' : 'Admin credit adjustment',
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || 'Credit update failed.');
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Credit update failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  const toggleRole = async (userId: string, nextRole: 'user' | 'admin') => {
    setBusyUserId(userId);
    try {
      const res = await authFetch(`/api/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || 'Role update failed.');
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-zinc-500 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading platform overview...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-6 text-sm text-rose-700 dark:text-rose-300">
        {error || 'Administrator privileges are required to view this console.'}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Admin Console
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Platform usage, processing health, storage footprint, and account management.
          </p>
        </div>
        <button
          type="button"
          onClick={loadOverview}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total users', value: String(data.totals.users) },
          { label: 'Projects', value: String(data.totals.projects) },
          { label: 'Clips generated', value: String(data.totals.clips) },
          { label: 'Storage used', value: formatBytes(data.totals.storageBytes) },
          { label: 'Credits consumed', value: String(data.totals.creditsConsumed) },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-4"
          >
            <p className="text-xs text-zinc-500">{kpi.label}</p>
            <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Processing jobs by status
          </h2>
          {data.jobStats.length === 0 ? (
            <p className="text-xs text-zinc-500 py-10 text-center">No jobs recorded yet.</p>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.jobStats}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.2)" />
                  <XAxis dataKey="status" tick={{ fontSize: 11, fill: '#71717a' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#71717a' }} />
                  <Tooltip />
                  <Bar dataKey="total" fill="#D9480F" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Subscriptions by plan
          </h2>
          {data.planStats.length === 0 ? (
            <p className="text-xs text-zinc-500 py-10 text-center">No subscriptions yet.</p>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.planStats}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.2)" />
                  <XAxis dataKey="plan" tick={{ fontSize: 11, fill: '#71717a' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#71717a' }} />
                  <Tooltip />
                  <Bar dataKey="total" fill="#52525B" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Failed Jobs */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Recent failed jobs ({data.failedJobs.length})
          </h2>
        </div>
        {data.failedJobs.length === 0 ? (
          <p className="p-5 text-xs text-zinc-500">No failed processing jobs.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <tr>
                  <th className="px-5 py-3 font-medium">User</th>
                  <th className="px-5 py-3 font-medium">Step</th>
                  <th className="px-5 py-3 font-medium">Error</th>
                  <th className="px-5 py-3 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {data.failedJobs.map((j) => (
                  <tr key={j.id}>
                    <td className="px-5 py-3 text-zinc-800 dark:text-zinc-200">{j.ownerEmail}</td>
                    <td className="px-5 py-3 text-zinc-600 dark:text-zinc-400">{j.currentStep}</td>
                    <td className="px-5 py-3 text-rose-600 dark:text-rose-400 max-w-md truncate">
                      {j.errorMessage || 'Unknown failure'}
                    </td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-zinc-500">
                      {formatDate(j.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* User Management */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Users ({data.users.length})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-5 py-3 font-medium">Email</th>
                <th className="px-5 py-3 font-medium">Plan</th>
                <th className="px-5 py-3 font-medium">Role</th>
                <th className="px-5 py-3 font-medium text-right">Credits</th>
                <th className="px-5 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td className="px-5 py-3">
                    <div className="font-medium text-zinc-900 dark:text-zinc-100">{u.email}</div>
                    {u.fullName && <div className="text-zinc-500">{u.fullName}</div>}
                  </td>
                  <td className="px-5 py-3 capitalize text-zinc-700 dark:text-zinc-300">
                    {u.plan ?? 'free'}
                  </td>
                  <td className="px-5 py-3 capitalize text-zinc-700 dark:text-zinc-300">
                    {u.role}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                    {u.creditBalance ?? 0}
                  </td>
                  <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      disabled={busyUserId === u.id}
                      onClick={() => grantCredits(u.id, 30)}
                      className="rounded border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    >
                      +30 cr
                    </button>
                    <button
                      type="button"
                      disabled={busyUserId === u.id}
                      onClick={() => toggleRole(u.id, u.role === 'admin' ? 'user' : 'admin')}
                      className="rounded border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {u.role === 'admin' ? 'Set user' : 'Set admin'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
