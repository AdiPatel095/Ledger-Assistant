import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { benefitIcon, fullDate, when } from '../../app/credits/model.ts';
import type { Transaction } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { money, plural } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Ledger, Line, Readout, Row, Scene, Spans, Tape, useReel, useScene, Values, type Piece, type Span } from '../kit.tsx';
import type { CreditsView } from './Credits.tsx';
import { postedBy } from './model.ts';

/**
 * Everything that posted to the card this year, end to end: the benefits' credits in their colors, then the
 * statement credits that aren't benefit allowances, then what's pending or unreviewed, hatched because it
 * doesn't count yet. Under it, the benefits only the provider can confirm, and those other credits one by one.
 */
export function OtherScene({ v }: { v: CreditsView }) {
  const data = useLedger((s) => s.data);
  const { on } = useScene();
  const reel = useReel();
  const [hot, setHot] = useState<string | null>(null);
  /** The piece of the tape under the pointer. */
  const [piece, setPiece] = useState<string | null>(null);
  const { dashboard, today, tracks } = v;
  const manual = dashboard.usages.filter((u) => !u.benefit.automatic);
  const inYear = (t: Transaction) => t.date.year === today.year;
  const signed = (t: Transaction) => (t.kind === 'income' ? t.amount : -t.amount);

  const c = useMemo(() => {
    const posted = postedBy(dashboard, today);
    const pieces: Piece[] = [], spans: Span[] = [];
    let from = 0;
    const stretch = (id: string, name: string, list: Piece[]) => {
      const total = list.reduce((n, p) => n + p.amount, 0);
      if (total < 0.005) return;
      pieces.push(...list.map((p, i) => ({ ...p, first: i === 0 })));
      spans.push({ id, from, to: from + total, label: `${name} ${money(total)}` });
      from += total;
    };
    stretch('benefits', 'Benefits', posted.map((p, i) => ({ id: `b:${p.usage.id}`, amount: p.amount, label: p.usage.benefit.title, color: tracks.find((t) => t.usage.id === p.usage.id)?.color ?? (i % 2 ? 'var(--ink-2)' : 'var(--ink-3)') })));
    stretch('other', 'Other credits', dashboard.otherCredits.filter(inYear).map((t) => ({ id: t.id, amount: Math.max(0, signed(t)), label: t.payee, color: 'var(--chip)' })));
    stretch('waiting', 'Not counted yet', dashboard.unconfirmed.filter(inYear).map((t) => ({ id: t.id, amount: Math.max(0, signed(t)), label: t.payee, color: 'var(--warn)', kind: 'hatch' as const })));
    return { pieces, spans, total: from, scale: Math.max(1, from) * 1.03 };
  }, [dashboard, today, tracks]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (id: string) => {
    v.setBenefit(id);
    reel.go('benefit');
  };
  const pick = (id: string) => {
    if (id.startsWith('b:')) return open(id.slice(2));
    const t = [...dashboard.otherCredits, ...dashboard.unconfirmed].find((x) => x.id === id);
    if (t) v.edit(t);
  };
  const at = c.pieces.find((p) => p.id === piece);
  // Every benefit credit that posted this year, newest first.
  const posted = useMemo(() => dashboard.usages
    .flatMap((usage) => usage.entries.filter((e) => inYear(e.transaction)).map((entry) => ({ entry, usage, color: tracks.find((t) => t.usage.id === usage.id)?.color ?? 'var(--ink-3)' })))
    .sort((a, b) => b.entry.transaction.date.compare(a.entry.transaction.date) || b.entry.id.localeCompare(a.entry.id)), [dashboard, tracks, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const most = Math.max(1, ...posted.map((p) => Math.abs(p.entry.amount))) * 1.04;
  const line = (t: Transaction, waiting: boolean) => (
    <Row key={t.id} name={t.payee} className="lt-cc-credit lt-cc-credit--plain" onClick={() => v.edit(t)} hot={hot === t.id} onHot={(is) => setHot(is ? t.id : null)}
      sub={waiting ? (t.pending ? 'Pending at the bank' : 'Waiting for review') : data.category(t.categoryId)?.name ?? 'Card credit'}
      values={<><span className="muted">{when(t.date, today)}</span><strong className={waiting ? 'warn' : undefined}>{t.kind === 'income' ? '+' : '−'}{money(t.amount)}</strong></>} />
  );

  return (
    <Scene id="posted" name="Posted" className="lt-cc" figure={<Rolling value={dashboard.receivedThisYear} format={money} />} caption={`in credits posted to the card in ${today.year}`}
      aside={(
        <div className="lt-facts">
          <Fact label="Other statement credits"><strong>{dashboard.otherCredits.length}</strong></Fact>
          <Fact label="Pending or unreviewed" tone={dashboard.unconfirmed.length ? 'warn' : undefined}><strong>{dashboard.unconfirmed.length}</strong></Fact>
        </div>
      )}>
      <Channel>
        <Gutter title="Posted" label={`in ${today.year}, by what it was for`} />
        <Line>
          <Spans scale={c.scale} spans={c.spans} />
          <Tape className="lt-cc-tape" scale={c.scale} pieces={c.pieces} labels hot={hot} dim onHot={(id) => { setPiece(id); setHot(id); }} onPick={pick} style={{ '--tape-h': '5rem' } as CSSProperties} />
          {c.total > 0.5 && <Axis scale={c.scale} />}
        </Line>
        <Values figure={money(c.total)} note={dashboard.unconfirmed.some(inYear) ? 'with what is not counted yet' : undefined} />
      </Channel>

      <Ledger className="lt-cc-two">
        <div className="lt-cc-col lt-cc-col--wide">
          <Row head name={`Benefit credits posted in ${today.year}`} values={<><span>Counted</span><span>Posted</span><span>Credit</span></>}>{posted.length > 0 && <Axis scale={most} />}</Row>
          {posted.length === 0 && <p className="lt-cc-note small muted">None yet this year.</p>}
          {posted.map(({ entry: e, usage, color }) => (
            <Row key={e.id} name={e.transaction.payee} sub={`${usage.benefit.title}${e.amount < 0 ? ', a reversal' : e.usesPostingDate ? ', no purchase linked' : ''}`} dot={color} className="lt-cc-credit"
              onClick={() => v.edit(e.transaction)} hot={hot === `b:${usage.id}`} onHot={(is) => setHot(is ? `b:${usage.id}` : null)}
              values={<><span>{when(e.benefitDate, today)}</span><span className="muted">{when(e.transaction.date, today)}</span><strong className={e.amount < 0 ? 'warn' : 'pos'}>{e.amount < 0 ? '−' : '+'}{money(Math.abs(e.amount))}</strong></>}>
              {e.amount > 0 && <Tape scale={most} bare pieces={[{ id: e.id, amount: e.amount, color }]} style={{ '--tape-h': '1.125rem' } as CSSProperties} />}
            </Row>
          ))}
        </div>
        <div className="lt-cc-col lt-cc-col--plain">
          {dashboard.unconfirmed.length > 0 && (
            <>
              <Row head name="Pending or unreviewed, not counted yet" values={<><span>Dated</span><span>Amount</span></>} />
              {dashboard.unconfirmed.map((t) => line(t, true))}
            </>
          )}
          <Row head name="Other statement credits" values={<><span>Posted</span><span>Amount</span></>} />
          {dashboard.otherCredits.length === 0 && <p className="lt-cc-note small muted">None on this card.</p>}
          {dashboard.otherCredits.map((t) => line(t, false))}
          {dashboard.unattributedCount > 0 && (
            <p className="lt-cc-note small warn"><Icon name="link_off" /> {plural(dashboard.unattributedCount, 'card-credit record')} with no account</p>
          )}
          <Row head name="Check with the provider" values={<><span /><span>On record</span></>} className="lt-cc-manualhead" />
          {manual.map((u) => {
            const total = u.entries.reduce((n, e) => n + e.amount, 0), latest = u.entries[0];
            return (
              <Row key={u.id} className="lt-cc-manual" name={<><Icon name={benefitIcon(u.benefit)} className="lt-cc-manual__icon" />{u.benefit.title}</>} sub={u.benefit.detail} onClick={() => open(u.id)}
                values={u.entries.length > 0 && latest ? (
                  <>
                    <strong>{money(total)}</strong>
                    <span className="tiny muted num">{plural(u.entries.length, 'credit')}, {fullDate(latest.benefitDate)}</span>
                  </>
                ) : <span className="tiny warn">unverified</span>} />
            );
          })}
        </div>
      </Ledger>

      <Readout show={on && !!at}>
        {at && <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': at.color } as CSSProperties} /><strong>{at.label}</strong><span className="num">{money(at.amount)}</span></span>}
      </Readout>
    </Scene>
  );
}
