import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { useForm, type Form } from '../../app/form.ts';
import { ADDRESSES, APPEARANCES, automaticScale, connection, eraseBrowser, exportEverything, recordCounts } from '../../app/settings/model.ts';
import { clock } from '../../app/settings/time.ts';
import { useShell } from '../../app/shell.ts';
import { DRY, setToken } from '../../data/api.ts';
import { syncLabel, useLedger } from '../../data/store.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Confirm, Deck, Fact, Facts, Head, Line, Seg } from '../kit.tsx';
import { HouseholdForm } from '../../app/settings/Household.tsx';
import { Banks } from './Banks.tsx';
import './settings.css.js';

const whole = (n: number): string => Math.round(n).toLocaleString('en-US');

/**
 * Settings in the hand: calm. The head counts what this phone holds in step with the Mac; under it the
 * line between the two (a block runs along it and back on every sync), how Ledger looks here, the banks,
 * what this browser keeps, and the addresses for other devices. What can't be undone asks once more first.
 */
export default function Settings() {
  const status = useLedger((s) => s.status);
  const data = useLedger((s) => s.data);
  const label = syncLabel(status);
  const counts = recordCounts(data);
  const total = counts.reduce((n, [, count]) => n + count, 0);
  const through = connection(location.host);
  return (
    <>
      <section className="ph-set stage" aria-label="Sync">
      <Head title="Settings"
        figure={{ value: total, format: whole, word: 'records', tone: label.tone === 'bad' ? 'neg' : undefined }}
        caption={`records in step with the Ledger server on ${through}`}
        note={<span className={cx(label.tone === 'bad' && 'neg')} role="status">{label.text}{status.kind === 'synced' ? `, at ${clock(status.at)}` : ''}</span>}>
        <Facts>
          {counts.slice(0, 3).map(([name, count]) => <Fact key={name} label={name[0].toUpperCase() + name.slice(1)} value={whole(count)} />)}
        </Facts>
      </Head>
      <Wire through={through} />
      </section>
      <Deck title="Household"><HouseholdForm /></Deck>
      <Look />
      <Banks />
      <Browser />
      <Devices />
    </>
  );
}

/** The line between this phone and the server: pressing "Sync now" sends a block along it, and one comes back. */
function Wire({ through }: { through: string }) {
  const status = useLedger((s) => s.status);
  const sync = useLedger((s) => s.sync);
  const [running, setRunning] = useState(0);
  // The trip takes its full time even when the sync itself takes a few milliseconds.
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setRunning(0), 1500);
    return () => clearTimeout(timer);
  }, [running]);
  const busy = running > 0 || status.kind === 'syncing';
  return (
    <Deck stage className="ph-set__sync">
      <div className={cx('ph-wire', busy && 'ph-wire--busy')} key={running}>
        <span className="ph-wire__end"><Icon name="smartphone" fill /><span><strong>This phone</strong>{DRY && <span className="label">reads, never sends</span>}</span></span>
        <span className="ph-wire__line" aria-hidden="true"><span className="ph-wire__pulse" /><span className="ph-wire__pulse ph-wire__pulse--back" /></span>
        <span className="ph-wire__end ph-wire__end--far"><span><strong>Ledger server</strong><span className="label truncate">{through === 'this Mac' ? 'on this Mac' : `through ${through}`}</span></span><Icon name="dns" fill /></span>
      </div>
      <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" onClick={() => { setRunning((n) => n + 1); void sync(); }}>
        <Icon name="sync" className={cx(busy && 'ph-set__spin')} />Sync now
      </button>
    </Deck>
  );
}

/** A screen in miniature, in one appearance: the head with its figure, two decks. */
function Mini({ scheme }: { scheme: 'light' | 'dark' }) {
  return (
    <span className="ph-mini" style={{ colorScheme: scheme }}>
      <span className="ph-mini__head"><span className="ph-mini__figure" /><span className="ph-mini__bar" /></span>
      <span className="ph-mini__deck"><span className="ph-mini__row" /><span className="ph-mini__row ph-mini__row--short" /></span>
      <span className="ph-mini__deck ph-mini__deck--2"><span className="ph-mini__row ph-mini__row--short" /></span>
    </span>
  );
}

/** How Ledger looks here: the appearance (three screens in miniature), the text size, and the design. */
function Look() {
  const { appearance, setAppearance, textScale, setTextScale } = useShell();
  const { form, choice, choose } = useForm();
  const names: Record<Form, string> = { desk: '4K', laptop: 'Laptop', phone: 'Phone' };
  return (
    <Deck title="Appearance">
      <div className="ph-looks" role="group" aria-label="Appearance">
        {APPEARANCES.map((a) => (
          <button key={a.value} type="button" className="ph-looks__item" aria-pressed={appearance === a.value} onClick={() => setAppearance(a.value)}>
            <span className="ph-looks__pages">{a.value === 'system' ? <><Mini scheme="light" /><Mini scheme="dark" /></> : <Mini scheme={a.value} />}</span>
            <span className="ph-looks__label">{a.label}</span>
          </button>
        ))}
      </div>
      <TextSize scale={textScale} onScale={setTextScale} />
      <div className="ph-set__field">
        <span className="ph-size__head"><span className="label">Design</span><span className="small muted">{names[form]} in use</span></span>
        <Seg label="Design" value={choice ?? 'auto'} onChange={(v) => choose(v === 'auto' ? null : (v as Form))}
          options={[{ value: 'auto', label: 'Fit' }, { value: 'desk', label: names.desk }, { value: 'laptop', label: names.laptop }, { value: 'phone', label: names.phone }]} />
      </div>
    </Deck>
  );
}

