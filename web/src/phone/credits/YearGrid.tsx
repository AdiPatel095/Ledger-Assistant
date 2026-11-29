import { useEffect, useRef, useState, type CSSProperties } from '@ledger/view';
import { periodLabel, shortMonth, yearX, type Track } from '../../app/credits/model.ts';
import type { LocalDate } from '../../core/index.ts';
import { money } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useScrub, type ScrubPoint } from '../gestures.ts';
import { Deck, Readout } from '../kit.tsx';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/**
 * The year, a row per benefit, each cut into its own periods: twelve months, four quarters, two halves or
 * the year. A period fills from the bottom with how much of its allowance was used; one that ended with
 * room left stays part empty. The periods are too small to press and there is no pointer to rest on one,
 * so the thumb reads them: the readout above says what the period under it holds, and "Open" shows that
 * benefit's credits.
 */
export function YearGrid({ tracks, today, received, onOpen }: { tracks: Track[]; today: LocalDate; received: number; onOpen: (id: string) => void }) {
  const [at, setAt] = useState<{ id: string; key: string } | null>(null);
  const last = useRef('');
  const fade = useRef(0);
  useEffect(() => () => clearTimeout(fade.current), []);

  const where = (p: ScrubPoint) => {
    const el = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>('[data-cell]');
    return el ? { id: el.dataset.benefit!, key: el.dataset.cell! } : null;
  };
  const scrub = useScrub({
    onRead: (p) => {
      const now = where(p);
      if (!now || now.key === last.current) return;
      last.current = now.key;
      clearTimeout(fade.current);
      setAt(now);
    },
    // The reading stays a while after the thumb lifts, so "Open" can be reached.
    onEnd: () => {
      clearTimeout(fade.current);
      fade.current = window.setTimeout(() => { last.current = ''; setAt(null); }, 9000);
    },
  });
  const track = at ? tracks.find((t) => t.usage.id === at.id) : undefined;
  const cell = track?.cells.find((c) => c.key === at?.key);
  const tracked = track?.usage.benefit.automatic;
  const todayX = yearX(today, true);

  return (
    <Deck title="The year" detail={today.year} className="ph-cy">
      <Readout
        value={cell ? (tracked ? `${cell.estimated ? '~' : ''}${money(cell.used)}` : money(cell.period.limit)) : money(received)}
        tone={cell?.over && track?.usage.id !== 'walmart' ? 'warn' : undefined}
        caption={cell && track
          ? `${track.usage.benefit.title}, ${periodLabel(cell.period)}${tracked ? `, of ${money(cell.period.limit)}` : ', in the Uber app'}`
          : `credits posted in ${today.year}`}
        action={track && <button type="button" className="ph-btn ph-btn--primary" onClick={() => onOpen(track.usage.id)}>Open</button>}
      />
      <div className="ph-cyg" {...scrub}>
        <span />
        <span className="ph-cyg__months label" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <span key={m} className={cx(m === today.month && 'ph-cyg__month--now')}>{shortMonth(m).slice(0, 1)}</span>)}
        </span>
        {tracks.map((t, i) => (
          <div key={t.usage.id} className={cx('ph-cyg__row', at?.id === t.usage.id && 'ph-cyg__row--at')} style={{ '--c': t.color, '--i': i } as CSSProperties}>
            <span className="ph-cyg__name"><i style={{ background: t.color }} /><span className="truncate">{t.usage.benefit.title}</span></span>
            <span className="ph-cyg__track">
              {t.cells.map((c) => (
                <span key={c.key} data-benefit={t.usage.id} data-cell={c.key}
                  className={cx('ph-cyg__cell', `ph-cyg__cell--${c.state}`, !t.usage.benefit.automatic && 'ph-cyg__cell--outside', c.over && t.usage.id !== 'walmart' && 'ph-cyg__cell--over', at?.key === c.key && 'ph-cyg__cell--at')}
                  style={{ left: `calc(${pct(c.from)} + 1px)`, width: `calc(${pct(c.to - c.from)} - 2px)`, '--fill': c.level.toFixed(4), '--from': c.from.toFixed(3) } as CSSProperties}>
                  <span className="ph-cyg__fill" />
                </span>
              ))}
              <span className="ph-cyg__today" style={{ left: pct(todayX) }} />
            </span>
          </div>
        ))}
      </div>
      <div className="legend" aria-hidden="true">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--ink-2)' } as CSSProperties} />Used</span>
        <span className="legend__item"><span className="ph-cyg__key ph-cyg__key--lapsed" />Ended unused</span>
        <span className="legend__item"><span className="ph-cyg__key ph-cyg__key--ahead" />Still to come</span>
      </div>
    </Deck>
  );
}
