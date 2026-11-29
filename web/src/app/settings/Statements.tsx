import { cx } from '../../ui/kit.tsx';
import { statementLine, type PlaidStatus } from './model.ts';

type Item = PlaidStatus['items'][number];

/**
 * A bank's statements, under its accounts in every design: whether it shares them, and each account's latest
 * one with what it states and where Ledger's records differ from it.
 */
export function BankStatements({ item, className, size = 'tiny' }: { item: Item; className?: string; size?: 'tiny' | 'small' }) {
  const s = item.statements;
  if (!s || s.status === 'unsupported') return null;
  if (s.status !== 'ok') {
    return <p className={cx(size, 'warn', className)}>{s.status === 'consent' ? 'Statements need your OK' : `Statements couldn\u2019t be read${s.message ? `: ${s.message}` : ''}`}</p>;
  }
  const lines = (s.latest ?? []).map(statementLine);
  if (!lines.length) return <p className={cx(size, 'muted', className)}>No statements yet</p>;
  return (
    <ul className={className} style={{ display: 'grid', gap: '0.375rem', margin: 0, padding: 0, listStyle: 'none' }}>
      {lines.map((l) => (
        <li key={l.account} className={size} style={{ display: 'grid', gap: '0.0625rem', minWidth: 0 }}>
          {/* Which statement, and how the records stand against it; under that, what the statement states. */}
          <span style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0 0.75rem', alignItems: 'baseline' }}>
            <strong className="num">Statement {l.account} {l.period}</strong>
            {l.apart.length
              ? <span className="num warn">{l.apart.join(', ')}</span>
              : <span className="pos">Matches the records</span>}
          </span>
          {l.facts.length > 0 && <span className="num muted">{l.facts.join(', ')}</span>}
        </li>
      ))}
    </ul>
  );
}
