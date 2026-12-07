// One save protection for both apps (docs/ENGINEERING-STANDARDS.md §3).
//
// - A save that is already on its way is not sent again: a double-click, Enter
//   pressed twice or a second press while a slow station PC answers all share
//   the first request and its answer.
// - Every add (POST) carries an operation key made from what was typed. If the
//   answer never arrives (time-out, lost connection), pressing Save again with
//   the same entry sends the same key, and the server records it once.
//   Once the server answers, the key is dropped, so a real second identical
//   entry later is recorded as a new one.
// - While a save is on its way, a "Saving…" sign shows (Notify.tsx), so nobody
//   presses again because nothing seemed to happen.
// Screens that pass their own key (shift entries, payroll, corrections) keep it.

type Adapter = (config: any) => Promise<any>;

const WRITES = new Set(['post', 'put', 'patch', 'delete']);
// Sign-in, previews and checks are not records; they never get a key.
const NO_KEY = /^\/(auth\/|health\/)|\/preview(\/|$)/;
// Autosaves on open shifts show their own Saved/Synced marker.
const QUIET = /^\/shifts\/\d+\/(readings|collections|opening-readings)$/;

let saving = 0;
const savingListeners = new Set<(count: number) => void>();
function changeSaving(by: number) {
  saving = Math.max(0, saving + by);
  savingListeners.forEach((listener) => listener(saving));
}
export function onSavingChange(listener: (count: number) => void) {
  savingListeners.add(listener);
  listener(saving);
  return () => { savingListeners.delete(listener); };
}

function newKey() {
  const random = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `save:${random}`;
}

function pathOf(url?: string) {
  return String(url || '').split('?')[0].replace(/^https?:\/\/[^/]+/, '').replace(/^\/api(?=\/)/, '');
}

function bodyText(data: unknown): string | null {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string') return data;
  if (typeof FormData !== 'undefined' && data instanceof FormData) return null;
  if (typeof Blob !== 'undefined' && data instanceof Blob) return null;
  try { return JSON.stringify(data); } catch { return null; }
}

function readHeader(headers: any, name: string): string | undefined {
  if (!headers) return undefined;
  const value = typeof headers.get === 'function' ? headers.get(name) : headers[name];
  return value ? String(value) : undefined;
}

function writeHeader(headers: any, name: string, value: string) {
  if (typeof headers.set === 'function') headers.set(name, value);
  else headers[name] = value;
}

export function installRequestGuard(api: any, sendRequest: Adapter) {
  const keys = new Map<string, string>();
  const onTheirWay = new Map<string, Promise<any>>();

  api.interceptors.request.use((config: any) => {
    const method = String(config.method || 'get').toLowerCase();
    if (!WRITES.has(method)) return config;
    const path = pathOf(config.url);
    const body = bodyText(config.data);
    if (body === null) return config; // files: sent as they are
    const entry = `${method} ${path} ${body}`;

    config.headers = config.headers || {};
    if (method === 'post' && !NO_KEY.test(path) && !readHeader(config.headers, 'Idempotency-Key')) {
      if (!keys.has(entry)) keys.set(entry, newKey());
      writeHeader(config.headers, 'Idempotency-Key', keys.get(entry)!);
    }
    const sameRequest = `${entry} ${readHeader(config.headers, 'Idempotency-Key') || ''}`;
    const quiet = QUIET.test(path);

    config.adapter = (ready: any) => {
      const pending = onTheirWay.get(sameRequest);
      if (pending) return pending.then((response) => ({ ...response, config: ready }));
      if (!quiet) changeSaving(1);
      const request = sendRequest(ready)
        .then((response) => { keys.delete(entry); return response; },
          (error) => { if (error?.response) keys.delete(entry); throw error; })
        .finally(() => {
          onTheirWay.delete(sameRequest);
          if (!quiet) changeSaving(-1);
        });
      onTheirWay.set(sameRequest, request);
      return request;
    };
    return config;
  });
}
