import { useMemo } from '@ledger/view';
import { Markdown } from '../../ui/Markdown.tsx';
import { cx } from '../../ui/kit.tsx';
import { localTimes } from './model.ts';

type Part = { kind: 'text'; text: string } | { kind: 'table'; head: string[]; align: ('left' | 'right' | 'center')[]; rows: string[][] };

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isRule = (line: string): boolean => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

/** Splits a report into running text and its tables (a header row, a row of dashes, then the rows). */
function parts(text: string): Part[] {
  const lines = text.split(/\r?\n/), out: Part[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.join('').trim()) out.push({ kind: 'text', text: run.join('\n') });
    run = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('|') && i + 1 < lines.length && isRule(lines[i + 1])) {
      flush();
      const head = cells(lines[i]);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(cells(lines[i++]));
      i--;
      out.push({ kind: 'table', head, align, rows });
    } else {
      run.push(lines[i]);
    }
  }
  flush();
  return out;
}

/**
 * A research report as a page to read. Running text goes through the app's Markdown; tables, which that
 * doesn't know, are drawn here as real tables. Moments the research quotes in UTC are shown in local time.
 */
export function ReportText({ text, on, className }: { text: string; /** When it was written: the day a bare time in it belongs to. */ on?: string; className?: string }) {
  const list = useMemo(() => parts(localTimes(text, on)), [text, on]);
  return (
    <div className={cx('report', className)}>
      {list.map((p, i) => (p.kind === 'text' ? <Markdown key={i} text={p.text} /> : (
        <div key={i} className="report__scroll">
          <table className="report__table num">
            <thead>
              <tr>{p.head.map((c, k) => <th key={k} style={{ textAlign: p.align[k] ?? 'left' }}><Markdown text={c} /></th>)}</tr>
            </thead>
            <tbody>
              {p.rows.map((row, r) => (
                <tr key={r}>{p.head.map((_, k) => <td key={k} style={{ textAlign: p.align[k] ?? 'left' }}><Markdown text={row[k] ?? ''} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )))}
    </div>
  );
}
