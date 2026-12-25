import { randomUUID } from 'node:crypto';

/**
 * Error monitoring. Every server fault is written to the server log, as before. When a monitoring
 * address (ERROR_MONITOR_DSN, from a Sentry project) is set, the fault is also sent there, and the
 * service emails the owner. Only what failed, the error and where in the code it happened are sent:
 * nothing about the person or their request, and email addresses and keys are removed first.
 */
export type ErrorMonitorSettings = { endpoint: string; key: string; release: string };
type Options = ErrorMonitorSettings & {
  /** Shown in the service as the environment, so test-site faults can be told from live ones. */
  site: string;
  /** Most reports sent in any ten minutes. */
  limit?: number;
  send?: typeof fetch;
};

/** Reads the monitoring address. Returns null when none is set, and throws when it is not a Sentry address. */
export function readErrorMonitorSettings(env: NodeJS.ProcessEnv): ErrorMonitorSettings | null {
  const dsn = env.ERROR_MONITOR_DSN?.trim() || '';
  if (!dsn) return null;
  const parts = /^https:\/\/([a-f0-9]{32})@([a-z0-9.-]+\.sentry\.io)\/(\d+)$/.exec(dsn);
  if (!parts) throw new Error('ERROR_MONITOR_DSN must be the DSN address shown in the Sentry project settings.');
  return {
    endpoint: `https://${parts[2]}/api/${parts[3]}/envelope/`,
    key: parts[1],
    // Render names the commit it is running, so a fault can be matched to a release.
    release: env.RENDER_GIT_COMMIT?.trim() || '',
  };
}

const window = 10 * 60_000;
let monitor: Options | null = null;
let recent: number[] = [];
const pending = new Set<Promise<void>>();

export function startErrorMonitor(options: Options) {
  monitor = options;
  recent = [];
}

export function stopErrorMonitor() {
  monitor = null;
}

/** Resolves once every report already made has been sent or has failed. Used before the server exits. */
export async function flushErrorReports() {
  await Promise.allSettled([...pending]);
}

const scrub = (text: string) =>
  text
    .replace(/[^\s@<>"'/:=]+@[^\s@<>"'/]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b(?:sk|rk|pk|whsec|re|sb_secret|sb_publishable)_[A-Za-z0-9_-]{8,}/g, '[key]')
    .slice(0, 1000);

/** Turns Node's stack text into the service's list of calls, oldest first. */
function frames(stack: string) {
  const list = [];
  for (const line of stack.split('\n')) {
    const call = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!call) continue;
    list.push({
      function: call[1] || '<anonymous>',
      filename: scrub(call[2]),
      lineno: Number(call[3]),
      colno: Number(call[4]),
      in_app: !call[2].startsWith('node:') && !call[2].includes('node_modules'),
    });
  }
  return list.reverse();
}

/**
 * Records a server fault. `what` says in plain words what failed; `details` are identifiers that help
 * find it (an order ID, a path), never anything about a person. Never throws.
 */
export function reportError(what: string, error?: unknown, details: Record<string, string> = {}) {
  try {
    const failure = error instanceof Error ? error : null;
    const text = failure ? failure.stack || failure.message : error === undefined ? '' : String(error);
    console.error(what, ...Object.values(details), text);
    if (!monitor) return;
    const now = Date.now();
    recent = recent.filter(time => now - time < window);
    if (recent.length >= (monitor.limit ?? 30)) return;
    recent.push(now);

    const id = randomUUID().replaceAll('-', '');
    const message = text && !failure ? `${what}: ${text}` : what;
    const event = {
      event_id: id,
      timestamp: now / 1000,
      platform: 'node',
      level: 'error',
      environment: monitor.site,
      ...(monitor.release ? { release: monitor.release } : {}),
      tags: { what },
      extra: Object.fromEntries(Object.entries(details).map(([name, value]) => [name, scrub(value)])),
      ...(failure
        ? {
            exception: {
              values: [
                {
                  type: failure.name,
                  value: scrub(`${what}: ${failure.message}`),
                  stacktrace: { frames: frames(failure.stack || '') },
                },
              ],
            },
          }
        : { message: scrub(message) }),
    };
    const body = [{ event_id: id, sent_at: new Date(now).toISOString() }, { type: 'event' }, event]
      .map(part => JSON.stringify(part))
      .join('\n');
    const { endpoint, key, send = fetch } = monitor;
    const sending: Promise<void> = Promise.resolve()
      .then(() =>
        send(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${key}, sentry_client=relofted/1`,
          },
          body,
          signal: AbortSignal.timeout(5000),
        }),
      )
      .then(response => {
        if (!response.ok) console.error('Error report was refused by the monitoring service:', response.status);
      })
      .catch(() => console.error('Error report could not be sent to the monitoring service.'))
      .finally(() => pending.delete(sending));
    pending.add(sending);
  } catch {
    // Reporting a fault must never cause another one.
  }
}
