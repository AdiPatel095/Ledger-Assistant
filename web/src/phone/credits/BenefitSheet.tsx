import { useState, type CSSProperties } from '@ledger/view';
import { every, fullDate, periodLabel, when, type Track } from '../../app/credits/model.ts';
import { CardCreditMath, CreditReset, LocalDate, type CardCreditDashboard, type CardCreditEntry, type Transaction } from '../../core/index.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Line, Readout, Sheet, SheetBody } from '../kit.tsx';

/** A benefit in a sheet: its credits (a press on its window), or its rules (a press and hold). */
export interface Showing {
  id: string;
  mode: 'credits' | 'rules';
}

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/**
 * One benefit in full. Its credits: where the period running now stands, the year's periods as a strip,
 * and every credit recorded toward it (the ones of this period first); pressing a credit opens the shared
 * editor. Its rules: the allowance, when it resets, what the provider says about it, and the terms.
 */
export function BenefitSheet({ dashboard, tracks, today, showing, onClose, onEdit }: {
  dashboard: CardCreditDashboard;
  tracks: Track[];
  today: LocalDate;
  /** What to show; null closes the sheet. */
  showing: Showing | null;
  onClose: () => void;
  onEdit: (t: Transaction) => void;
}) {
  // Keeps showing the last benefit while the sheet leaves.
  const [shown, setShown] = useState(showing);
  if (showing && showing !== shown) setShown(showing);
  const usage = dashboard.usages.find((u) => u.id === shown?.id);
  if (!shown || !usage) return null;
  const track = tracks.find((t) => t.usage.id === usage.id);
  const { benefit, period } = usage;
  const measured = benefit.automatic && !!period;
  const left = usage.remaining;
  const checked = LocalDate.parse(CardCreditMath.termsChecked);

  if (shown.mode === 'rules') {
    return (
      <Sheet open={showing !== null} onClose={onClose} title={benefit.title} detail="its rules">
        <SheetBody>
          <p>{benefit.detail}</p>
          <div>
            {period && <Line label="Allowance" value={`${money(period.limit).replace(/\.00$/, '')} ${every(benefit.reset!)}`} />}
            {benefit.reset && <Line label="Resets" value={CreditReset.label(benefit.reset).toLowerCase()} sub={period ? `next on ${fullDate(period.resetsOn)}` : undefined} />}
            <Line label="Counted" value={benefit.automatic ? "from the card's statement" : 'by the provider'} />
          </div>
          <p className="ph-cr__terms small muted">
            <a href={CardCreditMath.termsURL} target="_blank" rel="noreferrer">Amex benefit terms</a>
            <span>checked {checked ? fullDate(checked) : CardCreditMath.termsChecked}</span>
          </p>
        </SheetBody>
      </Sheet>
    );
  }

  const current = measured ? usage.currentEntries : [];
  const others = usage.entries.filter((e) => !measured || !period!.contains(e.benefitDate));
  const row = (e: CardCreditEntry) => {
    const back = e.amount < 0;
    return (
      <button key={e.id} type="button" className="ph-line" onClick={() => onEdit(e.transaction)}>
        <span className="ph-line__label">
          <span className="truncate">{e.transaction.payee}</span>
          <span className="ph-line__sub tiny muted truncate">
            counted {when(e.benefitDate, today)}, posted {when(e.transaction.date, today)}{back ? ', a reversal' : e.usesPostingDate ? ', no purchase linked' : ''}
          </span>
        </span>
        <span className={cx('ph-line__value num', back ? 'warn' : 'pos')}>{back ? '−' : '+'}{money(Math.abs(e.amount))}</span>
      </button>
    );
  };

  return (
    <Sheet open={showing !== null} onClose={onClose} title={benefit.title}
      detail={measured ? `${money(period!.limit).replace(/\.00$/, '')} ${every(benefit.reset!)}` : 'not measured here'}>
      <SheetBody>
        {measured && left !== undefined ? (
          <Readout value={left < 0.005 ? 'All used' : `${money(left)} left`} tone={left < 0.005 ? 'pos' : undefined}
            caption={`${money(usage.used)} of ${money(period!.limit)}; resets ${fullDate(period!.resetsOn)}${track && left >= 0.005 ? `, in ${plural(track.daysLeft, 'day')}` : ''}`} />
        ) : <p className="warn small"><Icon name="help" /> Usage and eligibility unverified</p>}
        {track && track.cells.length > 0 && (
          <div className="ph-cstrip" style={{ '--c': track.color } as CSSProperties} aria-hidden="true">
            {track.cells.map((c) => (
              <span key={c.key} className={cx('ph-cyg__cell', `ph-cyg__cell--${c.state}`, !benefit.automatic && 'ph-cyg__cell--outside')}
                style={{ left: `calc(${pct(c.from)} + 1px)`, width: `calc(${pct(c.to - c.from)} - 2px)`, '--fill': c.level.toFixed(4) } as CSSProperties}>
                <span className="ph-cyg__fill" />
              </span>
            ))}
          </div>
        )}
        <p>{benefit.detail}</p>
        {usage.estimatedDates && <p className="small muted"><Icon name="event" /> Some dates in this period are the days the credits posted.</p>}
        {measured && usage.used > period!.limit + 0.005 && (
          <p className="small warn"><Icon name="warning" fill /> {usage.id === 'walmart' ? 'The recorded amount includes tax or exceeds the base allowance.' : 'The recorded amount exceeds the preset; check the dates and eligibility.'}</p>
        )}
        {measured && (
          <div className="ph-cr__list">
            <span className="label ph-cr__label">This period, {periodLabel(period!)}</span>
            {current.length === 0 && <p className="ph-empty ph-cr__none">No confirmed credits recorded for this period.</p>}
            {current.map(row)}
          </div>
        )}
        {others.length > 0 && (
          <div className="ph-cr__list">
            <span className="label ph-cr__label">{measured ? 'Other recorded credits' : 'Recorded credits'}</span>
            {others.map(row)}
          </div>
        )}
      </SheetBody>
    </Sheet>
  );
}
