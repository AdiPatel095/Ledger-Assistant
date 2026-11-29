import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { every, fullDate, periodLabel, resetGroups, type Track } from '../../app/credits/model.ts';
import { shortDate } from '../../app/month.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Gutter, Ledger, Line, Readout, Row, Scene, Spans, Tape, useReel, useScene, Values, type Piece, type Span } from '../kit.tsx';
import type { CreditsView } from './Credits.tsx';
import { measured, split } from './model.ts';

const flat = (n: number): string => money(n).replace(/\.00$/, '');

/**
 * What's unused, by the day it resets. The channel lays every unused allowance end to end, soonest reset
 * first, with the reset days named along the money they take with them. Under it, each period running now:
 * what's used of it, what's still open, and a notch for how much of the period has gone by.
 */
export function ResetsScene({ v }: { v: CreditsView }) {
  const { on } = useScene();
  const reel = useReel();
  const [hot, setHot] = useState<string | null>(null);
  const { tracks } = v;
  const groups = useMemo(() => resetGroups(tracks), [tracks]);
  const unused = groups.reduce((n, g) => n + g.total, 0);
  const soonest = groups[0];
  const used = tracks.filter((t) => measured(t) && !(t.left !== undefined && t.left > 0.005));
  const most = Math.max(1, ...tracks.filter(measured).map((t) => t.usage.period!.limit)) * 1.04;
  const scale = Math.max(1, unused) * 1.04;

  const c = useMemo(() => {
    const pieces: Piece[] = [], spans: Span[] = [];
    let from = 0;
    for (const g of groups) {
      g.tracks.forEach((t, i) => pieces.push({ id: t.usage.id, amount: t.left ?? 0, color: t.color, kind: 'line', label: t.usage.benefit.title, first: i === 0 }));
      spans.push({ id: g.resetsOn.toString(), from, to: from + g.total, label: `${shortDate(g.resetsOn)}, in ${plural(g.daysLeft, 'day')}`, on: g === groups[0] });
      from += g.total;
    }
    return { pieces, spans };
  }, [groups]);
  const open = (id: string) => {
    v.setBenefit(id);
    reel.go('benefit');
  };
  const at = tracks.find((t) => t.usage.id === hot);

  return (
    <Scene id="resets" name="Resets" className="lt-cc" tone={soonest && soonest.daysLeft <= 31 ? 'warn' : undefined}
      figure={soonest ? <Rolling value={soonest.daysLeft} format={(n) => plural(Math.round(n), 'day')} /> : '–'}
      caption={soonest ? `until ${flat(soonest.total)} resets, ${fullDate(soonest.resetsOn)}` : 'Nothing unused is waiting on a reset.'}>
      <Channel>
        <Gutter title="Unused" label="by the day it resets" />
        <Line>
          <Spans scale={scale} spans={c.spans} />
          <Tape className="lt-cc-tape" scale={scale} pieces={c.pieces} labels hot={hot} dim onHot={setHot} onPick={open} style={{ '--tape-h': '5.5rem' } as CSSProperties} />
          <Axis scale={scale} />
        </Line>
        <Values figure={flat(unused)} note={plural(groups.reduce((n, g) => n + g.tracks.length, 0), 'benefit')} />
      </Channel>

      <Ledger>
        <Row head name="Period running now" values={<span>Left</span>}><Axis scale={most} /></Row>
        {groups.map((g) => (
          <div key={g.resetsOn.toString()} className="lt-cc-group">
            <div className={cx('lt-cc-group__head', g.daysLeft <= 31 && 'warn')}>
              <span className="title">Resets {fullDate(g.resetsOn)}</span>
              <span className="label">in {plural(g.daysLeft, 'day')}</span>
              <span className="spacer" />
              <strong className="num">{money(g.total)}</strong>
            </div>
            {g.tracks.map((t) => <NowRow key={t.usage.id} t={t} most={most} hot={hot === t.usage.id} onHot={(is) => setHot(is ? t.usage.id : null)} onOpen={() => open(t.usage.id)} />)}
          </div>
        ))}
        {used.length > 0 && (
          <div className="lt-cc-group">
            <div className="lt-cc-group__head"><span className="title">All used for now</span></div>
            {used.map((t) => <NowRow key={t.usage.id} t={t} most={most} hot={hot === t.usage.id} onHot={(is) => setHot(is ? t.usage.id : null)} onOpen={() => open(t.usage.id)} />)}
          </div>
        )}
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': at.color } as CSSProperties} /><strong>{at.usage.benefit.title}</strong><span className="num">{money(at.left ?? 0)}</span></span>
            <span className="tiny num">unused of {flat(at.usage.period!.limit)}, {periodLabel(at.usage.period!)}</span>
            <span className="tiny num">resets {fullDate(at.usage.period!.resetsOn)}, in {plural(at.daysLeft, 'day')}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** A benefit's period running now: what's used, what's open, and how far through the period today is. */
function NowRow({ t, most, hot, onHot, onOpen }: { t: Track; most: number; hot: boolean; onHot: (on: boolean) => void; onOpen: () => void }) {
  const period = t.usage.period!;
  const { used, rest } = t.now ? split(t.now) : { used: 0, rest: 0 };
  const done = rest < 0.005;
  return (
    <Row name={t.usage.benefit.title} sub={`${flat(period.limit)} ${every(t.usage.benefit.reset!)}, ${periodLabel(period)}`} dot={t.color} onClick={onOpen} hot={hot} onHot={onHot} className="lt-cc-row"
      values={done ? (
        <>
          <strong className="pos"><Icon name="check_circle" fill /> All used</strong>
          <span className="tiny muted num">resets {shortDate(period.resetsOn)}</span>
        </>
      ) : (
        <>
          <span className="num"><strong>{money(rest)}</strong> <span className="muted">of {flat(period.limit)}</span></span>
          <span className={cx('tiny num', t.daysLeft <= 31 ? 'warn' : 'muted')}>{plural(t.daysLeft, 'day')} left</span>
        </>
      )}>
      <Tape className="lt-cc-tape" scale={most} due={t.gone * period.limit} style={{ '--tape-h': '1.75rem' } as CSSProperties}
        pieces={[{ id: 'used', amount: used, color: t.color }, { id: 'rest', amount: rest, color: t.color, kind: 'line' }]} />
    </Row>
  );
}
