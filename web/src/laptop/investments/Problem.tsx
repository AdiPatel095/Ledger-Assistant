import { useInvestments } from '../../app/investments/workspace.ts';
import { Icon } from '../../ui/kit.tsx';

/** What went wrong last, where it can't be missed, with a way to read the state again. Nothing when all is well. */
export function ProblemLine({ onRetry }: { onRetry: () => void }) {
  const error = useInvestments((s) => s.error);
  const working = useInvestments((s) => s.working);
  const dismiss = useInvestments((s) => s.dismiss);
  if (!error) return null;
  return (
    <div className="lt-inv-problem" role="alert">
      <Icon name="error" fill className="warn" />
      <span className="lt-inv-problem__text">{error}</span>
      <button type="button" className="btn btn--small" disabled={working} onClick={onRetry}>Try again</button>
      <button type="button" className="iconbtn" onClick={dismiss} aria-label="Dismiss"><Icon name="close" /></button>
    </div>
  );
}
