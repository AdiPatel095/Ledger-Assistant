import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { AccountKind, LocalDate, Scenario, ScenarioPlan, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact } from '../../ui/format.ts';
import { Actions, ConfirmButton, Dialog, Field, Fields, TextArea, TextInput } from '../../ui/forms.tsx';
import { cx, Icon, Panel, Pill } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { Heading, PercentInput, Problem, useFields } from './fields.tsx';
import {
  adjustments, deleteScenario, giveOwnSetup, heldKinds, newScenarioFromCurrentPlan, returnsInit, returnsOf, scenarioRows, scenarioSpan, scenarioSummary,
  switchScenario,
} from './model.ts';
import { usePlanView } from './view.ts';

/**
 * The scenarios, each with how long it takes to reach independence drawn on one shared span of years, and
 * the years it runs short in red. Pressing one makes it the scenario the whole app shows, and the stage
 * morphs to it; resting the pointer on one lays its outline over the chart.
 */
export function ScenarioRail({ result, year }: {
  /** The active scenario's projection as the stage shows it (with a change being tried). */
  result: ProjectionResult;
  /** The year the playhead is on: each scenario's net worth is read there. */
  year: number;
}) {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setGhost = usePlanView((s) => s.setGhost);
  const go = useRoute((s) => s.go);
  const [editing, setEditing] = useState<Scenario | null>(null);
  const [naming, setNaming] = useState(false);
  const active = data.activeScenario;
  const base = LocalDate.today().year;

  const rows = useMemo(() => scenarioRows(data, result, projection, year, real), [data, result, projection, year, real]);
  const span = scenarioSpan(rows, base);
  const share = (y: number): number => Math.min(1, Math.max(0, (y - base) / span));

  return (
    <Panel title="Scenarios" scroll
      action={(
        <>
          {data.scenarios.length > 1 && <button type="button" className="btn btn--small" onClick={() => go('plan', 'compare')}><Icon name="compare_arrows" />Compare</button>}
          <button type="button" className="btn btn--small" onClick={() => setNaming(true)}><Icon name="add" />New</button>
        </>
      )}>
      {rows.length === 0 && <p className="empty">No scenarios yet. Make one from the plan as it stands.</p>}
      <div className="pl-scns">
        {rows.map(({ s, independent, short, until, worth, at }, n) => {
          const on = s.id === active?.id;
          return (
            <div key={s.id} className={cx('pl-scn', on && 'pl-scn--on')} style={{ '--n': n } as CSSProperties}
              onPointerEnter={() => { if (!on) setGhost(s.id); }} onPointerLeave={() => setGhost(null)}>
              <button type="button" className="pl-scn__main" aria-pressed={on} onClick={() => { setGhost(null); switchScenario(s.id); }}
                title={on ? 'The scenario the whole app is showing' : `Show ${s.name} everywhere in the app`}>
                <span className="pl-scn__head">
                  <strong className="pl-scn__name truncate">{s.name}</strong>
                  {s.plan && <Pill>Own setup</Pill>}
                </span>
                <span className="pl-scn__sum tiny truncate">{scenarioSummary(s)}</span>
                <span className="pl-scn__track" aria-hidden="true">
                  <span className="pl-scn__run" style={{ '--to': independent !== undefined ? share(independent) : 1 } as CSSProperties} />
                  {short !== undefined && <span className="pl-scn__short" style={{ left: `${share(short) * 100}%`, width: `${Math.max(0.012, share((until ?? short) + 1) - share(short)) * 100}%` }} />}
                </span>
                <span className="pl-scn__out small num">
                  <span><strong>{independent ?? 'Not reached'}</strong>{independent !== undefined ? ' independent' : ''}{short !== undefined ? `, short from ${short}` : ''}</span>
                  <span>{compact(worth)} by {at}</span>
                </span>
              </button>
              <button type="button" className="iconbtn pl-scn__edit" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`} title={`Edit ${s.name}`}><Icon name="edit" /></button>
            </div>
          );
        })}
      </div>
      <SetupNote />
      {editing && <ScenarioEditor scenario={editing} onClose={() => setEditing(null)} />}
      {naming && <NewScenario onClose={() => setNaming(false)} />}
    </Panel>
  );
}

/** Says what Plan edits change right now, and offers to give the scenario its own setup. */
export function SetupNote() {
  const data = useLedger((s) => s.data);
  const active = data.activeScenario;
  if (!active) return null;
  if (active.plan) {
    return (
      <p className="pl-setup small"><strong>Editing {active.name}.</strong></p>
    );
  }
  const changes = adjustments(active);
  return (
    <div className="pl-setup small">
      <p><strong>{active.name}</strong> follows your real plan{changes ? `, with ${changes}` : ''}.</p>
      {active.id !== data.scenarios[0]?.id && (
        <div><button type="button" className="btn btn--small" onClick={() => giveOwnSetup(active)}><Icon name="content_copy" />Give {active.name} its own setup</button></div>
      )}
    </div>
  );
}

interface ScenarioFields {
  name: string;
  incomePct: number | undefined;
  spendPct: number | undefined;
  /** The return a year the scenario sets for each account type; a type left blank keeps each account's own. */
  returns: Record<string, number | undefined>;
  notes: string;
  plan: ScenarioPlan | undefined;
}

export function ScenarioEditor({ scenario, onClose }: { scenario: Scenario; onClose: () => void }) {
  const data = useLedger((s) => s.data);
  const save = useLedger((s) => s.save);
  const [f, set] = useFields<ScenarioFields>(() => ({
    name: scenario.name, incomePct: scenario.incomePct, spendPct: scenario.spendPct, returns: returnsOf(scenario), notes: scenario.notes, plan: scenario.plan,
  }));
  const kinds = heldKinds(data);
  const active = data.activeScenario?.id === scenario.id;
  const problem = !f.name.trim() ? 'Give it a name.' : undefined;
  const build = (): Scenario => scenario.copy({
    name: f.name.trim(), incomePct: f.incomePct ?? 0, spendPct: f.spendPct ?? 0, ...returnsInit(f.returns), notes: f.notes, plan: f.plan,
  });
  const dropped = scenario.plan !== undefined && f.plan === undefined;
  return (
    <Dialog open onClose={onClose} title={scenario.name} wide detail={active ? 'The scenario the whole app is showing.' : undefined}
      footer={(
        <Actions onCancel={onClose} onSave={() => { save(build()); onClose(); }} saveLabel="Save changes" disabled={!!problem}
          danger={(
            <>
              {data.scenarios.length > 1 && <ConfirmButton label="Delete" confirm="Delete this scenario for good?" onConfirm={() => { deleteScenario(scenario); onClose(); }} />}
              {!active && (
                <button type="button" className="btn btn--quiet" disabled={!!problem} onClick={() => { save(build()); switchScenario(scenario.id); onClose(); }}>
                  <Icon name="check_circle" />Save and use it
                </button>
              )}
            </>
          )} />
      )}>
      <Field label="Name"><TextInput value={f.name} onChange={(name) => set({ name })} /></Field>
      <Fields>
        <Field label="Income change"><PercentInput value={f.incomePct} onChange={(incomePct) => set({ incomePct })} /></Field>
        <Field label="Spending change"><PercentInput value={f.spendPct} onChange={(spendPct) => set({ spendPct })} /></Field>
      </Fields>
      {kinds.length > 0 && (
        <>
          <Heading detail="a year">Returns by account type</Heading>
          <Fields>
            {kinds.map((kind) => (
              <Field key={kind} label={AccountKind.label(kind)}><PercentInput value={f.returns[kind]} onChange={(rate) => set({ returns: { ...f.returns, [kind]: rate } })} /></Field>
            ))}
          </Fields>
        </>
      )}

      <Heading detail={f.plan ? 'its own' : 'follows the real plan'}>Setup</Heading>
      {f.plan ? (
        <div><ConfirmButton icon="link" label="Follow the real plan again" confirm="Drop its own setup when you save?" onConfirm={() => set({ plan: undefined })} /></div>
      ) : (
        <div>
          <button type="button" className="btn btn--small" onClick={() => set({ plan: scenario.plan ?? ScenarioPlan.copying(data.applying(scenario)) })}>
            <Icon name={dropped ? 'undo' : 'content_copy'} />{dropped ? 'Keep its own setup' : 'Give it its own setup'}
          </button>
        </div>
      )}
      <Field label="Notes"><TextArea value={f.notes} onChange={(notes) => set({ notes })} placeholder="What this scenario assumes" rows={4} /></Field>
      <Problem>{problem}</Problem>
    </Dialog>
  );
}

export function NewScenario({ onClose }: { onClose: () => void }) {
  const source = useLedger((s) => s.data.activeScenario);
  const [name, setName] = useState('');
  const create = () => {
    newScenarioFromCurrentPlan(name.trim() || 'New scenario');
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title="New scenario"
      detail={`It starts as a copy of ${source ? `what ${source.name} shows now` : 'the plan as it stands'}.`}
      footer={<Actions onCancel={onClose} onSave={create} saveLabel="Create scenario" />}>
      <form onSubmit={(e) => { e.preventDefault(); create(); }}>
        <Field label="Name"><TextInput value={name} onChange={setName} autoFocus placeholder="Move to Austin" /></Field>
      </form>
    </Dialog>
  );
}
