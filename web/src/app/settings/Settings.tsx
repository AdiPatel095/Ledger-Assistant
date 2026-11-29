import { useEffect, useRef, useState, type CSSProperties } from '@ledger/view';
import { DRY, setToken } from '../../data/api.ts';
import { syncLabel, useLedger } from '../../data/store.ts';
import { ConfirmButton, Toggle } from '../../ui/forms.tsx';
import { plural } from '../../ui/format.ts';
import { cx, Icon, Panel, Segmented } from '../../ui/kit.tsx';
import { useForm, type Form } from '../form.ts';
import { useShell, type Appearance } from '../shell.ts';
import { Banks } from './Banks.tsx';
import { HouseholdForm } from './Household.tsx';
import { ADDRESSES, APPEARANCES, automaticScale, connection, eraseBrowser, exportEverything, MAX_SIZE, MIN_SIZE, recordCounts } from './model.ts';
import { clock } from './time.ts';
import './settings.css.js';

/**
 * Settings: a slim stage with the line between this browser and the server (a pulse runs along it on
 * every sync), then the household, how Ledger looks here, sync and data, the banks, and how to open Ledger elsewhere.
 */
export default function Settings() {
  return (
    <div className="st">
      <SyncStage />
      <div className="band band--fill st__band" style={{ '--cols': 'minmax(0, 0.9fr) minmax(0, 1fr) minmax(0, 0.9fr) minmax(0, 1.3fr) minmax(0, 0.95fr)', '--min': '36rem' } as CSSProperties}>
        <Panel title="Household" scroll><HouseholdForm /></Panel>
        <AppearancePanel />
        <DataPanel />
        <Banks />
        <DevicesPanel />
      </div>
    </div>
  );
}

function SyncStage() {
  const status = useLedger((s) => s.status);
  const sync = useLedger((s) => s.sync);
  const data = useLedger((s) => s.data);
  const [running, setRunning] = useState(0);
  const label = syncLabel(status);
  // The pulse runs for a full trip even when the sync itself takes a few milliseconds.
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setRunning(0), 1500);
    return () => clearTimeout(timer);
  }, [running]);
  const busy = running > 0 || status.kind === 'syncing';
  const counts = recordCounts(data);
  return (
    <section className="sts stage" aria-label="Sync">
      <div className="sts__aside">
        <h1 className="title sts__name">Settings</h1>
        <div className="sts__lead">
          <div className={cx('figure sts__figure', label.tone === 'bad' && 'neg')} role="status">{label.text}</div>
          <p className="sts__caption">
            {status.kind === 'synced' ? `at ${clock(status.at)}, with the Ledger server on ${connection(location.host)}` : `with the Ledger server on ${connection(location.host)}`}
          </p>
        </div>
      </div>
      <div className="sts__wire">
        <div className={cx('wire', busy && 'wire--busy')} key={running}>
          <span className="wire__end"><Icon name="laptop_mac" fill /><span><strong>This browser</strong>{DRY && <span className="label">dry run: reads, never sends</span>}</span></span>
          <span className="wire__line" aria-hidden="true"><span className="wire__pulse" /><span className="wire__pulse wire__pulse--back" /></span>
          <span className="wire__end wire__end--far"><Icon name="dns" fill /><span><strong>Ledger server</strong><span className="label">on your Mac; holds {counts.filter(([, n]) => n > 0).map(([name, n]) => `${n.toLocaleString('en-US')} ${name}`).join(', ')}</span></span></span>
        </div>
        <div className="sts__actions">
          <button type="button" className="btn btn--primary" onClick={() => { setRunning((n) => n + 1); void sync(); }}>
            <Icon name="sync" className={cx(busy && 'sts__spin')} />Sync now
          </button>
        </div>
      </div>
    </section>
  );
}

