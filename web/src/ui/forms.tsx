// What every editor is made of: a dialog, labelled fields, and inputs that speak money, dates and choices.

import { Dialog as Base } from '@ledger/popup';
import { useEffect, useRef, useState, type ReactNode } from '@ledger/view';
import { LocalDate, type CategoryRole, type LedgerData } from '../core/index.ts';
import { cx, Icon } from './kit.tsx';
import './forms.css.js';

/**
 * In the phone design a dialog is a sheet from the bottom: it follows a thumb that drags it down by its top
 * (or by its content, once that is scrolled back to its start) and goes away when let go far enough or fast
 * enough; otherwise it settles back. Does nothing in the other designs. Give the returned ref to the sheet;
 * its backdrop carries `data-sheet-backdrop` so it can fade with the drag.
 */
export function useSheetDrag(onClose: () => void): (el: HTMLElement | null) => void {
  const close = useRef(onClose);
  close.current = onClose;
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!el) return;
    let from: { x: number; y: number; scroller: HTMLElement | null } | null = null;
    let dragging = false, moved = 0, speed = 0, last = { y: 0, t: 0 };
    const backdrop = () => el.parentElement?.querySelector<HTMLElement>(':scope > [data-sheet-backdrop]');

    const start = (e: TouchEvent) => {
      if (document.documentElement.dataset.form !== 'phone' || e.touches.length !== 1) return;
      // What scrolls under the finger keeps the gesture until it is back at its start.
      let scroller: HTMLElement | null = null;
      for (let n = e.target as HTMLElement | null; n && n !== el; n = n.parentElement) {
        const flow = getComputedStyle(n).overflowY;
        if ((flow === 'auto' || flow === 'scroll') && n.scrollHeight > n.clientHeight + 1) { scroller = n; break; }
      }
      from = { x: e.touches[0].clientX, y: e.touches[0].clientY, scroller };
      dragging = false;
    };
    const move = (e: TouchEvent) => {
      if (!from) return;
      const { clientX: x, clientY: y } = e.touches[0];
      if (!dragging) {
        const dx = x - from.x, dy = y - from.y;
        if (dy <= 0 || dy < Math.abs(dx) || (from.scroller && from.scroller.scrollTop > 0)) {
          if (Math.abs(dx) > 8 || dy < -8) from = null;
          return;
        }
        dragging = true;
        from.y = y;
        last = { y, t: e.timeStamp };
        speed = 0;
        el.dataset.dragging = '';
      }
      if (e.cancelable) e.preventDefault();
      moved = Math.max(0, y - from.y);
      const dt = e.timeStamp - last.t;
      if (dt > 0) speed = 0.7 * speed + 0.3 * ((y - last.y) / dt);
      last = { y, t: e.timeStamp };
      el.style.setProperty('--sheet-drag', `${moved}px`);
      backdrop()?.style.setProperty('opacity', String(Math.max(0, 1 - moved / el.offsetHeight)));
    };
    const end = () => {
      if (!from || !dragging) { from = null; return; }
      from = null;
      dragging = false;
      delete el.dataset.dragging;
      backdrop()?.style.removeProperty('opacity');
      // Let go a third of the way down, or thrown downward: it leaves from where it is.
      if (moved > el.offsetHeight * 0.33 || speed > 0.5) close.current();
      else el.style.removeProperty('--sheet-drag');
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [el]);
  return setEl;
}

/**
 * A dialog over the page: a title, the fields, and the actions along the bottom. Closes on Escape, on the
 * close button and on a press outside it. In the phone design it is a sheet from the bottom that can be
 * dragged away (`useSheetDrag`, and the rules under `:root[data-form='phone']` in forms.css).
 */
