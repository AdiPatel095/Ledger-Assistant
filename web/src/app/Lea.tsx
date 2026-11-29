import { useCallback, useEffect, useLayoutEffect, useRef, useState } from '@ledger/view';
import { duration, lea, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, signature, toUpload, type LeaJob, type LeaUpload } from '../data/lea.ts';
import { cx, Icon } from '../ui/kit.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import './lea.css.js';

/** A message sent from this screen that the server hasn't finished (or accepted) yet. */
interface Pending {
  key: string;
  text: string;
  files: string[];
  sentAt: number;
  job?: LeaJob;
  error?: string;
  resend?: () => void;
}

const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');

/**
 * The conversation with LEA: every request and answer, newest at the bottom. Type, attach or talk; LEA
 * makes the changes on the Mac and the app picks them up.
 */
export function Lea({ context, onClose, onChanged }: {
  /** Where you are in the app, sent with each request. */
  context: string;
  onClose?: () => void;
  /** LEA finished a request: the caller refreshes its data. */
  onChanged?: () => void;
}) {
  const [history, setHistory] = useState<LeaJob[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [problem, setProblem] = useState<string>();
  const [recording, setRecording] = useState<{ recorder: MediaRecorder; started: number }>();
  const [, tick] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const seen = useRef('');
  const finished = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const fresh = await lea.history();
      // Polled every few seconds: only touch the screen when something in it changed.
      const sig = signature(fresh);
      if (sig !== seen.current) {
        seen.current = sig;
        setHistory(fresh);
        const done = fresh.filter((j) => j.status !== 'running').map((j) => j.id);
        if (done.some((id) => !finished.current.has(id)) && finished.current.size > 0) onChanged?.();
        finished.current = new Set(done);
        setPending((p) => p.filter((m) => m.error || !m.job || !finished.current.has(m.job.id)));
      }
      setProblem(undefined);
    } catch (error) {
      setProblem(`Can't load the conversation. ${(error as Error).message}`);
    }
  }, [onChanged]);

  const busy = history.some((j) => j.status === 'running') || pending.some((p) => !p.error);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const loop = async () => {
      await load();
      if (alive) timer = window.setTimeout(loop, busy ? 2000 : 15000);
    };
    loop();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load, busy]);

  // A clock for "Working 12s" while something is running.
  useEffect(() => {
    if (!busy && !recording) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [busy, recording]);

  useLayoutEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [history, pending.length]);

  const known = new Set(history.map((j) => j.id));
  const waiting = pending.filter((p) => !p.job || !known.has(p.job.id));

  function track(text: string, names: string[], run: () => Promise<LeaJob>) {
    const key = crypto.randomUUID();
    const update = (change: Partial<Pending>) => setPending((p) => p.map((m) => (m.key === key ? { ...m, ...change } : m)));
    const attempt = () => {
      update({ error: undefined });
      run().then((job) => { update({ job, text: job.text || text }); load(); }, (error: Error) => update({ error: error.message, resend: attempt }));
    };
    setPending((p) => [...p, { key, text, files: names, sentAt: Date.now() }]);
    attempt();
  }

  async function send() {
    const text = draft.trim();
    if (!text && !files.length) return;
    let uploads: LeaUpload[];
    try {
      uploads = await Promise.all(files.map(toUpload));
    } catch {
      setProblem("Couldn't read one of the files.");
      return;
    }
    setDraft('');
    setFiles([]);
    track(text, uploads.map((u) => u.name), () => lea.ask(text, context, uploads));
  }

  function attach(list: FileList | null) {
    if (!list) return;
    const next = [...files, ...Array.from(list)].slice(0, MAX_ATTACHMENTS);
    if (next.reduce((n, f) => n + f.size, 0) > MAX_ATTACHMENT_BYTES) {
      setProblem(`Attach up to ${MAX_ATTACHMENTS} files totaling 5 MB or less.`);
      return;
    }
    setProblem(undefined);
    setFiles(next);
  }

  async function startRecording() {
    setProblem(undefined);
    if (!navigator.mediaDevices?.getUserMedia) {
      setProblem('This browser only gives the microphone to secure pages. Open Ledger at localhost on the Mac or over HTTPS, or type instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const audio = new Blob(chunks, { type: recorder.mimeType || 'audio/mp4' });
        if ((recorder as MediaRecorder & { cancelled?: boolean }).cancelled) return;
        if (audio.size < 2000) {
          setProblem("I didn't catch anything. Try the microphone again.");
          return;
        }
        track('', [], () => lea.askAudio(audio, context));
      };
      recorder.start();
      setRecording({ recorder, started: Date.now() });
    } catch {
      setProblem('Allow the microphone for this page, or type instead.');
    }
  }

  function stopRecording(cancel: boolean) {
    if (!recording) return;
    (recording.recorder as MediaRecorder & { cancelled?: boolean }).cancelled = cancel;
    recording.recorder.stop();
    setRecording(undefined);
  }

  async function newConversation() {
    try {
      await lea.reset();
      await load();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  const canSend = draft.trim().length > 0 || files.length > 0;

  return (
    <section className="lea" aria-label="LEA">
      <header className="lea__head">
        <h2 className="title">LEA</h2>
        <span className="spacer" />
        <button type="button" className="iconbtn" onClick={newConversation} title="New conversation" aria-label="New conversation">
          <Icon name="edit_square" />
        </button>
        {onClose && (
          <button type="button" className="iconbtn lea__close" onClick={onClose} aria-label="Close LEA">
            <Icon name="close" />
          </button>
        )}
      </header>
      <div className="lea__scroll">
        {problem && <p className="lea__problem neg small">{problem}</p>}
        {!history.length && !waiting.length && !problem && (
          <div className="lea__empty">
            <Icon name="auto_awesome" fill className="lea__spark" />
            <p className="title">Ask LEA</p>
          </div>
        )}
        {history.map((job) => job.kind === 'reset'
          ? <div key={job.id} className="lea__divider tiny muted"><span>New conversation{job.createdAt ? `, ${new Date(job.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}</span></div>
          : <Exchange key={job.id} text={job.text} files={job.attachments?.map((a) => a.name) ?? []} at={job.createdAt} job={job} onRetry={() => track(job.text, [], () => lea.retry(job.id, context))} />)}
        {waiting.map((p) => (
          <Exchange key={p.key} text={p.text} files={p.files} at={new Date(p.sentAt).toISOString()} job={p.job} error={p.error}
            onRetry={p.resend && (() => { setPending((all) => all.filter((m) => m.key !== p.key)); p.resend?.(); })} sending />
        ))}
        <div ref={end} />
      </div>
      <form className="lea__composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        {files.length > 0 && (
          <ul className="lea__files">
            {files.map((f, i) => (
              <li key={i} className="lea__file small">
                <Icon name={f.type.startsWith('image/') ? 'image' : 'description'} />
                <span className="truncate">{f.name}</span>
                <button type="button" className="iconbtn" onClick={() => setFiles(files.filter((_, n) => n !== i))} aria-label={`Remove ${f.name}`}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {recording ? (
          <div className="lea__bar">
            <button type="button" className="iconbtn" onClick={() => stopRecording(true)} aria-label="Cancel recording"><Icon name="close" /></button>
            <span className="lea__listening"><span className="lea__pulse" />Listening, {duration((Date.now() - recording.started) / 1000)}. Pauses are fine.</span>
            <button type="button" className="lea__send lea__send--rec" onClick={() => stopRecording(false)} aria-label="Send recording"><Icon name="arrow_upward" /></button>
          </div>
        ) : (
          <div className="lea__bar">
            <button type="button" className="iconbtn" onClick={() => picker.current?.click()} aria-label="Attach photos or documents" disabled={files.length >= MAX_ATTACHMENTS}>
              <Icon name="add" />
            </button>
            <input ref={picker} type="file" hidden multiple accept="image/*,.pdf,.txt,.csv,.tsv,.docx,.xlsx" onChange={(e) => { attach(e.target.files); e.target.value = ''; }} />
            <textarea
              className="lea__input"
              rows={1}
              placeholder="Ask anything"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
              aria-label="Message LEA"
            />
            {canSend
              ? <button type="submit" className="lea__send" aria-label="Send"><Icon name="arrow_upward" /></button>
              : <button type="button" className="iconbtn" onClick={startRecording} aria-label="Talk to LEA"><Icon name="mic" /></button>}
          </div>
        )}
      </form>
    </section>
  );
}

function Exchange({ text, files, at, job, error, onRetry, sending }: {
  text: string;
  files: string[];
  at?: string;
  job?: LeaJob;
  error?: string;
  onRetry?: () => void;
  sending?: boolean;
}) {
  const started = at ? new Date(at).getTime() : undefined;
  const worked = job?.createdAt && job.finishedAt ? (new Date(job.finishedAt).getTime() - new Date(job.createdAt).getTime()) / 1000 : undefined;
  const meta = [worked && worked >= 1 ? `Worked for ${duration(worked)}` : '', time(job?.finishedAt), job?.applied ? `${job.applied} change${job.applied === 1 ? '' : 's'} made` : ''].filter(Boolean);
  return (
    <div className="lea__exchange">
      <div className="lea__you">
        <div className="lea__bubble">
          {text || (files.length ? 'Attached files' : 'Transcribing…')}
          {files.map((name) => <div key={name} className="lea__attached tiny muted"><Icon name="attach_file" />{name}</div>)}
        </div>
        {at && <div className="tiny faint">{time(at)}</div>}
      </div>
      {error || job?.status === 'failed' ? (
        <div className="lea__failed">
          <p className="neg small"><Icon name="warning" fill /> {error ?? job?.error ?? "LEA couldn't do that."}</p>
          {onRetry && <button type="button" className="btn btn--small" onClick={onRetry}>Try again</button>}
        </div>
      ) : job && job.status === 'done' ? (
        <div className="lea__reply">
          <Markdown text={job.say ?? 'Done.'} breaks />
          {meta.length > 0 && <div className="tiny faint">{meta.join(', ')}</div>}
        </div>
      ) : (
        <div className={cx('lea__working small muted')}>
          <span className="spinner" />
          {sending && !job ? 'Sending…' : `Working${started ? `, ${duration((Date.now() - started) / 1000)}` : '…'}`}
        </div>
      )}
    </div>
  );
}
