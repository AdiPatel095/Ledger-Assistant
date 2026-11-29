import { useMemo, useRef, useState, type CSSProperties, type PointerEvent, type SyntheticEvent } from '@ledger/view';
import { every, type ResetGroup, type Track } from '../../app/credits/model.ts';
import { shortDate } from '../../app/month.ts';
import type { LocalDate } from '../../core/index.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { Press } from '../kit.tsx';

/** A day the thumb has run time forward to: what's still open then, and what will have lapsed unused. */
export interface Ahead {
  date: LocalDate;
  open: number;
  lapsed: number;
}

const pct = (n: number): string => `${(Math.min(1, Math.max(0, n)) * 100).toFixed(2)}%`;

/**
 * The windows running now, one per benefit. A window is the allowance from left to right and the period
 * from top to bottom: what's been used is solid from the left, and over the rest a shutter has come down
 * as far as the period has run, so what's still open is what's unused, for as long as is left. When the
 * period ends the shutter is all the way down, and what was open is gone.
 *
 * The shutters come down as the area opens, soonest reset first, and give once as they land. Moving the
 * thumb sideways runs time forward to a day before the last of them resets: every shutter comes down as far
 * as it will have by then (`onAhead` reports it to the head). A press on a window opens its credits; a
 * press and hold, its rules.
 */
export function Windows({ tracks, groups, today, onAhead, onOpen, onRules }: {
  tracks: Track[];
  groups: ResetGroup[];
  today: LocalDate;
  onAhead: (ahead: Ahead | null) => void;
  onOpen: (id: string) => void;
  onRules: (id: string) => void;
}) {
  // How many days ahead the thumb has run time, and where it is across the screen.
  const [days, setDays] = useState<number | null>(null);
  const from = useRef<number | null>(null);
  const last = useRef<number | null>(null);
  const moved = useRef(false);
  // The last day any of the periods running now is still open.
  const horizon = Math.max(1, ...tracks.map((t) => t.daysLeft - 1));
  const resets = useMemo(() => [...new Map(tracks.map((t) => [t.daysLeft, t.usage.period!.resetsOn])).entries()].sort((a, b) => a[0] - b[0]), [tracks]);

  const at = (ahead: number) => tracks.map((t) => {
    const period = t.usage.period!;
    const length = period.start.days(period.resetsOn);
    return { gone: ahead >= t.daysLeft ? 1 : length > 0 ? Math.min(1, (period.start.days(today) + ahead) / length) : 0, left: Math.max(0, t.daysLeft - ahead) };
  });
  const scrub = useScrub({
    onRead: ({ x, fx }) => {
      // A touch that hasn't moved yet is a press on a window, not a reading.
      from.current ??= x;
      if (!moved.current && Math.abs(x - from.current) < 10) return;
      moved.current = true;
      const next = Math.round(fx * horizon);
      if (next === last.current) return;
      last.current = next;
      let open = 0, lapsed = 0;
      for (const t of tracks) {
        if (t.left === undefined) continue;
        if (next >= t.daysLeft) lapsed += t.left;
        else open += t.left;
      }
      setDays(next);
      onAhead({ date: today.adding({ days: next }), open, lapsed });
    },
    onEnd: () => {
      from.current = null;
      last.current = null;
      setDays(null);
      onAhead(null);
    },
  });
  // The press that ends a reading isn't a press on the window under it.
  const swallow = (e: SyntheticEvent) => {
    if (!moved.current) return;
    moved.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const now = at(days ?? 0);
  let group = '';
  return (
    <div className={cx('ph-win', days !== null && 'ph-win--ahead')} {...scrub}
      onPointerDown={(e: PointerEvent<HTMLElement>) => { moved.current = false; scrub.onPointerDown(e); }} onClickCapture={swallow}>
      <div className="ph-win__time" aria-hidden="true">
        <span className="ph-win__track" />
        {resets.filter(([n]) => n <= horizon + 1).map(([n, date]) => (
          <span key={n} className={cx('ph-win__reset label', n / horizon > 0.8 && 'ph-win__reset--end')} style={{ left: pct(n / horizon) }}>{shortDate(date)}</span>
        ))}
        <span className="ph-win__knob" style={{ left: pct((days ?? 0) / horizon) }}>
          <span className={cx('ph-win__flag label', (days ?? 0) / horizon > 0.6 && 'ph-win__flag--left')}>{days ? shortDate(today.adding({ days })) : 'Today'}</span>
        </span>
      </div>
      {tracks.map((t, i) => {
        const { benefit } = t.usage, period = t.usage.period!;
        const tracked = t.left !== undefined;
        const done = tracked && t.left! < 0.005;
        const level = t.now?.level ?? 0;
        const { gone, left } = now[i];
        const shut = tracked && !done && gone >= 1;
        // A line where the day of reset changes, with what's unused until then.
        const key = tracked ? period.resetsOn.toString() : 'outside';
        const head = tracked && key !== group ? groups.find((g) => g.resetsOn.equals(period.resetsOn)) : undefined;
        const first = key !== group;
        group = key;
        return (
          <div key={t.usage.id} className="ph-win__slot">
            {first && (
              <div className="ph-win__group label">
                {tracked ? <span>Resets {shortDate(period.resetsOn)}</span> : <span>Not on the card's statement</span>}
                {head && <span className="num">{money(head.total)} unused</span>}
              </div>
            )}
            <Press className={cx('ph-win__row', done && 'ph-win__row--done', shut && 'ph-win__row--shut', !tracked && 'ph-win__row--outside')}
              style={{ '--c': t.color, '--i': i } as CSSProperties} onTap={() => onOpen(t.usage.id)} onHold={() => onRules(t.usage.id)}
              label={`${benefit.title}: ${tracked ? `${money(t.left!)} unused of ${money(period.limit)}, ${plural(t.daysLeft, 'day')} left` : benefit.detail}`}>
              <span className="ph-win__text">
                <span className="ph-win__name truncate">{benefit.title}</span>
                {!tracked ? <span className="ph-win__figure ph-win__figure--quiet">{money(period.limit).replace(/\.00$/, '')} {every(benefit.reset!)}</span>
                  : done ? <span className="ph-win__figure pos"><Icon name="check_circle" fill />All used</span>
                  : <span className={cx('ph-win__figure figure num', shut && 'ph-win__figure--gone')}>{money(t.left!)}</span>}
                <span className={cx('ph-win__days num', tracked && !done && left <= 31 && 'warn')}>
                  {!tracked ? 'in the Uber app' : done ? `resets ${shortDate(period.resetsOn)}` : shut ? 'lapsed' : `${plural(left, 'day')} left`}
                </span>
              </span>
              <span className="ph-win__pane">
                <span className="ph-win__used" style={{ width: pct(level) }} />
                {!done && <span className="ph-win__open" style={{ left: pct(level) }}><span className="ph-win__shutter" style={{ height: pct(tracked ? gone : 0) }} /></span>}
              </span>
            </Press>
          </div>
        );
      })}
    </div>
  );
}
