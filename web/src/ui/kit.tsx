import { motion } from '@ledger/motion';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/** A Material Symbol by its name ("shopping_cart"). */
export function Icon({ name, fill, className, style }: { name: string; fill?: boolean; className?: string; style?: CSSProperties }) {
  return <span className={cx('icon', fill && 'icon--fill', className)} style={style} aria-hidden="true">{name}</span>;
}

/** An icon in a soft circle of its own color. */
export function Badge({ icon, tone, size, solid }: { icon: string; tone?: string; size?: string; solid?: boolean }) {
  return (
    <span className={cx('badge', solid && 'badge--solid')} style={{ '--tone': tone, '--size': size } as CSSProperties}>
      <Icon name={icon} fill={solid} />
    </span>
  );
}

/**
 * A titled column of a band. It draws no box: the band's ground shows through. With `scroll`, it has been
 * given its height and its body scrolls inside.
 */
export function Panel({ title, detail, action, scroll, className, style, children }: {
  title?: string;
  detail?: ReactNode;
  action?: ReactNode;
  scroll?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <section className={cx('panel', scroll && 'panel--scroll', className)} style={style} aria-label={title}>
      {title && (
        <header className="panel__head">
          <h2 className="panel__title title">{title}</h2>
          {detail != null && <span className="panel__detail small muted truncate num">{detail}</span>}
          <span className="panel__spacer" />
          {action && <span className="panel__action">{action}</span>}
        </header>
      )}
      <div className="panel__body">{children}</div>
    </section>
  );
}

/** The size of 1rem in px. Charts draw in px; their margins follow the text size. */
export function useRem(): number {
  return typeof document === 'undefined' ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

export interface FigureItem {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: 'pos' | 'neg' | 'warn' | 'muted';
  detailTone?: 'pos' | 'neg' | 'warn';
}

/** Headline figures side by side; `perRow` wraps them. */
export function Figures({ items, perRow = 2, size = '1.5rem' }: { items: FigureItem[]; perRow?: number; size?: string }) {
  return (
    <div className="figures" style={{ '--per-row': Math.min(perRow, items.length), '--figure-size': size } as CSSProperties}>
      {items.map((f) => (
        <div className="figures__cell" key={f.label}>
          <div className="label truncate">{f.label}</div>
          <div className={cx('figures__value figure truncate', f.tone)}>{f.value}</div>
          {f.detail != null && <div className={cx('figures__detail', f.detailTone)}>{f.detail}</div>}
        </div>
      ))}
    </div>
  );
}

export interface RowValue {
  text: string;
  tone?: 'pos' | 'neg' | 'warn' | 'muted';
  strong?: boolean;
}

/** Column titles over the figure columns of `Row`s. Wrap rows in `<div className="rows" style={columns(n)}>`. */
export function RowsHead({ label = '', columns }: { label?: string; columns: string[] }) {
  return (
    <div className="rows__head label" aria-hidden="true">
      <span>{label}</span>
      {columns.map((c) => <span key={c}>{c}</span>)}
    </div>
  );
}

/** The CSS variables a `.rows` block needs: how many figure columns, and how wide each is. */
export function columns(count: number, width = '4.75rem'): CSSProperties {
  return { '--cols': count, '--col': width } as CSSProperties;
}

/**
 * A row of a table: what it is on the left, its figures in right-aligned columns. With `fraction` it
 * carries a bar under it; `tick` marks where the plan expects that bar to be by today.
 */
export function Row({ name, detail, dot, values, fraction, tick, barTone, onClick, selected, children }: {
  name: ReactNode;
  detail?: ReactNode;
  dot?: string;
  values: RowValue[];
  fraction?: number;
  tick?: number;
  barTone?: string;
  onClick?: () => void;
  selected?: boolean;
  children?: ReactNode;
}) {
  const body = (
    <>
      <span className="row__line">
        <span className="row__label">
          {dot && <span className="row__dot" style={{ background: dot }} />}
          <span className="row__name">
            <span className="truncate" style={{ display: 'block' }}>{name}</span>
            {detail != null && <span className="row__detail truncate" style={{ display: 'block' }}>{detail}</span>}
          </span>
        </span>
        {values.map((v, i) => (
          <span key={i} className={cx('row__value num', v.strong && 'row__value--strong', v.tone)}>{v.text}</span>
        ))}
      </span>
      {fraction != null && <Meter value={fraction} tick={tick} tone={barTone} />}
      {children}
    </>
  );
  const className = cx('row', fraction != null && 'row--bar');
  return onClick
    ? <button type="button" className={className} onClick={onClick} aria-pressed={selected}>{body}</button>
    : <div className={className}>{body}</div>;
}

export function RowsTotal({ label, values }: { label: string; values: RowValue[] }) {
  return (
    <div className="rows__total">
      <span>{label}</span>
      {values.map((v, i) => <span key={i} className={cx('row__value num', v.tone)}>{v.text}</span>)}
    </div>
  );
}

/** A thin bar that fills when it first appears. */
export function Meter({ value, tick, tone }: { value: number; tick?: number; tone?: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(Math.max(0, Math.min(1, value))));
    return () => cancelAnimationFrame(id);
  }, [value]);
  return (
    <span className="meter" style={{ '--value': shown, '--meter': tone, display: 'block' } as CSSProperties} aria-hidden="true">
      <span className="meter__fill" />
      {tick != null && tick > 0 && tick < 1 && <span className="meter__tick" style={{ '--tick': tick } as CSSProperties} />}
    </span>
  );
}

export function Pill({ children, tone, icon }: { children: ReactNode; tone?: string; icon?: string }) {
  return (
    <span className="pill" style={{ '--pill': tone } as CSSProperties}>
      {icon && <Icon name={icon} />}
      {children}
    </span>
  );
}

/** A small set of choices where exactly one is on; the thumb slides between them. */
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="seg__item" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={`seg-${label}`} className="seg__thumb" transition={{ type: 'spring', stiffness: 500, damping: 36 }} />}
          <span className="seg__text">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** One choice from a list too long for tabs. */
export function Select<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <span className="select">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Icon name="expand_more" />
    </span>
  );
}

/** A number that rolls to its value when it first appears and whenever it changes. */
export function Rolling({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  const first = useRef(true);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = first.current ? 0 : from.current;
    first.current = false;
    if (reduce || start === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const began = performance.now(), duration = 650;
    let frame = 0;
    const step = (now: number) => {
      // A frame's time can be a little before the moment the roll began; without the floor, that first frame
      // runs the number backwards past where it started (a flash of a negative amount).
      const t = Math.min(1, Math.max(0, (now - began) / duration)), eased = 1 - Math.pow(1 - t, 4);
      const current = start + (value - start) * eased;
      from.current = current;
      setShown(current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span className="num" aria-label={format(value)}>{format(shown)}</span>;
}

/** The measured size of an element, for charts that draw to fit their box. */
export function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (Math.abs(s.width - width) < 0.5 && Math.abs(s.height - height) < 0.5 ? s : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}
