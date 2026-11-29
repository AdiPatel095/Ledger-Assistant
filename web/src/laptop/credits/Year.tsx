import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { every, periodLabel, type Track } from '../../app/credits/model.ts';
import { shortDate } from '../../app/month.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling, Select, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Ledger, Line, Readout, Row, Scene, Spans, Tape, useReel, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { Terms, type CreditsView } from './Credits.tsx';
import { cellOf, fateOf, findCell, measured, periodPieces, split, windowOf, windowSums, type Fate } from './model.ts';

const flat = (n: number): string => money(n).replace(/\.00$/, '');

/** The four things that become of an allowance, in the order they're laid along the year's tape. */
const STRETCHES: { key: keyof Omit<Fate, 'year'>; name: string; kind: Piece['kind'] }[] = [
  { key: 'used', name: 'Used', kind: 'solid' },
  { key: 'open', name: 'Open now', kind: 'line' },
  { key: 'later', name: 'Still to come', kind: 'hatch' },
  { key: 'lapsed', name: 'Lapsed', kind: 'line' },
];

/**
 * The year of Platinum credits as one length of money: every allowance the card gives in a year, sorted by
 * what became of it (used, open now, still to come, lapsed), each benefit a piece in its color. Under it, a
 * row per benefit: its year period after period on one dollar scale, so a row is as long as the benefit is
 * worth, with the period running now framed.
 *
 * Windows: resting on a period lights the periods that share its dates on every benefit, and the figure
 * says what that window of the year holds.
 */
