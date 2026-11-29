import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import type { Account, Category } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Grid, type GridRow } from '../../ui/grid.tsx';
import { Icon, Panel } from '../../ui/kit.tsx';
import { CellEditor } from './CellEditor.tsx';
import type { BudgetModel } from './table.ts';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * After an edit, the change travels: in every column whose amounts moved, nearest the edited cell first,
 * the old amount slides out of its cell to show the new one. The cells already hold their new text; a cover
 * carrying the old text (drawn by CSS from `data-was`) is what moves, so nothing is laid out again.
 */
function travel(root: HTMLElement, was: BudgetModel, now: BudgetModel, from: string): void {
  if (still() || was.columns.length !== now.columns.length || was.rows.length !== now.rows.length) return;
  const start = now.columns.findIndex((c) => c.key === from);
  const rows = root.querySelectorAll<HTMLElement>('.grid__row');
  const moved: number[] = [];
  for (let j = 0; j < now.columns.length; j++) {
    if (now.rows.some((r, i) => r.cells?.[j]?.text !== was.rows[i].cells?.[j]?.text)) moved.push(j);
  }
  moved.sort((a, b) => Math.abs(a - start) - Math.abs(b - start));
  moved.forEach((j, rank) => {
    const delay = Math.min(rank, 60) * 42;
    now.rows.forEach((r, i) => {
      const before = was.rows[i].cells?.[j]?.text;
      if (before === undefined || before === r.cells?.[j]?.text) return;
      const cell = rows[i + 1]?.children[j + 1] as HTMLElement | undefined;
      if (!cell) return;
      cell.dataset.was = before || ' ';
      cell.style.setProperty('--delay', `${delay}ms`);
      window.setTimeout(() => {
        delete cell.dataset.was;
        cell.style.removeProperty('--delay');
      }, delay + 560);
    });
  });
}

/**
 * The budget as a table: contributions and budget groups down, periods across (every month for three
 * years, then years; what's past shows what was spent). The wheel moves through the periods. The row and
 * column under the pointer light up and the stage follows them; pressing a cell of the plan opens its editor.
 */