/**
 * The sizes the phone takes text at. Past 115% the heads (four figures across), the bar's keys and the first screens stop holding, so the
 * frame keeps to this range whatever is stored (`font-size` under `:root[data-form='phone']` in phone.css).
 */
const MIN_TEXT = 0.85, MAX_TEXT = 1.15;

/**
 * Text size as a slider under the thumb. While it's dragged only the figure and the sample line resize
 * (so the screen, and the slider under the thumb, hold still); letting go applies the size to everything.
 */
function TextSize({ scale, onScale }: { scale: number; onScale: (scale: number) => void }) {
  const applied = Math.min(MAX_TEXT, Math.max(MIN_TEXT, scale > 0 ? scale : automaticScale()));
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? applied;
  const dragging = useRef(false);
  const commit = () => {
    dragging.current = false;
    if (draft !== null && Math.abs(draft - applied) > 0.001) onScale(draft);
    setDraft(null);
  };
  const part = (value - MIN_TEXT) / (MAX_TEXT - MIN_TEXT);
  return (
    <div className="ph-size">
      <div className="ph-size__head">
        <span className="label">Text size</span>
        <span className="figure ph-size__value" style={{ transform: `scale(${(value / applied).toFixed(3)})` }}>{Math.round(value * 100)}%</span>
      </div>
      <div className="ph-size__sample" aria-hidden="true">
        <span style={{ transform: `scale(${(value / applied).toFixed(3)})` }}>Groceries <strong className="num">$412.50</strong> of $600</span>
      </div>
      <div className="ph-size__slider" style={{ '--part': part.toFixed(4) } as CSSProperties}>
        <span className="ph-size__track" aria-hidden="true"><span className="ph-size__fill" /></span>
        <span className="ph-size__thumb" aria-hidden="true" />
        <input type="range" min={MIN_TEXT} max={MAX_TEXT} step={0.05} value={value} aria-label="Text size" aria-valuetext={`${Math.round(value * 100)}%`}
          onChange={(e) => { const next = Number(e.target.value); if (dragging.current) setDraft(next); else { setDraft(null); onScale(next); } }}
          onPointerDown={() => { dragging.current = true; }} onPointerUp={commit} onPointerCancel={commit} onBlur={commit} />
      </div>
      <button type="button" className="ph-chip ph-size__auto" aria-pressed={scale === 0} onClick={() => onScale(scale === 0 ? applied : 0)}>
        <Icon name={scale === 0 ? 'check_box' : 'check_box_outline_blank'} fill={scale === 0} />Let the window decide
      </button>
    </div>
  );
}

/** What this browser keeps: the export, the sign-in, and everything it remembers. */
function Browser() {
  const sync = useLedger((s) => s.sync);
  const [exported, setExported] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const exportAll = async () => {
    setBusy(true);
    setExported(null);
    setExported(await exportEverything());
    setBusy(false);
  };
  // The Ledger app's web view offers this handler; a browser doesn't.
  const native = (window as { webkit?: { messageHandlers?: { ledger?: { postMessage: (message: unknown) => void } } } }).webkit?.messageHandlers?.ledger;
  let result: ReactNode = null;
  if (exported) result = <p className={cx('small ph-set__result', exported.bad ? 'neg' : 'pos')}><Icon name={exported.bad ? 'warning' : 'check_circle'} fill /> {exported.text}</p>;
  return (
    <Deck title="This phone">
      <div className="ph-set__actions">
        <button type="button" className="ph-btn" onClick={() => void exportAll()} disabled={busy}><Icon name={busy ? 'hourglass_top' : 'download'} />Export everything</button>
        {result}
        <button type="button" className="ph-btn" onClick={() => { setToken(null); void sync(); }}><Icon name="logout" />Sign this phone out</button>
        {/* Inside the Ledger app: back to its built-in screens ("Use the new design" in their Settings returns here). */}
        {native && <button type="button" className="ph-btn" onClick={() => native.postMessage({ action: 'native' })}><Icon name="phone_iphone" />Use the built-in screens</button>}
        <Confirm label="Erase Ledger from this phone" confirm="Erase it from this phone for good?" icon="delete_forever" onConfirm={eraseBrowser} />
      </div>
      <div>
        <Line label="Connected through" sub={location.host} value={connection(location.host)} />
      </div>
    </Deck>
  );
}

/** The addresses Ledger opens at on other devices; a press copies one. */
function Devices() {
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
    <Deck title="On another device">
      <div>
        {ADDRESSES.map((a) => (
          <button key={a.address} type="button" className="ph-line ph-set__address" onClick={() => copy(a.address)}>
            <span className="ph-line__label">
              <span className="label">{a.where}</span>
              <span className="ph-set__url truncate">{a.address}</span>
            </span>
            <span className={cx('ph-set__copy', copied === a.address && 'ph-set__copy--done')}><Icon name={copied === a.address ? 'check' : 'content_copy'} />{copied === a.address ? 'Copied' : 'Copy'}</span>
          </button>
        ))}
      </div>
    </Deck>
  );
}
