import { Component, lazy, Suspense, useEffect, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from '@ledger/view';
import { setToken } from '../data/api.ts';
import { startSync, syncLabel, useLedger } from '../data/store.ts';
import { Icon, Panel } from '../ui/kit.tsx';
import * as laptop from '../laptop/index.ts';
import * as phone from '../phone/index.ts';
import { Frame } from './App.tsx';
import { useForm } from './form.ts';
import { Lea } from './Lea.tsx';
import { SECTION_INFO, useRoute, type Section } from './router.ts';
import { useShell } from './shell.ts';

/** Every area is its own module, loaded when it's first opened; a fault in one can't take the others down. */
const AREAS: Record<Section, LazyExoticComponent<ComponentType>> = {
  overview: lazy(() => import('./overview/Overview.tsx').then((m) => ({ default: m.Overview }))),
  spending: lazy(() => import('./spending/Spending.tsx')),
  budget: lazy(() => import('./budget/Budget.tsx')),
  review: lazy(() => import('./review/Review.tsx')),
  credits: lazy(() => import('./credits/Credits.tsx')),
  plan: lazy(() => import('./plan/Plan.tsx')),
  accounts: lazy(() => import('./accounts/Accounts.tsx')),
  income: lazy(() => import('./income/Income.tsx')),
  events: lazy(() => import('./events/Events.tsx')),
  goals: lazy(() => import('./goals/Goals.tsx')),
  investments: lazy(() => import('./investments/Investments.tsx')),
  settings: lazy(() => import('./settings/Settings.tsx')),
};

/** The app: the frame, the area the address names, and LEA beside it. */
export function Root() {
  const { section } = useRoute();
  const { leaOpen, toggleLea } = useShell();
  const form = useForm((s) => s.form);
  const status = useLedger((s) => s.status);
  const ready = useLedger((s) => s.ready);
  const sync = useLedger((s) => s.sync);
  const scenario = useLedger((s) => s.data.activeScenario);
  const review = useLedger((s) => s.data.transactions.reduce((n, t) => n + (t.needsReview ? 1 : 0), 0));
  const [, tick] = useState(0);

  useEffect(() => startSync(), []);
  // "Synced 3 min ago" moves on by itself.
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  if (status.kind === 'signedOut') return <SignIn onDone={() => void sync()} />;

  const context = `${SECTION_INFO[section].title}; active scenario ${scenario?.name ?? 'none'}${scenario?.plan ? ' (has its own setup)' : ''}`;
  const lea = (onClose?: () => void) => <Lea context={context} onClose={onClose} onChanged={() => void sync()} />;
  // Each design has its own frame and areas; what one hasn't built yet is shown in its desk version.
  const design = form === 'laptop' ? laptop : form === 'phone' ? phone : undefined;
  const Area = design?.areas[section] ?? AREAS[section];
  const Shell = design?.frame ?? Frame;
  return (
    <>
      <Shell review={review} sync={syncLabel(status)} scenario={ready ? scenario?.name : undefined} dock={lea()} lea={lea}>
        {!ready ? <Waiting failed={status.kind === 'failed' ? status.message : undefined} onRetry={() => void sync()} /> : (
          <AreaBoundary key={section}>
            <Suspense fallback={<Waiting />}><Area /></Suspense>
          </AreaBoundary>
        )}
      </Shell>
      {/* The desk frame on a narrow window shows LEA as a sheet; a design with its own frame places LEA itself. */}
      {!design?.frame && leaOpen && <div className="lea-sheet lea-sheet--phone">{lea(toggleLea)}</div>}
    </>
  );
}

/** Catches a fault inside one area and says so, instead of blanking the app. */
class AreaBoundary extends Component<{ children: ReactNode }, { problem?: string }> {
  state: { problem?: string } = {};

  static getDerivedStateFromError(error: unknown): { problem: string } {
    return { problem: error instanceof Error ? error.message : String(error) };
  }

  render(): ReactNode {
    if (this.state.problem === undefined) return this.props.children;
    return (
      <div className="band band--fill">
        <Panel title="This area hit a problem">
          <p className="neg" style={{ overflowWrap: 'anywhere' }}><Icon name="warning" fill /> {this.state.problem}</p>
          <div><button type="button" className="btn" onClick={() => this.setState({ problem: undefined })}>Try again</button></div>
        </Panel>
      </div>
    );
  }
}

function Waiting({ failed, onRetry }: { failed?: string; onRetry?: () => void }) {
  return (
    <div className="band band--fill">
      <Panel>
        {failed ? (
          <>
            <p className="neg"><Icon name="warning" fill /> {failed}</p>
            {onRetry && <div><button type="button" className="btn" onClick={onRetry}>Try again</button></div>}
          </>
        ) : (
          <p className="muted" style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}><span className="spinner" /> Loading</p>
        )}
      </Panel>
    </div>
  );
}

/** The server didn't accept this browser: ask for the access token once. */
function SignIn({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState('');
  return (
    <div className="signin">
      <form className="signin__card" onSubmit={(e) => { e.preventDefault(); setToken(value); onDone(); }}>
        <h1 className="display" style={{ fontSize: '2rem' }}>Ledger</h1>
        <p className="muted">This browser isn't connected to your Ledger server yet. On the Mac, run <code>npm run pair</code> in <code>server</code> and paste the access token it prints.</p>
        <label className="field">
          <span className="label">Access token</span>
          <input className="input" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        </label>
        <div><button type="submit" className="btn btn--primary" disabled={!value.trim()}>Connect</button></div>
      </form>
    </div>
  );
}
