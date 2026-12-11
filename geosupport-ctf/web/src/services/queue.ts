/**
 * SSRF job queue — HTTP client
 *
 * Sends the URL to the SSRF worker's job server over the private network and
 * returns the result synchronously.  This replaces the previous file-based
 * queue so the web service and ssrf-worker do not need a shared volume,
 * which is incompatible with Railway's per-service volume model.
 *
 * The worker URL is configured via SSRF_WORKER_URL (e.g.
 * http://ssrf-worker:4000 for Docker Compose or
 * http://ssrf-worker.railway.internal:4000 for Railway).
 *
 * The public API (enqueueJob / pollResult) is kept identical to the original
 * file-based version so the admin router needs no changes.  enqueueJob now
 * stores the URL in a pending map and returns a UUID-like key; pollResult
 * performs the actual HTTP request and resolves the result.
 */

const WORKER_URL   = process.env.SSRF_WORKER_URL ?? 'http://ssrf-worker:4000';
const JOB_ENDPOINT = `${WORKER_URL}/job`;
const TIMEOUT_MS   = 15_000;

export interface SSRFResult {
  status: 'ok' | 'error';
  statusCode?: number;
  body?: string;
  error?: string;
}

// Pending job map: jobId → url
const pending = new Map<string, string>();
let counter = 0;

export function enqueueJob(url: string): string {
  const jobId = `job-${Date.now()}-${++counter}`;
  pending.set(jobId, url);
  return jobId;
}

export async function pollResult(jobId: string): Promise<SSRFResult> {
  const url = pending.get(jobId);
  if (!url) throw new Error(`Unknown job: ${jobId}`);
  pending.delete(jobId);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(JOB_ENDPOINT, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ url }),
      signal:  controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`SSRF worker returned HTTP ${response.status}`);
  }

  return response.json() as Promise<SSRFResult>;
}

export function ensureQueueDirs(): void {
  // No-op — no filesystem queue in the HTTP model
}