export function YearScene({ v }: { v: CreditsView }) {
  const { on } = useScene();
  const reel = useReel();
  const [at, setAt] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [piece, setPiece] = useState<string | null>(null);
  const { tracks, today } = v;

  const fates = useMemo(() => new Map(tracks.map((t) => [t.usage.id, fateOf(t)])), [tracks]);
  const tracked = useMemo(() => tracks.filter(measured), [tracks]);
  const total = useMemo(() => {
    const sum: Fate = { year: 0, used: 0, lapsed: 0, open: 0, later: 0 };
    for (const t of tracked) {
      const f = fates.get(t.usage.id)!;
      (Object.keys(sum) as (keyof Fate)[]).forEach((k) => { sum[k] += f[k]; });
    }
    return sum;
  }, [tracked, fates]);

  // The window of the year under the pointer: every period that shares its dates.
  const found = findCell(tracks, at);
  const lit = useMemo(() => (found ? windowOf(tracks, found.cell) : undefined), [tracks, found?.cell]); // eslint-disable-line react-hooks/exhaustive-deps
  const win = lit && found ? windowSums(tracks, lit, found.cell.period) : undefined;

  // The year's tape.
  const c = useMemo(() => {
    const pieces: Piece[] = [], spans: Span[] = [];
    let from = 0;
    for (const s of STRETCHES) {
      const start = from;
      tracked.forEach((t, i) => {
        const amount = fates.get(t.usage.id)![s.key];
        pieces.push({ id: `${t.usage.id}/${s.key}`, amount, color: s.key === 'lapsed' ? 'var(--ink-3)' : t.color, kind: s.kind, label: t.usage.benefit.title, first: i === 0 });
        from += amount;
      });
      if (from - start > 0.005) spans.push({ id: s.key, from: start, to: from, label: `${s.name} ${dollars(from - start)}`, on: s.key === 'open' });
    }
    return { pieces, spans, scale: Math.max(1, total.year) * 1.03 };
  }, [tracked, fates, total.year]);
  const lead = hot ?? found?.track.usage.id ?? null;
  const pieces = useMemo(() => c.pieces.map((p) => ({ ...p, off: lead != null && !p.id.startsWith(`${lead}/`) })), [c.pieces, lead]);
  const most = Math.max(1, ...tracks.map((t) => fates.get(t.usage.id)!.year)) * 1.04;

  const open = (id: string) => {
    v.setBenefit(id);
    reel.go('benefit');
  };

  const state = found?.cell.state;
  const figure = !win ? total.open : state === 'now' ? win.limit - win.used : state === 'past' ? win.used : win.limit;
  const caption = !win || !found
    ? (total.open > 0.005 ? 'unused in the periods running now' : 'Every tracked allowance is used for now.')
    : state === 'now' ? `unused of ${dollars(win.limit)} in play, ${periodLabel(found.cell.period)}`
    : state === 'past' ? `used of ${dollars(win.limit)} in play, ${periodLabel(found.cell.period)}`
    : `in play, ${periodLabel(found.cell.period)}`;
  const part = piece ? { track: tracked.find((t) => piece.startsWith(`${t.usage.id}/`)), key: piece.slice(piece.lastIndexOf('/') + 1) as keyof Fate } : undefined;

  return (
    <Scene id="year" name={String(today.year)} className="lt-cc" figure={<Rolling value={figure} format={flat} />} caption={caption}
      aside={(
        <>
          <div className="lt-facts">
            <Fact label={`Credits posted in ${today.year}`}><strong>{money(v.dashboard.receivedThisYear)}</strong></Fact>
            <Fact label="U.S. consumer Platinum preset"><Terms /></Fact>
          </div>
          {v.accounts.length > 1
            ? <Select label="Card account" value={v.account} onChange={v.choose} options={v.accounts.map((a) => ({ value: a, label: a }))} />
            : <div className="lt-facts"><Fact label="Card">{v.account}</Fact></div>}
        </>
      )}>
      <Channel>
        <Gutter title={String(today.year)} label="every allowance, by what became of it" />
        <Line>
          <Spans scale={c.scale} spans={c.spans} />
          <Tape className="lt-cc-tape" scale={c.scale} pieces={pieces} labels="name" onHot={(id) => { setPiece(id); setHot(id ? id.slice(0, id.lastIndexOf('/')) : null); }}
            onPick={(id) => open(id.slice(0, id.lastIndexOf('/')))} style={{ '--tape-h': '5.5rem' } as CSSProperties} />
          <Axis scale={c.scale} />
        </Line>
        <Values className="lt-values--facts">
          <Fact label="Worth this year"><strong>{dollars(total.year)}</strong></Fact>
          <Fact label="Used so far"><strong>{dollars(total.used)}</strong></Fact>
        </Values>

        <span />
        <div className="lt-legend">
          <span><span className="lt-legend__solid" />Used</span>
          <span><span className="lt-cc-legend__box" />Open now</span>
          <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />Still to come</span>
          <span><span className="lt-cc-legend__box lt-cc-legend__box--gone" />Lapsed</span>
        </div>
        <span />
      </Channel>

      <Ledger spread>
        <Row head name="Benefit" values={<span>Left now</span>}><Axis scale={most} /></Row>
        {tracks.map((t) => (
          <BenefitRow key={t.usage.id} t={t} most={most} lit={lit} hot={hot === t.usage.id || found?.track === t} at={at}
            onHot={(is) => setHot(is ? t.usage.id : null)} onAt={setAt} onOpen={() => open(t.usage.id)} />
        ))}
      </Ledger>

      <Readout show={on && (!!found || !!part?.track)}>
        {found ? (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': found.track.color } as CSSProperties} />
              <strong>{found.track.usage.benefit.title}</strong>
              <span className="num">{measured(found.track) ? `${found.cell.estimated ? '~' : ''}${money(found.cell.used)} of ${flat(found.cell.period.limit)}` : flat(found.cell.period.limit)}</span>
            </span>
            <span className="tiny num">{periodLabel(found.cell.period)}{found.cell.state === 'now' ? `, ${plural(found.track.daysLeft, 'day')} left` : found.cell.state === 'ahead' ? `, opens ${shortDate(found.cell.period.start)}` : ''}</span>
            {found.cell.entries.length > 0 && <span className="tiny num">{plural(found.cell.entries.length, 'credit')} counted{found.cell.estimated ? ', some dated by when they posted' : ''}</span>}
            {!measured(found.track) && <span className="tiny">In the Uber app, not on the card</span>}
          </>
        ) : part?.track ? (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': part.track.color } as CSSProperties} />
              <strong>{part.track.usage.benefit.title}</strong>
              <span className="num">{money(fates.get(part.track.usage.id)![part.key])}</span>
            </span>
            <span className="tiny num">{STRETCHES.find((s) => s.key === part.key)?.name.toLowerCase()}, of {flat(fates.get(part.track.usage.id)!.year)} a year</span>
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}

/** One benefit: its year period after period, to scale, with the period running now framed and what's left in it written in. */
function BenefitRow({ t, most, lit, hot, at, onHot, onAt, onOpen }: {
  t: Track;
  most: number;
  lit: Set<string> | undefined;
  hot: boolean;
  at: string | null;
  onHot: (on: boolean) => void;
  onAt: (key: string | null) => void;
  onOpen: () => void;
}) {
  const [line, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const { benefit } = t.usage;
  const period = t.usage.period!;
  const tracked = measured(t);
  const done = t.left !== undefined && t.left < 0.005;
  const soon = !done && t.left !== undefined && t.daysLeft <= 31;
  const pieces = useMemo(() => periodPieces(t, lit), [t, lit]);
  // Where the period running now sits on the line, and the part of it still open.
  let from = 0;
  for (const cell of t.cells) {
    if (cell.state === 'now') break;
    from += cell.period.limit;
  }
  const now = t.now;
  const rest = now && tracked ? split(now).rest : 0;
  const x = (n: number) => `${(n / most) * 100}%`;
  return (
    <Row name={benefit.title} dot={t.color} onClick={onOpen} hot={hot} onHot={onHot} className="lt-cc-row"
      sub={tracked ? `${flat(period.limit)} ${every(benefit.reset!)}` : 'in the Uber app'}
      values={t.left === undefined ? <span className="muted">not tracked here</span> : done ? (
        <>
          <strong className="pos"><Icon name="check_circle" fill /> All used</strong>
          <span className="tiny muted num">resets {shortDate(period.resetsOn)}</span>
        </>
      ) : (
        <>
          <strong>{money(t.left)}</strong>
          <span className={cx('tiny num', soon ? 'warn' : 'muted')}>{plural(t.daysLeft, 'day')} left</span>
        </>
      )}>
      <div ref={line}>
        <Tape className="lt-cc-tape" scale={most} pieces={pieces} hot={at ? `${at}/rest` : null} onHot={(id) => onAt(id ? cellOf(id) : null)} onPick={onOpen} style={{ '--tape-h': '2rem' } as CSSProperties}>
          {now && <span className={cx('lt-cc-now', lit && !lit.has(now.key) && 'lt-cc-now--off')} style={{ left: x(from), width: x(now.period.limit) }} />}
          {now && rest > 0.005 && (rest / most) * width >= 5.5 * rem && (
            <span className="lt-cc-left num" style={{ left: x(from + now.period.limit - rest), width: x(rest) }}>{flat(rest)} left</span>
          )}
        </Tape>
      </div>
    </Row>
  );
}