export function BudgetTable({ model, hot, onHot, onPeek, onEdit, jump, onGroup }: {
  model: BudgetModel;
  hot: string | null;
  onHot: (id: string | null) => void;
  /** The column under the pointer, for the stage. */
  onPeek: (column: string | null) => void;
  /** The column being edited, and the line with its unsaved amount. */
  onEdit: (edit: { column: string; draft?: Category | Account } | null) => void;
  jump: { id: string; n: number } | null;
  onGroup: (id: string) => void;
}) {
  const savePlan = useLedger((s) => s.savePlan);
  const sheet = useRef<HTMLDivElement>(null);
  const colMark = useRef<HTMLSpanElement>(null);
  const rowMark = useRef<HTMLSpanElement>(null);
  const under = useRef<Element | null>(null);
  const peek = useRef(0);
  const [target, setTarget] = useState<{ row: string; column: string; anchor: HTMLElement } | null>(null);
  const edited = useRef<string | null>(null);
  const before = useRef(model);

  const rows = useMemo(() => model.rows.map((r): GridRow => ({
    ...r,
    label: <span data-line={r.key}>{r.label}</span>,
    onLabel: model.lines.get(r.key)?.kind === 'group' ? () => onGroup(r.key) : undefined,
  })), [model, onGroup]);
  const grid = useMemo(() => (
    <Grid columns={model.columns} rows={rows} first="16rem" width="5.75rem" wheel="across"
      onCell={(row, column, anchor) => setTarget({ row: row.key, column: column.key, anchor })} />
  ), [model, rows]);

  const scrollTo = useCallback((id: string, smooth: boolean) => {
    const el = sheet.current?.querySelector<HTMLElement>('.grid');
    const index = model.columns.findIndex((c) => c.key === id);
    const head = el?.querySelectorAll<HTMLElement>('.grid__head')[index];
    const corner = el?.querySelector<HTMLElement>('.grid__corner');
    if (!el || !head || !corner) return;
    el.scrollTo({ left: head.offsetLeft - corner.offsetWidth, behavior: smooth && !still() ? 'smooth' : 'auto' });
  }, [model.columns]);

  // Opens on this year, with the months already spent beside the ones still to budget; on a window too
  // narrow to reach this month from there, on the month before this one.
  useLayoutEffect(() => {
    const el = sheet.current?.querySelector<HTMLElement>('.grid');
    const head = el?.querySelector<HTMLElement>('.grid__head');
    const corner = el?.querySelector<HTMLElement>('.grid__corner');
    if (!el || !head || !corner) return;
    const room = Math.floor((el.clientWidth - corner.offsetWidth) / head.offsetWidth);
    const now = model.columns.findIndex((c) => c.key === model.nowMonth), year = model.columns.findIndex((c) => c.key === model.nowYear);
    scrollTo(now - year < room ? model.nowYear : model.columns[Math.max(0, now - 1)].key, false);
    // Only when the table first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (jump) scrollTo(jump.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  useLayoutEffect(() => {
    const was = before.current, from = edited.current;
    before.current = model;
    edited.current = null;
    if (from && was !== model && sheet.current) travel(sheet.current, was, model, from);
  }, [model]);

  // The bands that light the row and the column under the pointer: two strips moved by transform, so
  // following the pointer never touches the table's layout.
  const hide = useCallback(() => {
    under.current = null;
    if (colMark.current) colMark.current.style.opacity = '0';
    if (rowMark.current) rowMark.current.style.opacity = '0';
  }, []);
  const editing = target !== null;
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as Element).closest('.grid__cell, .grid__head, .grid__label, .grid__corner, .grid__fill');
    if (el === under.current) return;
    under.current = el;
    const box = sheet.current?.getBoundingClientRect();
    const row = el?.parentElement;
    if (!el || !row || !box || !colMark.current || !rowMark.current) return hide();
    const at = el.getBoundingClientRect();
    const column = Array.prototype.indexOf.call(row.children, el) - 1;
    const isCell = column >= 0 && !el.classList.contains('grid__fill');
    const inBody = !row.classList.contains('grid__row--head') && !row.classList.contains('grid__row--section');
    colMark.current.style.opacity = isCell ? '1' : '0';
    if (isCell) colMark.current.style.transform = `translateX(${at.left - colMark.current.parentElement!.getBoundingClientRect().left}px) scaleX(${at.width / 100})`;
    rowMark.current.style.opacity = inBody ? '1' : '0';
    if (inBody) rowMark.current.style.transform = `translateY(${at.top - box.top}px) scaleY(${at.height / 100})`;
    const id = inBody ? row.querySelector<HTMLElement>('[data-line]')?.dataset.line : undefined;
    onHot(id && model.lines.has(id) ? id : null);
    // The stage follows the column, a beat behind, so sweeping across the table doesn't make it flicker.
    window.clearTimeout(peek.current);
    if (!editing) peek.current = window.setTimeout(() => onPeek(isCell ? model.columns[column].key : null), 110);
  };
  const leave = () => {
    hide();
    window.clearTimeout(peek.current);
    onHot(null);
    if (!editing) onPeek(null);
  };
  useEffect(() => {
    const el = sheet.current?.querySelector('.grid');
    el?.addEventListener('scroll', hide, { passive: true });
    return () => {
      el?.removeEventListener('scroll', hide);
      window.clearTimeout(peek.current);
    };
  }, [hide]);

  const line = target ? model.lines.get(target.row) : undefined;
  const period = target ? model.periods.find((p) => p.id === target.column) : undefined;
  const close = useCallback(() => {
    setTarget(null);
    onEdit(null);
  }, [onEdit]);
  const column = target?.column;
  const draft = useCallback((record: Category | Account | undefined) => {
    if (column) onEdit({ column, draft: record });
  }, [column, onEdit]);
  useEffect(() => {
    if (column) onPeek(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [column]);
  // Leaving the table lets go of whatever the stage was following.
  useEffect(() => () => {
    onEdit(null);
    onPeek(null);
    onHot(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="band band--fill bgt" style={{ '--min': '30rem' } as CSSProperties}>
      <Panel title="Month by month, year by year"
        action={(
          <>
            <button type="button" className="btn btn--small" onClick={() => scrollTo(model.columns[0].key, true)}><Icon name="first_page" />Earliest</button>
            <button type="button" className="btn btn--small" onClick={() => scrollTo(model.nowYear, true)}><Icon name="today" />This year</button>
            {model.firstYearOnly && <button type="button" className="btn btn--small" onClick={() => scrollTo(model.firstYearOnly!, true)}><Icon name="last_page" />Later years</button>}
          </>
        )}>
        {model.groups.length === 0 ? (
          <p className="empty">There are no budget groups yet. Add one under Categories.</p>
        ) : (
          <div ref={sheet} className="bgt__sheet" onPointerMove={point} onPointerLeave={leave}>
            {grid}
            <div className="bgt__marks" aria-hidden="true">
              <span ref={rowMark} className="bgt__mark bgt__mark--row" />
              <span className="bgt__cols"><span ref={colMark} className="bgt__mark bgt__mark--col" /></span>
            </div>
          </div>
        )}
      </Panel>
      {/* The row of the budget line the stage is pointing at. */}
      {hot && <style>{`.bgt .grid__row:has([data-line=${JSON.stringify(hot)}]) > * { background-image: linear-gradient(var(--accent-soft), var(--accent-soft)); }`}</style>}
      {target && line && period && (
        <CellEditor key={`${target.row}/${target.column}`} model={model} line={line} period={period} anchor={target.anchor} onDraft={draft} onClose={close}
          onSave={(record) => {
            edited.current = target.column;
            savePlan(record);
            close();
          }} />
      )}
    </div>
  );
}