export function Dialog({ open, onClose, title, detail, footer, wide, children }: {
  open: boolean;
  onClose: () => void;
  title: string;
  detail?: ReactNode;
  /** The actions: usually `<Actions>`. */
  footer?: ReactNode;
  /** Room for two columns of fields. */
  wide?: boolean;
  children: ReactNode;
}) {
  const sheet = useSheetDrag(onClose);
  return (
    <Base.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Base.Portal>
        <Base.Backdrop className="dialog__backdrop" data-sheet-backdrop="" />
        <Base.Popup ref={sheet} className={cx('dialog', wide && 'dialog--wide')}>
          <span className="dialog__grab" aria-hidden="true" />
          <header className="dialog__head">
            <div className="dialog__titles">
              <Base.Title className="dialog__title title">{title}</Base.Title>
              {detail != null && <Base.Description className="small muted">{detail}</Base.Description>}
            </div>
            <Base.Close className="iconbtn" aria-label="Close"><Icon name="close" /></Base.Close>
          </header>
          <div className="dialog__body">{children}</div>
          {footer && <footer className="dialog__foot">{footer}</footer>}
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

/** The row of actions under a form: what's destructive at the left, cancel and the main action at the right. */
export function Actions({ onCancel, onSave, saveLabel = 'Save', disabled, danger }: {
  onCancel: () => void;
  onSave: () => void;
  saveLabel?: string;
  disabled?: boolean;
  /** A destructive action (`<ConfirmButton>`), kept away from Save. */
  danger?: ReactNode;
}) {
  return (
    <>
      {danger}
      <span className="spacer" />
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      <button type="button" className="btn btn--primary" onClick={onSave} disabled={disabled}>{saveLabel}</button>
    </>
  );
}

/** A button that asks once more before it acts ("Delete", then "Delete for good?"). */
export function ConfirmButton({ label, confirm, onConfirm, icon = 'delete' }: { label: string; confirm: string; onConfirm: () => void; icon?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button type="button" className={cx('btn btn--danger', armed && 'btn--armed')} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      <Icon name={icon} />
      {armed ? confirm : label}
    </button>
  );
}

/** A labelled control. `hint` is a line under it for what's wrong with the value, or its unit; never an explanation. `span` 2 makes it full width in a two-column form. */
export function Field({ label, hint, span, children }: { label: string; hint?: ReactNode; span?: 1 | 2; children: ReactNode }) {
  return (
    <label className={cx('field', span === 2 && 'field--wide')}>
      <span className="label">{label}</span>
      {children}
      {hint != null && <span className="field__hint tiny muted">{hint}</span>}
    </label>
  );
}

/** Fields side by side (two columns; one on a phone). */
export function Fields({ children }: { children: ReactNode }) {
  return <div className="fields">{children}</div>;
}

export function TextInput({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (value: string) => void; placeholder?: string; autoFocus?: boolean }) {
  return <input className="input" type="text" value={value} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} />;
}

export function TextArea({ value, onChange, placeholder, rows = 3 }: { value: string; onChange: (value: string) => void; placeholder?: string; rows?: number }) {
  return <textarea className="input input--area" rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

/**
 * A number typed as text, so it can be empty while it's being typed. `prefix`/`suffix` sit inside the box
 * ("$", "%", "a year"). Reports a number, or undefined when the box is empty or isn't one.
 */
export function NumberInput({ value, onChange, prefix, suffix, placeholder, autoFocus, min }: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  prefix?: string;
  suffix?: string;
  placeholder?: string;
  autoFocus?: boolean;
  min?: number;
}) {
  const [text, setText] = useState(value == null ? '' : String(value));
  // Follow the value when it changes from outside, but not while it matches what's typed.
  useEffect(() => {
    setText((current) => (parse(current) === value ? current : value == null ? '' : String(value)));
  }, [value]);
  function parse(raw: string): number | undefined {
    const cleaned = raw.replace(/[$,%\s]/g, '');
    if (cleaned === '' || cleaned === '-' || cleaned === '.') return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) && (min == null || n >= min) ? n : undefined;
  }
  return (
    <span className="input input--affix">
      {prefix && <span className="input__affix">{prefix}</span>}
      <input type="text" inputMode="decimal" value={text} placeholder={placeholder} autoFocus={autoFocus}
        onChange={(e) => { setText(e.target.value); onChange(parse(e.target.value)); }} />
      {suffix && <span className="input__affix">{suffix}</span>}
    </span>
  );
}

/** Dollars. */
export function MoneyInput(props: { value: number | undefined; onChange: (value: number | undefined) => void; placeholder?: string; autoFocus?: boolean; suffix?: string }) {
  return <NumberInput prefix="$" {...props} />;
}

export function DateInput({ value, onChange }: { value: LocalDate | undefined; onChange: (value: LocalDate | undefined) => void }) {
  return <input className="input" type="date" value={value?.toString() ?? ''} onChange={(e) => onChange(LocalDate.parse(e.target.value))} />;
}

/** One choice from a list. */
export function Choice<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <span className="input input--choice">
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Icon name="expand_more" />
    </span>
  );
}

/**
 * A category: budget groups as headings, their subcategories under them. `roles` narrows the groups
 * (spending, income, credit, transfer); `groups` lets a group itself be picked, for records that point at one.
 */
export function CategoryChoice({ data, value, onChange, roles, groups, none = 'No category' }: {
  data: LedgerData;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  roles?: CategoryRole[];
  groups?: boolean;
  /** What "nothing chosen" is called; pass null to leave it out. */
  none?: string | null;
}) {
  const list = data.groups.filter((g) => !roles || roles.includes(g.resolvedRole));
  return (
    <span className="input input--choice">
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
        {none !== null && <option value="">{none}</option>}
        {list.map((g) => {
          const children = data.children(g.id);
          return (
            <optgroup key={g.id} label={g.name}>
              {(groups || children.length === 0) && <option value={g.id}>{children.length ? `${g.name} (the whole group)` : g.name}</option>}
              {children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </optgroup>
          );
        })}
      </select>
      <Icon name="expand_more" />
    </span>
  );
}

/** On or off, with what it does in words. `hint` is for a value or a state, never an explanation. */
export function Toggle({ value, onChange, label, hint }: { value: boolean; onChange: (value: boolean) => void; label: string; hint?: ReactNode }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
      <span className="toggle__text">
        <span>{label}</span>
        {hint != null && <span className="tiny muted">{hint}</span>}
      </span>
    </label>
  );
}
