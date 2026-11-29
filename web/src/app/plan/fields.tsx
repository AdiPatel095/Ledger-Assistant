// Small pieces the Plan area's editors share.

import { useState, type ReactNode } from '@ledger/view';
import { NumberInput } from '../../ui/forms.tsx';
import { Icon } from '../../ui/kit.tsx';

/**
 * The fields of an editor while they're being typed: numbers may be empty (undefined) until saved.
 * `set({ name: 'x' })` changes some of them.
 */
export function useFields<T extends object>(initial: () => T): [T, (changes: Partial<T>) => void] {
  const [value, setValue] = useState(initial);
  return [value, (changes) => setValue((v) => ({ ...v, ...changes }))];
}

export function PercentInput({ value, onChange, autoFocus }: { value: number | undefined; onChange: (value: number | undefined) => void; autoFocus?: boolean }) {
  return <NumberInput suffix="%" value={value} onChange={onChange} autoFocus={autoFocus} />;
}

/** A calendar year. */
export function YearInput({ value, onChange, placeholder = 'Year' }: { value: number | undefined; onChange: (value: number | undefined) => void; placeholder?: string }) {
  return <NumberInput value={value} onChange={onChange} placeholder={placeholder} />;
}

/** Why the form can't be saved yet. */
export function Problem({ children }: { children: ReactNode }) {
  return children ? <p className="small warn pl-problem" role="alert"><Icon name="error" fill /> {children}</p> : null;
}

/** A heading inside a form or a list. */
export function Heading({ children, detail }: { children: ReactNode; detail?: ReactNode }) {
  return (
    <div className="pl-heading">
      <h3 className="title">{children}</h3>
      {detail != null && <span className="small muted num">{detail}</span>}
    </div>
  );
}
