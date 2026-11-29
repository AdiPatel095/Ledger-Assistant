// LEA: the assistant that makes changes for you. Requests are jobs on the server; the conversation's
// history lives there too, so every device sees the same thread.

import { api } from './api.ts';

export interface LeaAttachment {
  name: string;
  contentType: string;
  size: number;
}

export interface LeaJob {
  id: string;
  text: string;
  status: 'running' | 'done' | 'failed';
  /** What LEA did, in a sentence (or a question back). */
  say?: string;
  applied?: number;
  error?: string;
  threadId?: string;
  attachments?: LeaAttachment[];
  createdAt?: string;
  finishedAt?: string;
  /** "reset" marks where a new conversation started. */
  kind?: string;
}

/** A file going up with a typed request; `data` is base64. */
export interface LeaUpload {
  name: string;
  contentType: string;
  data: string;
}

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const lea = {
  async history(limit = 100): Promise<LeaJob[]> {
    // The server lists the newest first; a conversation reads oldest first.
    return (await api<{ jobs: LeaJob[] }>('GET', `/api/lea?limit=${limit}`)).jobs.reverse();
  },
  ask(text: string, context: string, attachments: LeaUpload[] = []): Promise<LeaJob> {
    return api<LeaJob>('POST', '/api/lea', { text, context, attachments });
  },
  /** A spoken request: the Mac transcribes it, then starts the job. */
  askAudio(audio: Blob, context: string): Promise<LeaJob> {
    const type = audio.type.split(';')[0] || 'audio/mp4';
    return api<LeaJob>('POST', `/api/lea/audio?context=${encodeURIComponent(context)}`, undefined, { raw: audio, contentType: type });
  },
  retry(id: string, context: string): Promise<LeaJob> {
    return api<LeaJob>('POST', `/api/lea/${encodeURIComponent(id)}/retry`, { context });
  },
  job(id: string): Promise<LeaJob> {
    return api<LeaJob>('GET', `/api/lea/${encodeURIComponent(id)}`);
  },
  reset(): Promise<unknown> {
    return api('POST', '/api/lea/reset', {});
  },
};

/** What a history shows, cheaply: enough to tell whether the transcript needs redrawing. */
export function signature(jobs: LeaJob[]): string {
  return jobs.map((j) => `${j.id}|${j.status}|${j.say?.length ?? -1}|${j.error?.length ?? -1}|${j.applied ?? -1}`).join('\n');
}

export async function toUpload(file: File): Promise<LeaUpload> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const byName: Record<string, string> = { txt: 'text/plain', csv: 'text/csv', tsv: 'text/tab-separated-values' };
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return { name: file.name, contentType: byName[extension] ?? (file.type || 'application/octet-stream'), data: btoa(binary) };
}

/** "5m 42s", "1h 3m", "8s" */
export function duration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total >= 3600) return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`;
  if (total >= 60) return `${Math.floor(total / 60)}m ${total % 60}s`;
  return `${total}s`;
}
