import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { every, fullDate, periodLabel, shortMonth, when, type PeriodCell, type Track } from '../../app/credits/model.ts';
import type { CardCreditEntry, CardCreditUsage } from '../../core/index.ts';
import { money, plural } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Spans, Tape, useKeys, useScene, Values, type Piece, type Span } from '../kit.tsx';
import type { CreditsView } from './Credits.tsx';
import { split } from './model.ts';

const flat = (n: number): string => money(n).replace(/\.00$/, '');

/** A credit as its row draws it: where in its period's allowance it landed. */
interface Counted { entry: CardCreditEntry; before: number; limit: number }

/** Each credit with what its period had already used when it counted. */
function counted(track: Track | undefined, entries: CardCreditEntry[]): Counted[] {
  return entries.map((entry) => {
    const cell = track?.cells.find((c) => c.entries.includes(entry));
    if (!cell) return { entry, before: 0, limit: 0 };
    let before = 0;
    for (const e of cell.entries) {
      if (e === entry) break;
      before += e.amount;
    }
    return { entry, before: Math.max(0, Math.min(cell.period.limit, before)), limit: cell.period.limit };
  });
}

/**
 * One benefit. The channel is its year, period after period: every credit that counted is a piece in the
 * period it counted toward, and what's left of a period is an empty outline once it has lapsed, a bright
 * one while it's open, hatching while it's still to come. Under it, the credits themselves: this period's,
 * and the others on record. A credit opens its editor.
 */
