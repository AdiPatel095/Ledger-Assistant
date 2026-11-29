import { useEffect, useState } from '@ledger/view';
import type { InvestmentPosition } from '../../core/index.ts';
import { Dialog, Field, TextInput } from '../../ui/forms.tsx';
import { Icon } from '../../ui/kit.tsx';
import { day } from './model.ts';
import { useInvestments } from './workspace.ts';

/**
 * The bet a holding counts under: the one thesis it is a wager on. Setting it changes how the portfolio is
 * grouped (here and for the same ticker inside SPYG), nothing else. Saving an empty bet goes back to the
 * grouping Ledger suggests from the company's profile.
 */
export function BetEditor({ position, suggestions, onClose }: {
  position: InvestmentPosition | null;
  /** Bets already in use, to pick from. */
  suggestions: string[];
  onClose: () => void;
}) {
  const action = useInvestments((s) => s.action);
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setLabel(position?.bet?.label ?? '');
    setError(undefined);
  }, [position]);

  async function submit(value: string) {
    if (!position) return;
    setSaving(true);
    setError(undefined);
    const problem = await action('positions/bet', { symbol: position.symbol, label: value });
    setSaving(false);
    if (problem) setError(problem);
    else onClose();
  }

  const typed = label.trim();
  const bet = position?.bet;
  return (
    <Dialog open={!!position} onClose={() => { if (!saving) onClose(); }} title={`${position?.symbol ?? ''} investment bet`}
      detail={bet ? `Now: ${bet.label}, ${bet.source === 'custom' ? 'your assignment' : 'suggested'}${bet.asOf ? ` as of ${day(bet.asOf)}` : ''}` : 'No bet assigned yet'}
      footer={(
        <>
          <button type="button" className="btn btn--quiet" onClick={() => void submit('')} disabled={saving}>Use suggested grouping</button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => void submit(typed)} disabled={saving || !typed || typed.length > 60}>{saving ? 'Saving…' : 'Save bet'}</button>
        </>
      )}>
      <Field label="Primary investment bet">
        <TextInput value={label} onChange={setLabel} placeholder="For example, AI infrastructure" autoFocus />
      </Field>
      {typed.length > 60 && <p className="small warn">A bet's name can be up to 60 characters; this one has {typed.length}.</p>}
      {suggestions.length > 0 && (
        <div className="betpick" role="group" aria-label="Use an existing bet">
          <span className="label">Use an existing bet</span>
          <div className="betpick__list">
            {suggestions.map((s) => (
              <button key={s} type="button" className="btn btn--small" aria-pressed={s === typed} onClick={() => setLabel(s)}>{s}</button>
            ))}
          </div>
        </div>
      )}
      {bet?.rationale && <p className="small muted">{bet.rationale}</p>}
      {error && <p className="warn" role="alert"><Icon name="error" fill /> {error}</p>}
    </Dialog>
  );
}
