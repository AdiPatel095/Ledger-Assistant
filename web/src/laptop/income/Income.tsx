import { useCallback, useEffect, useMemo, useState } from '@ledger/view';
import { IncomeEditor, type Editing } from '../../app/income/IncomeEditor.tsx';
import { lastYear, streamOf, withTried, type Preset } from '../../app/income/model.ts';
import { usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type IncomeSource } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Reel } from '../kit.tsx';
import { PeriodsScene } from './Periods.tsx';
import { ThroughScene } from './Through.tsx';
// The shared editors (an income source, a plan cell) are styled by the desk areas' stylesheets.
import '../../app/plan/plan.css.js';
import '../../app/income/income.css.js';
import '../plan/plan.css.js';
import './income.css.js';

/**
 * Income as a reel of two scenes: every source through the years with what leaves before the bank
 * (`/income`), and income by period with its pay cells (`/income/periods`). A source tried out of the plan
 * stays tried across both until it's saved or discarded.
 */
export default function Income() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const real = usePlanView((s) => s.real);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const active = data.activeScenario;
  const first = useMemo(() => LocalDate.today().year, []);
  const [editing, setEditing] = useState<(Editing & { n: number }) | null>(null);

  // The sources as the area shows them: with one being tried in or out of the plan.
  const shown = useMemo(() => withTried(current, draft?.records), [current, draft]);
  // The years keep their length while a source is tried out of them, so they stay where they are.
  const last = Math.max(lastYear(current, first), lastYear(shown, first));
  const pct = active?.incomePct ?? 0;
  const model = useMemo(() => streamOf(shown, { first, last, real, scale: 1 + pct / 100 }), [shown, first, last, real, pct]);

  // What each year earns as saved, while something is tried: the year's tape keeps that length, so what's out leaves a gap.
  const was = useMemo(() => (draft ? streamOf(current, { first, last, real, scale: 1 }).years.map((t) => t.gross) : undefined), [draft, current, first, last, real]);

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  const out = useCallback((id: string, away: boolean) => {
    const source = shown.incomes.find((s) => s.id === id);
    if (source && source.enabled === away) tryRecord(source.copy({ enabled: !away }));
  }, [shown, tryRecord]);
  const toggle = useCallback((id: string) => {
    const source = shown.incomes.find((s) => s.id === id);
    if (source) tryRecord(source.copy({ enabled: !source.enabled }));
  }, [shown, tryRecord]);
  const edit = useCallback((source: IncomeSource) => setEditing({ source, n: 0 }), []);
  const add = useCallback((preset?: Preset) => setEditing((e) => ({ preset: preset ?? 'job', n: (e?.n ?? 0) + 1 })), []);

  return (
    <>
      <Reel routed>
        <ThroughScene shown={shown} model={model} was={was} onEdit={edit} onAdd={add} onToggle={toggle} onOut={out} />
        <PeriodsScene shown={shown} onAdd={add} />
      </Reel>
      {editing && <IncomeEditor key={editing.n} editing={editing} onClose={() => setEditing(null)} onAnother={add} />}
    </>
  );
}