export function BenefitScene({ v }: { v: CreditsView }) {
  const { on } = useScene();
  const [hot, setHot] = useState<string | null>(null);
  const { tracks, today, dashboard } = v;
  const usages = useMemo(() => [...tracks.map((t) => t.usage), ...dashboard.usages.filter((u) => !tracks.some((t) => t.usage.id === u.id))], [tracks, dashboard]);
  const lead = tracks.find((t) => (t.left ?? 0) > 0.005) ?? tracks[0];
  const usage: CardCreditUsage | undefined = usages.find((u) => u.id === v.benefit) ?? lead?.usage ?? usages[0];
  const track = usage ? tracks.find((t) => t.usage.id === usage.id) : undefined;
  const tracked = !!track && !!usage?.benefit.automatic;
  const index = usage ? usages.indexOf(usage) : 0;
  const stepTo = (by: number) => { const next = usages[(index + by + usages.length) % usages.length]; if (next) v.setBenefit(next.id); };
  useKeys({ '[': () => stepTo(-1), ']': () => stepTo(1) }, on);

  // The benefit's year: its credits as pieces in their periods, or (a benefit with no periods) the credits on record end to end.
  const c = useMemo(() => {
    const pieces: Piece[] = [], spans: Span[] = [];
    let from = 0;
    if (track) {
      for (const cell of track.cells) {
        const { used, rest } = tracked ? split(cell) : { used: 0, rest: cell.period.limit };
        const credits = cell.entries.filter((e) => e.amount > 0);
        const given = credits.reduce((n, e) => n + e.amount, 0);
        credits.forEach((e, i) => pieces.push({ id: e.id, amount: given > 0 ? (e.amount / given) * used : 0, color: track.color, label: `${e.transaction.payee} ${flat(e.amount)}`, first: i === 0 }));
        pieces.push({
          id: `${cell.key}/rest`, amount: rest, first: credits.length === 0,
          color: !tracked || cell.state === 'past' ? 'var(--ink-3)' : track.color, kind: tracked && cell.state === 'ahead' ? 'hatch' : 'line',
          label: rest < 0.005 ? undefined : !tracked ? `${flat(rest)} in Uber` : cell.state === 'past' ? `${flat(rest)} lapsed` : cell.state === 'now' ? `${flat(rest)} left` : flat(rest),
        });
        spans.push({ id: cell.key, from, to: from + cell.period.limit, label: label(cell, track.cells.length), on: cell.state === 'now', ahead: cell.state === 'ahead' });
        from += cell.period.limit;
      }
    } else if (usage) {
      usage.entries.filter((e) => e.amount > 0).slice().reverse().forEach((e) => {
        pieces.push({ id: e.id, amount: e.amount, color: 'var(--accent)', label: `${e.transaction.payee} ${flat(e.amount)}`, first: true });
        from += e.amount;
      });
    }
    return { pieces, spans, total: from, scale: Math.max(1, from) * 1.03 };
  }, [track, tracked, usage]);

  if (!usage) return <Scene id="benefit" name="Benefit" figure="–" caption="No benefits."><Ledger><span /></Ledger></Scene>;
  const { benefit, period } = usage;
  const left = usage.remaining;
  const current = tracked && period ? usage.currentEntries : [];
  const others = usage.entries.filter((e) => !tracked || !period || !period.contains(e.benefitDate));
  const recorded = usage.entries.reduce((n, e) => n + e.amount, 0);
  const now = counted(track, current), rest = counted(track, others);
  const most = Math.max(1, ...[...now, ...rest].map((r) => Math.max(r.limit, r.before + Math.abs(r.entry.amount)))) * 1.04;
  const at = usage.entries.find((e) => e.id === hot);
  const over = tracked && period && usage.used > period.limit + 0.005;

  const row = (r: Counted) => {
    const e = r.entry, back = e.amount < 0;
    return (
      <Row key={e.id} name={e.transaction.payee} sub={back ? 'A reversal' : e.usesPostingDate ? 'No purchase is linked to it' : undefined} onClick={() => v.edit(e.transaction)}
        hot={hot === e.id} onHot={(is) => setHot(is ? e.id : null)} className="lt-cc-credit"
        values={<><span>{when(e.benefitDate, today)}</span><span className="muted">{when(e.transaction.date, today)}</span><strong className={back ? 'warn' : 'pos'}>{back ? '−' : '+'}{money(Math.abs(e.amount))}</strong></>}>
        {!back && (
          <Tape className="lt-cc-tape" scale={most} bare limit={r.limit > 0 ? r.limit : undefined} target style={{ '--tape-h': '1.25rem' } as CSSProperties}
            pieces={[{ id: 'before', amount: r.before, color: track?.color ?? 'var(--accent)', off: true }, { id: 'this', amount: e.amount, color: track?.color ?? 'var(--accent)' }]} />
        )}
      </Row>
    );
  };

  return (
    <Scene id="benefit" name="Benefit" className="lt-cc"
      figure={<Rolling value={tracked && left !== undefined ? (left < 0.005 ? usage.used : left) : recorded} format={money} />}
      caption={tracked && left !== undefined && period
        ? `${left < 0.005 ? 'used, all of it' : 'left'} in ${benefit.title}, ${periodLabel(period)}`
        : `recorded toward ${benefit.title}`}
      aside={(
        <div className="lt-facts">
          {tracked && period && <Fact label="Allowance"><strong>{flat(period.limit)}</strong> {every(benefit.reset!)}</Fact>}
          {tracked && period && track && <Fact label="Resets" tone={left !== undefined && left >= 0.005 && track.daysLeft <= 31 ? 'warn' : undefined}><strong>{fullDate(period.resetsOn)}</strong>, in {plural(track.daysLeft, 'day')}</Fact>}
          {!tracked && <Fact label="Not measured here" tone="warn">Usage and eligibility unverified</Fact>}
        </div>
      )}>
      <Channel>
        <Gutter title={benefit.title} label={`${index + 1} of ${usages.length}`}>
          <span className="lt-cc-steps">
            <button type="button" className="lt-cc-step" onClick={() => stepTo(-1)} aria-label="The benefit before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
            <button type="button" className="lt-cc-step" onClick={() => stepTo(1)} aria-label="The benefit after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
          </span>
        </Gutter>
        <Line>
          {c.spans.length > 0 && <Spans scale={c.scale} spans={c.spans} />}
          <Tape className="lt-cc-tape" scale={c.scale} pieces={c.pieces} labels="name" hot={hot} onHot={(id) => setHot(id && !id.endsWith('/rest') ? id : null)}
            onPick={(id) => { const e = usage.entries.find((x) => x.id === id); if (e) v.edit(e.transaction); }} style={{ '--tape-h': '5.5rem' } as CSSProperties} />
          {c.total > 0.5 && <Axis scale={c.scale} />}
        </Line>
        <Values className="lt-values--facts">
          {tracked && period ? (
            <>
              <Fact label="This period"><strong>{money(usage.used)}</strong> of {flat(period.limit)}</Fact>
              <Fact label={`In ${today.year}`}><strong>{money(track!.cells.reduce((n, cell) => n + cell.used, 0))}</strong> of {flat(c.total)}</Fact>
            </>
          ) : <Fact label="On record"><strong>{money(recorded)}</strong>, {plural(usage.entries.length, 'credit')}</Fact>}
        </Values>

        <span />
        <div className="lt-legend lt-cc-notes">
          <span>{benefit.detail}</span>
          {usage.estimatedDates && <span><Icon name="event" />Some dates in this period are the days the credits posted</span>}
          {over && <span className="warn"><Icon name="warning" fill />{usage.id === 'walmart' ? 'Recorded amount includes tax' : 'Recorded more than the allowance'}</span>}
        </div>
        <span />
      </Channel>

      <Ledger className="lt-cc-list">
        <Row head name={tracked && period ? `This period, ${periodLabel(period)}` : 'Recorded credits'} values={<><span>Counted</span><span>Posted</span><span>Credit</span></>}>{now.length + rest.length > 0 && <Axis scale={most} />}</Row>
        {(tracked ? now : rest).map(row)}
        {(tracked ? now : rest).length === 0 && <p className="lt-cc-note small muted">{tracked ? 'No confirmed credits in this period.' : 'No credits on record.'}</p>}
        {tracked && rest.length > 0 && (
          <>
            <div className="lt-cc-group__head"><span className="title">Other recorded credits</span><span className="label">{plural(rest.length, 'credit')}</span></div>
            {rest.map(row)}
          </>
        )}
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><strong>{at.transaction.payee}</strong><span className="num">{at.amount < 0 ? '−' : '+'}{money(Math.abs(at.amount))}</span></span>
            <span className="tiny num">counted {when(at.benefitDate, today)}, posted {when(at.transaction.date, today)}</span>
            {at.usesPostingDate && <span className="tiny">No purchase is linked to it</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** A period's name along the tape: a month by its name, a longer one by its dates. */
function label(cell: PeriodCell, count: number): string {
  return count === 12 ? shortMonth(cell.period.start.month) : count === 1 ? String(cell.period.start.year) : periodLabel(cell.period);
}
