import { useEffect, useState, type ReactNode } from 'react';
import { apiBaseURL } from '../services/api';

// The NexGen window can open before NexGen itself is running: Chrome opens it at
// sign-in while the start-up task still waits, or the start-up task didn't run.
// Until the backend answers, show "Starting NexGen…" instead of broken screens;
// once it answers, show the app and stop checking. If NexGen hasn't answered after
// 10 seconds, ask Windows to start it through the nexgen-start: link
// (scripts/Install-NexGenStartLink.ps1); a start already under way is not doubled.
const CHECK_EVERY_MS = 2000;
const ASK_WINDOWS_AFTER_MS = 10 * 1000;
const GIVE_UP_AFTER_MS = 2 * 60 * 1000;

// Only the built screens on the station PC ask; nothing happens if the link isn't
// installed. The link carries no instructions: it can only start NexGen.
function askWindowsToStartNexGen() {
  if (!import.meta.env.PROD) return;
  const link = document.createElement('a');
  link.href = 'nexgen-start:station';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function backendAnswers(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(`${apiBaseURL}/health`, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return false;
    const body = await response.json().catch(() => null);
    return body?.status === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

type GateState = 'checking' | 'starting' | 'failed' | 'ready';

export default function StationGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('checking');
  const [round, setRound] = useState(0);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    // "Start NexGen" (a later round) has already asked Windows.
    let askedThisRound = round > 0;
    const check = async () => {
      const up = await backendAnswers();
      if (stopped) return;
      if (up) {
        setState('ready');
        return;
      }
      const waited = Date.now() - startedAt;
      if (waited >= GIVE_UP_AFTER_MS) {
        setState('failed');
        return;
      }
      setState('starting');
      if (!askedThisRound && waited >= ASK_WINDOWS_AFTER_MS) {
        askedThisRound = true;
        setAsked(true);
        askWindowsToStartNexGen();
      }
      timer = setTimeout(check, CHECK_EVERY_MS);
    };
    check();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [round]);

  if (state === 'ready') return <>{children}</>;
  // The first check takes a moment when NexGen is running: show nothing rather than
  // flashing the waiting screen.
  if (state === 'checking') return <div className="min-h-screen bg-gray-50" />;

  const failed = state === 'failed';
  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
      <div role="status" className="text-center max-w-sm">
        <p className="text-3xl font-bold text-gray-900 tracking-tight">NexGen</p>
        {failed ? (
          <>
            <p className="mt-6 text-lg font-semibold text-gray-900">NexGen didn't start</p>
            <p className="mt-2 text-sm text-gray-600">Press Start NexGen. If it still doesn't start, restart the PC.</p>
            <button
              type="button"
              onClick={() => {
                askWindowsToStartNexGen();
                setAsked(true);
                setState('starting');
                setRound((n) => n + 1);
              }}
              className="mt-6 px-5 py-2 rounded-lg bg-primary-600 text-white font-semibold hover:bg-primary-700"
            >
              Start NexGen
            </button>
          </>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="mx-auto mt-6 h-10 w-10 rounded-full border-4 border-gray-200 border-t-primary-600 animate-spin"
            />
            <p className="mt-6 text-lg font-semibold text-gray-900">Starting NexGen…</p>
            <p className="mt-2 text-sm text-gray-600">This can take up to a minute after the PC starts.</p>
            {asked && (
              <p className="mt-4 text-sm text-gray-600">
                If Chrome asks to open Windows PowerShell, tick <strong>Always allow</strong> and press <strong>Open</strong>.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
