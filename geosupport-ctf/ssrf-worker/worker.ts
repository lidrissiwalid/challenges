/**
 * GeoSupport SSRF Worker
 *
 * Two responsibilities:
 *
 * 1. Internal flag server — binds to 127.0.0.1:80 inside this container and
 *    serves the flag at GET /flag.txt.  From the SSRF worker's own perspective,
 *    http://127.0.0.1/flag.txt returns the flag.  No other container shares
 *    this loopback, so the flag is only reachable via SSRF through this worker.
 *
 * 2. HTTP job server — listens on 0.0.0.0:WORKER_PORT (default 4000) and
 *    accepts POST /job requests from the web service.  Each request carries a
 *    URL to fetch; the worker performs the fetch (which may target 127.0.0.1)
 *    and returns the result synchronously in the HTTP response.
 *    This replaces the previous file-based queue so the two services do not
 *    need a shared volume (required for Railway deployment).
 *
 * Network isolation:
 *  - On Railway this container has no public domain — it is only reachable from
 *    the web service over Railway's private network.
 *  - The flag server binds only to 127.0.0.1 — not reachable from any other
 *    container, only by fetch() calls that originate inside this process.
 *
 * Protocol restrictions on SSRF fetches:
 *  - Only HTTP and HTTPS are permitted.
 *  - Redirects are disabled.
 *  - Timeout: 10 seconds.
 *  - Response body limit: 128 KB.
 */

import http from 'http';

const WORKER_PORT = parseInt(process.env.WORKER_PORT ?? '4000', 10);
const TIMEOUT_MS  = 10_000;
const MAX_BYTES   = 128 * 1024; // 128 KB

// Flag is read from env (injected via Docker secret or .env at startup)
const FLAG = process.env.FLAG;
if (!FLAG) {
  console.error('[worker] FLAG environment variable is not set — aborting');
  process.exit(1);
}

// ── Internal flag server ─────────────────────────────────────────────────────
// Listens on 127.0.0.1:80 so the SSRF target is http://127.0.0.1/flag.txt —
// the most natural address a player would try when probing an SSRF.
function startFlagServer(): void {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/flag.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(FLAG + '\n');
      return;
    }
    // All other paths return 404 with no useful information
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found\n');
  });

  // Bind exclusively to loopback — not accessible from any other container
  server.listen(80, '127.0.0.1', () => {
    console.log('[worker] Flag server listening on 127.0.0.1:80');
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EACCES') {
      // Port 80 requires root or CAP_NET_BIND_SERVICE.
      // Fall back to port 8000 and log the actual target.
      console.warn('[worker] Cannot bind port 80 (EACCES) — trying 8000');
      server.listen(8000, '127.0.0.1', () => {
        console.log('[worker] Flag server listening on 127.0.0.1:8000');
        console.log('[worker] SSRF target: http://127.0.0.1:8000/flag.txt');
      });
    } else {
      console.error('[worker] Flag server error:', err);
    }
  });
}

// ── SSRF fetch ───────────────────────────────────────────────────────────────

interface SSRFResult {
  status: 'ok' | 'error';
  statusCode?: number;
  body?: string;
  error?: string;
}

async function performFetch(url: string): Promise<SSRFResult> {
  console.log(`[worker] Fetching → ${url}`);

  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`Unsupported protocol: ${parsed.protocol}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(url, {
        method:   'GET',
        redirect: 'manual',
        signal:   controller.signal,
        headers: {
          'User-Agent': 'GeoSupport-Validator/1.0',
          'Accept':     '*/*',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    // Read body with size limit
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let truncated  = false;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.length;
          if (totalBytes > MAX_BYTES) {
            truncated = true;
            reader.cancel();
            break;
          }
          chunks.push(value);
        }
      }
    }

    const bodyBuf  = Buffer.concat(chunks.map(c => Buffer.from(c)));
    const bodyText = bodyBuf.toString('utf8') + (truncated ? '\n[... truncated]' : '');

    console.log(`[worker] Done — HTTP ${response.status}`);
    return { status: 'ok', statusCode: response.status, body: bodyText };

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[worker] Fetch error: ${msg}`);
    return { status: 'error', error: msg };
  }
}

// ── HTTP job server ──────────────────────────────────────────────────────────
// Accepts POST /job  { url: string }
// Returns           { status, statusCode?, body?, error? }
//
// All other paths return 404.  The job server listens on 0.0.0.0 so the web
// service can reach it over the Docker / Railway private network.
// No auth is needed here because the job server is on an internal-only network
// and has no public endpoint.
function startJobServer(): void {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/job') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        let url: string;
        try {
          const parsed = JSON.parse(body) as { url?: string };
          if (!parsed.url || typeof parsed.url !== 'string') throw new Error('missing url');
          url = parsed.url;
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request body' }));
          return;
        }

        performFetch(url).then(result => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        }).catch(err => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', error: String(err) }));
        });
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found\n');
  });

  server.listen(WORKER_PORT, '0.0.0.0', () => {
    console.log(`[worker] Job server listening on 0.0.0.0:${WORKER_PORT}`);
  });

  server.on('error', (err: Error) => {
    console.error('[worker] Job server error:', err);
    process.exit(1);
  });
}

// ── Startup ───────────────────────────────────────────────────────────────────
(async () => {
  console.log('[worker] SSRF worker started');

  // Start the internal flag server on loopback before accepting any jobs
  startFlagServer();

  // Start the HTTP job server for the web service to call
  startJobServer();
})();
