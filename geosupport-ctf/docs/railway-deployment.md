# Railway Deployment Guide

This guide walks through deploying the GeoSupport CTF to [Railway](https://railway.com).

---

## Architecture differences from Docker Compose

| Concern | Docker Compose | Railway |
|---|---|---|
| Service-to-service communication | Docker named networks (`web`, `mongo`) | Private network — `<service-name>.railway.internal:<PORT>` |
| Job queue between `web` and `ssrf-worker` | Shared Docker volume (`/var/queue`) | HTTP — `web` calls `POST /job` on the ssrf-worker's job server |
| MongoDB | `mongo:7.0` container | Railway managed MongoDB plugin |
| Public TLS | nginx on port 8080 | Railway-managed domain + TLS (nginx still used for security headers) |
| Secrets | `.env` file | Railway Variables tab |

The flag is still served by the ssrf-worker on `127.0.0.1:80` (its own loopback). The SSRF attack is unchanged — a player must chain NoSQL injection → XSS → session hijack → SSRF to fetch `http://127.0.0.1/flag.txt` through the worker.

---

## Step 1 — Push to GitHub

Railway deploys from a Git repository. Push the project to a GitHub repo (private recommended):

```bash
git add .
git commit -m "Railway deployment"
git push
```

---

## Step 2 — Create a Railway project

1. Open [railway.com/dashboard](https://railway.com/dashboard) and click **+ New Project → Empty project**.
2. Name it `geosupport-ctf`.

---

## Step 3 — Add MongoDB

1. In the project canvas, click **+ New → Database → MongoDB**.
2. Railway provisions the database and exposes a `MONGO_URL` variable automatically.
   You will reference it as `${{MongoDB.MONGO_URL}}` in the web service's variables.

---

## Step 4 — Add the five services

For each service below, click **+ New → GitHub Repo**, select your repository, and set the **Root Directory** as shown.

| Service name | Root Directory | Public domain |
|---|---|---|
| `nginx` | `reverse-proxy` | **Yes** — generate a Railway domain here |
| `web` | `web` | No |
| `admin-bot` | `admin-bot` | No |
| `ssrf-worker` | `ssrf-worker` | **No** — must remain private |
| *(MongoDB)* | *(managed)* | No |

> **Important:** Do not give `ssrf-worker` a public domain. It must only be reachable from `web` over the private network.

---

## Step 5 — Set environment variables

Open each service's **Variables** tab and add the values below. Use **Raw Editor** to paste multiple variables at once.

### `web` service

```
PORT=3000
NODE_ENV=production
MONGO_URI=${{MongoDB.MONGO_URL}}
APP_SECRET=<random 32-byte hex>
ADMIN_SESSION_TOKEN=<random 64-byte hex>
SEED_USER_EMAIL=alice@geosupport.local
SEED_USER_PASSWORD=<random string>
SSRF_WORKER_URL=http://ssrf-worker.railway.internal:4000
```

Generate secrets locally:
```bash
openssl rand -hex 32   # APP_SECRET
openssl rand -hex 64   # ADMIN_SESSION_TOKEN
openssl rand -hex 16   # SEED_USER_PASSWORD
```

### `admin-bot` service

```
APP_ORIGIN=http://web.railway.internal:3000
ADMIN_SESSION_TOKEN=<same value as web's ADMIN_SESSION_TOKEN>
BOT_POLL_INTERVAL_MS=8000
BOT_VISIT_TIMEOUT_MS=15000
```

### `ssrf-worker` service

```
FLAG=IGT{your_flag_here}
WORKER_PORT=4000
NODE_ENV=production
```

### `nginx` service

```
WEB_UPSTREAM=web.railway.internal:3000
```

---

## Step 6 — Deploy

Railway builds and deploys each service automatically after you push to your branch.  
To trigger a manual redeploy, open a service and click **Deploy → Redeploy**.

Check **Deploy Logs** for each service to confirm a clean start:

| Service | Expected log line |
|---|---|
| `web` | `[web] Listening on port 3000` |
| `ssrf-worker` | `[worker] Flag server listening on 127.0.0.1:80` and `[worker] Job server listening on 0.0.0.0:4000` |
| `admin-bot` | `[bot] Starting admin bot` |

---

## Step 7 — Verify

Open the nginx public domain in a browser. You should see the GeoSupport sign-in page.

```bash
curl -I https://<your-nginx-domain>/login
# Expect: HTTP/2 200
```

---

## Changing the flag after deployment

1. Open the `ssrf-worker` service → **Variables** tab.
2. Update `FLAG`.
3. Click **Redeploy** on the ssrf-worker service only. No other service needs to restart.

---

## Network isolation on Railway

| Connection | Allowed |
|---|---|
| Player → nginx (public domain) | ✅ |
| nginx → web (private) | ✅ |
| web → mongo (private) | ✅ |
| web → ssrf-worker port 4000 (private) | ✅ |
| admin-bot → web port 3000 (private) | ✅ |
| ssrf-worker → `127.0.0.1:80` (loopback) | ✅ (flag here) |
| ssrf-worker → public internet | ❌ (no public domain, Railway private network only) |
| Player → ssrf-worker directly | ❌ (no public domain) |
| web → `127.0.0.1:80` on ssrf-worker | ❌ (different container, different loopback) |

The flag is only reachable by an HTTP request originating inside the ssrf-worker process itself — which is exactly what happens when the SSRF payload `http://127.0.0.1/flag.txt` is submitted to the validator.
