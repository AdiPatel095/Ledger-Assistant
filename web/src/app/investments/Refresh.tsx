import type { ReactNode } from '@ledger/view';
import { Icon } from '../../ui/kit.tsx';
import { useBusy, useInvestments } from './workspace.ts';

/**
 * Reads the account from Robinhood again: positions, cash, values and allocation. It never starts research,
 * which is its own button and its own daily run. Shown by every design beside what it refreshes; `end` is a
 * design's own addition inside the button (a key hint).
 */
export function RefreshAccount({ className = 'btn btn--small', end }: { className?: string; end?: ReactNode }) {
  const connected = useInvestments((s) => s.state?.connected ?? false);
  const job = useInvestments((s) => s.state?.job);
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  if (!connected) return null;
  const reading = !!job?.isRunning && job.kind === 'positions';
  return (
    <button type="button" className={className} disabled={busy} aria-busy={reading} onClick={() => void action('positions/refresh')}>
      {reading ? <span className="spinner" style={{ width: '1em', height: '1em' }} /> : <Icon name="refresh" />}
      <span className="truncate">{reading ? job.progress || 'Reading Robinhood' : 'Refresh from Robinhood'}</span>
      {end}
    </button>
  );
}
