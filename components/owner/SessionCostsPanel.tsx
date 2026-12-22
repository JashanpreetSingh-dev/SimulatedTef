import type { SessionAverage, SessionCost, SessionCosts } from '../../services/ownerApi';

const MODE_LABEL = { partA: 'Section A', partB: 'Section B', full: 'Full exam' } as const;

function sessionType(s: Pick<SessionCost, 'module' | 'mode'> & { hasLive?: boolean }): string {
  const mode = MODE_LABEL[s.mode];
  if (s.module === 'writtenExpression') return `Writing · ${mode}`;
  return s.hasLive === false ? `Speaking · ${mode} (regrade)` : `Speaking · ${mode}`;
}

const usd = (n: number) => `$${n.toFixed(3)}`;

function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

const STATUS_STYLE: Record<string, string> = {
  completed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  abandoned: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400',
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${STATUS_STYLE[status] || 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
      {status}
    </span>
  );
}

/** A cost, or a dash when that step wasn't tracked or didn't happen. */
function Cost({ value, known = true }: { value: number; known?: boolean }) {
  return known && value > 0 ? <>{usd(value)}</> : <span className="text-slate-400 dark:text-slate-500">—</span>;
}

function LiveCost({ s }: { s: SessionCost }) {
  const both = s.mode === 'full' && s.liveCostA > 0 && s.liveCostB > 0;
  return (
    <>
      <Cost value={s.liveCostA + s.liveCostB} />
      {both && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
          A {usd(s.liveCostA)} · B {usd(s.liveCostB)}
        </div>
      )}
    </>
  );
}

/** One-line cost split for the compact list. */
function costSplit(s: SessionCost): string {
  if (!s.fullyTracked) return 'live only';
  const after = s.transcriptionCost + s.gradingCost;
  if (!s.hasLive) return s.transcriptionCost > 0 ? 'transcription + grading' : 'grading';
  return after > 0 ? `${usd(s.liveCostA + s.liveCostB)} live + ${usd(after)} after` : 'live, not graded';
}

function AverageCard({ a }: { a: SessionAverage }) {
  const parts = a.module === 'writtenExpression'
    ? [['Grading', a.grading]] as const
    : [['Live', a.live], ['Transcription', a.transcription], ['Grading', a.grading]] as const;
  return (
    <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-200 dark:border-slate-700">
      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{sessionType(a)}</p>
      <p className="text-2xl font-bold text-slate-800 dark:text-slate-100 mt-1">{usd(a.total)}</p>
      <p className="text-xs text-slate-500 dark:text-slate-400">average of {a.sessions.toLocaleString()} graded</p>
      <dl className="mt-3 space-y-1 text-xs">
        {parts.map(([label, value]) => (
          <div key={label} className="flex justify-between">
            <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
            <dd className="text-slate-700 dark:text-slate-200 tabular-nums">{usd(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ShownCount({ shown, total }: { shown: number; total: number }) {
  if (shown >= total) return null;
  return (
    <p className="px-4 sm:px-6 py-3 text-xs text-slate-500 dark:text-slate-400">
      Showing the latest {shown} of {total.toLocaleString()} sessions.
    </p>
  );
}

/** Sessions tab: averages by exam type, then every session's full cost. */
export function SessionCostsPanel({ data, rangeLabel }: { data: SessionCosts; rangeLabel: string }) {
  const { sessions, averages, total } = data;
  const hasPartial = sessions.some((s) => !s.fullyTracked);
  return (
    <>
      {averages.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {averages.map((a) => <AverageCard key={`${a.module}-${a.mode}`} a={a} />)}
        </div>
      )}

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden">
        <div className="p-4 md:px-6 md:py-4 border-b border-slate-200 dark:border-slate-700">
          <h2 className="text-sm font-bold text-slate-700 dark:text-slate-200">Cost per session</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {rangeLabel} · includes reconnects and retries
            {hasPartial && ' · * older session, only the live conversation was tracked'}
          </p>
        </div>
        {sessions.length === 0 ? (
          <p className="px-6 py-8 text-sm text-slate-500 dark:text-slate-400">No sessions in this date range.</p>
        ) : (
          <>
          <div className="sm:hidden">
            <SessionCostList sessions={sessions} showUser />
          </div>
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="text-left font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Session</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Live</th>
                  <th className="px-4 py-3 text-right">Transcription</th>
                  <th className="px-4 py-3 text-right">Grading</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Live tokens in / out</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50 text-slate-600 dark:text-slate-300">
                {sessions.map((s) => (
                  <tr key={s.sessionId} className="hover:bg-slate-50 dark:hover:bg-slate-700/30 align-top">
                    <td className="px-4 py-3 max-w-[200px] truncate" title={s.userEmail}>{s.userEmail}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {sessionType(s)}
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {new Date(s.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                        {s.duration > 0 && ` · ${minutes(s.duration)}`}
                      </div>
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={s.status} /></td>
                    <td className="px-4 py-3 text-right"><LiveCost s={s} /></td>
                    <td className="px-4 py-3 text-right"><Cost value={s.transcriptionCost} known={s.fullyTracked} /></td>
                    <td className="px-4 py-3 text-right"><Cost value={s.gradingCost} known={s.fullyTracked} /></td>
                    <td className="px-4 py-3 text-right font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                      {usd(s.totalCost)}{!s.fullyTracked && '*'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {s.hasLive ? `${s.liveInputTokens.toLocaleString()} / ${s.liveOutputTokens.toLocaleString()}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
        <ShownCount shown={sessions.length} total={total} />
      </div>
    </>
  );
}

/** Compact list, for the user detail modal and small screens. */
export function SessionCostList({ sessions, showUser = false }: { sessions: SessionCost[]; showUser?: boolean }) {
  if (sessions.length === 0) {
    return <p className="p-4 text-xs text-slate-500 dark:text-slate-400">No sessions in this date range.</p>;
  }
  return (
      <ul className="divide-y divide-slate-100 dark:divide-slate-700/50 text-xs">
        {sessions.map((s) => (
          <li key={s.sessionId} className="px-4 py-2 flex items-start justify-between gap-3">
            <div className="min-w-0">
              {showUser && <p className="truncate text-slate-500 dark:text-slate-400">{s.userEmail}</p>}
              <p className="text-slate-700 dark:text-slate-200">{sessionType(s)}</p>
              <p className="text-slate-500 dark:text-slate-400">
                {new Date(s.startedAt).toLocaleDateString([], { dateStyle: 'medium' })}
                {s.duration > 0 && ` · ${minutes(s.duration)}`} · {s.status}
              </p>
            </div>
            <div className="text-right tabular-nums shrink-0">
              <p className="font-semibold text-slate-800 dark:text-slate-100">{usd(s.totalCost)}</p>
              <p className="text-slate-500 dark:text-slate-400">{costSplit(s)}</p>
            </div>
          </li>
        ))}
      </ul>
  );
}