const show = (appearance: Appearance) => {
  if (appearance === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = appearance;
};

/** A page in miniature, in one appearance: the bar, the stage with its figure, two fields of ground. */
function MiniPage({ scheme }: { scheme: 'light' | 'dark' }) {
  return (
    <span className="mini" style={{ colorScheme: scheme }}>
      <span className="mini__stage"><span className="mini__figure" /><span className="mini__bar" /></span>
      <span className="mini__ground"><span className="mini__row" /><span className="mini__row mini__row--short" /></span>
      <span className="mini__ground mini__ground--2"><span className="mini__row mini__row--short" /><span className="mini__row" /></span>
    </span>
  );
}

function AppearancePanel() {
  const { appearance, setAppearance, textScale, setTextScale } = useShell();
  const [over, setOver] = useState<Appearance | null>(null);
  // Leaving the panel in any way puts the chosen appearance back.
  useEffect(() => () => show(useShell.getState().appearance), []);
  const preview = (value: Appearance | null) => {
    setOver(value);
    show(value ?? useShell.getState().appearance);
  };
  return (
    <Panel title="Appearance" detail={over && over !== appearance ? `previewing ${over}` : undefined} scroll>
      <div className="looks" role="group" aria-label="Appearance" onPointerLeave={() => preview(null)}>
        {APPEARANCES.map((a) => (
          <button key={a.value} type="button" className={cx('looks__item', appearance === a.value && 'looks__item--on')} aria-pressed={appearance === a.value}
            onPointerEnter={() => preview(a.value)} onFocus={() => preview(a.value)} onBlur={() => preview(null)}
            onClick={() => { setAppearance(a.value); setOver(null); }}>
            <span className="looks__pages">
              {a.value === 'system' ? <><MiniPage scheme="light" /><MiniPage scheme="dark" /></> : <MiniPage scheme={a.value} />}
            </span>
            <span className="looks__label">{a.label}</span>
            <Icon name={appearance === a.value ? 'radio_button_checked' : 'radio_button_unchecked'} fill={appearance === a.value} className="looks__mark" />
          </button>
        ))}
      </div>
      <TextSize scale={textScale} onScale={setTextScale} />
      <Design />
    </Panel>
  );
}

/** Which of the three designs this window uses: the one made for its size, or one picked by hand. */
function Design() {
  const { form, choice, choose } = useForm();
  const names: Record<Form, string> = { desk: '4K', laptop: 'Laptop', phone: 'Phone' };
  return (
    <div className="field">
      <span className="label">Design</span>
      <Segmented label="Design" value={choice ?? 'auto'} onChange={(v) => choose(v === 'auto' ? null : (v as Form))}
        options={[{ value: 'auto', label: `Fit the window (${names[form]})` }, { value: 'desk', label: names.desk }, { value: 'laptop', label: names.laptop }, { value: 'phone', label: names.phone }]} />
    </div>
  );
}

/**
 * Text size as a slider. While it's dragged only the label and the sample line resize (so the page, and
 * the slider under the pointer, hold still); letting go applies the size to everything.
 */
function TextSize({ scale, onScale }: { scale: number; onScale: (scale: number) => void }) {
  const automatic = automaticScale();
  const applied = scale > 0 ? scale : automatic;
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? applied;
  const dragging = useRef(false);
  const commit = () => {
    dragging.current = false;
    if (draft !== null && Math.abs(draft - applied) > 0.001) onScale(draft);
    setDraft(null);
  };
  const part = (value - MIN_SIZE) / (MAX_SIZE - MIN_SIZE);
  return (
    <div className="size">
      <div className="size__head">
        <span className="title size__title">Text size</span>
        <span className="figure size__value" style={{ transform: `scale(${(value / applied).toFixed(3)})` }}>{Math.round(value * 100)}%</span>
      </div>
      <div className="size__sample" aria-hidden="true">
        <span style={{ transform: `scale(${(value / applied).toFixed(3)})` }}>Groceries <strong className="num">$412.50</strong> of $600</span>
      </div>
      <div className="size__slider">
        <span className="size__track" aria-hidden="true"><span className="size__fill" style={{ transform: `scaleX(${part.toFixed(4)})` }} /></span>
        {[1, 1.35, 1.75].map((mark) => <span key={mark} className="size__notch label" style={{ left: `${((mark - MIN_SIZE) / (MAX_SIZE - MIN_SIZE)) * 100}%` }} aria-hidden="true">{Math.round(mark * 100)}</span>)}
        <input type="range" min={MIN_SIZE} max={MAX_SIZE} step={0.05} value={value} aria-label="Text size" aria-valuetext={`${Math.round(value * 100)}%`}
          onChange={(e) => { const next = Number(e.target.value); if (dragging.current) setDraft(next); else { setDraft(null); onScale(next); } }}
          onPointerDown={() => { dragging.current = true; }} onPointerUp={commit} onPointerCancel={commit} onBlur={commit} />
      </div>
      <Toggle value={scale === 0} onChange={(on) => onScale(on ? 0 : applied)} label="Let the window decide"
        hint={`This window is ${window.innerWidth.toLocaleString('en-US')} px wide.`} />
    </div>
  );
}

function DataPanel() {
  const status = useLedger((s) => s.status);
  const sync = useLedger((s) => s.sync);
  const [exported, setExported] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const label = syncLabel(status);

  // Everything the server holds, as one JSON file saved by the browser.
  const exportAll = async () => {
    setBusy(true);
    setExported(null);
    setExported(await exportEverything());
    setBusy(false);
  };
  const erase = eraseBrowser;

  return (
    <Panel title="Sync and data" scroll>
      <dl className="facts2">
        <div><dt className="label">Status</dt><dd className={cx(label.tone === 'bad' && 'neg')}><span className={cx('sync__dot', label.tone === 'busy' && 'sync__dot--busy')} style={{ '--sync': label.tone === 'bad' ? 'var(--flare)' : undefined } as CSSProperties} /> {label.text}</dd></div>
        <div><dt className="label">Connected through</dt><dd>{connection(location.host)} <span className="muted">({location.host})</span></dd></div>
        {status.kind === 'synced' && <div><dt className="label">Last synced</dt><dd className="num">{clock(status.at)}</dd></div>}
      </dl>

      <div className="st__block">
        <h3 className="title st__sub">Export</h3>
        <div><button type="button" className="btn" onClick={() => void exportAll()} disabled={busy}><Icon name={busy ? 'hourglass_top' : 'download'} />Export everything</button></div>
        {exported && <p className={cx('small', exported.bad ? 'neg' : 'pos')}><Icon name={exported.bad ? 'warning' : 'check_circle'} fill /> {exported.text}</p>}
      </div>

      <div className="st__block">
        <h3 className="title st__sub">This browser</h3>
        <div><button type="button" className="btn" onClick={() => { setToken(null); void sync(); }}><Icon name="logout" />Sign this browser out</button></div>
        <div><ConfirmButton label="Erase Ledger from this browser" confirm="Erase it from this browser for good?" onConfirm={erase} icon="delete_forever" /></div>
      </div>
    </Panel>
  );
}

function DevicesPanel() {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (address: string) => {
    void navigator.clipboard?.writeText(address).then(() => setCopied(address), () => setCopied(null));
  };
  return (
    <Panel title="Open Ledger on another device" scroll>
      <div className="addresses">
        {ADDRESSES.map((a) => (
          <button key={a.address} type="button" className="address" onClick={() => copy(a.address)} title="Copy this address">
            <span className="address__text">
              <span className="label">{a.where}</span>
              <span className="address__url truncate">{a.address}</span>
            </span>
            <span className={cx('address__copy', copied === a.address && 'address__copy--done')}><Icon name={copied === a.address ? 'check' : 'content_copy'} />{copied === a.address ? 'Copied' : 'Copy'}</span>
          </button>
        ))}
      </div>
    </Panel>
  );
}
