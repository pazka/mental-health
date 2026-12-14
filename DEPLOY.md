# Deploying mental-health.hosh.it

Deployment on the hosh.it box (box standard: `docs/BOX-CONTRACT.md`, copied from blueprincedraw).
Releases deploy themselves through **hosh-deploy** (§1); a first install is a one-time on-box step
(§1b). The app has one login (owner-set password hash), a `/data` volume `mental-health-data` for the
owner's forms, and (stage 2, optional) an Anthropic API key (owner secret, outbound `api.anthropic.com`).

## 0. Owner inputs before the first deploy (not guessed here)
- DNS `mental-health.hosh.it` A → 54.37.70.57 (`scripts/dns-add.sh mental-health` in hosh-migration):
  not there yet (asked of the owner in the box session, hosh-management#65).
- Loopback port **127.0.0.1:9145**, reserved in the registry of `11-BOX-STANDARD.md` §4
  (pazka/hosh-management#65, box action X.68). The registry line still says "static site, no volume,
  no secret": update it to "volume mental-health-data, owner secrets APP_PASSWORD_HASH (+ optional
  ANTHROPIC_API_KEY)" at the first install.
- The volume `mental-health-data` (created by compose) in the box backup set.
- Third-party dependencies, each approved by the owner on 2026-12-14:
  - **pdf-lib 1.17.1** (MIT), browser only: copied hash-checked into `dist/vendor` at build time.
  - **pdfjs-dist 6.5.438** (Apache-2.0), browser only, same way (the "preview and drag to fix" choice);
    its optional native `@napi-rs/canvas` is never installed (`.npmrc` `omit=optional`).
  - **@anthropic-ai/sdk 1.20.0** (MIT), server runtime, with its own dependencies: @babel/runtime,
    @opentelemetry/api, @stablelib/base64, fast-sha256, json-schema-to-ts, standardwebhooks,
    ts-algebra. Only these 8 packages are in the image (`/app/node_modules`, `npm ci --omit=dev`).

## 1. How releases go live
Tag `vX.Y.Z` (or Actions → release) → build, tests, Trivy CRITICAL gate, hardened smoke → push
`ghcr.io/pazka/mental-health:vX.Y.Z` → the `deploy` job SSHes to the box as `deployer` with this
repo's `HOSH_DEPLOY_KEY` and runs `hosh-deploy deploy mental-health vX.Y.Z` (health, route,
`POST_DEPLOY` smoke inside the container, automatic rollback).
- Redeploy / roll back: Actions → **deploy** → `vX.Y.Z`, `rollback` or `status`.
- Repo variable `HOSH_AUTODEPLOY=false` stops auto-deploy after releases.

## 1b. First install on the box (once; on-box session in an owner-opened sudo window)
Box rules: `ACTIONS-LOG.md` intent BEFORE, result + revert AFTER; `smoke.sh` BEFORE and AFTER.
```sh
sudo mkdir -p /srv/mental-health && sudo chmod 750 /srv/mental-health
sudo bash -c 'cd /srv/mental-health && { [ -d .git ] || { git init -q && git remote add origin https://github.com/pazka/mental-health; }; } && git fetch -q --depth 1 origin tag v0.1.0 && git checkout -q v0.1.0'
sudo bash -c 'cd /srv/mental-health && { [ -e mental-health.env ] || install -m 600 .env.example mental-health.env; }'
# OWNER, at the keyboard (the password and the key are never seen by an agent, rule 9):
sudo bash /srv/mental-health/scripts/set-password.sh /srv/mental-health/mental-health.env   # hashes with the image named in APP_IMAGE
#   optional (stage 2): sudoedit /srv/mental-health/mental-health.env  ->  ANTHROPIC_API_KEY='…'
sudo hosh-deploy register mental-health
sudo hosh-deploy deploy mental-health v0.1.0
ssh-keygen -q -t ed25519 -N '' -C hosh-deploy:mental-health -f /tmp/mental-health-deploy
sudo bash /home/pazka/MIGRATION/scripts/setup-hosh-deploy.sh key mental-health /tmp/mental-health-deploy.pub
gh secret set HOSH_DEPLOY_KEY -R pazka/mental-health < /tmp/mental-health-deploy && shred -u /tmp/mental-health-deploy /tmp/mental-health-deploy.pub
```
Then add `svc_mental-health` to the box smoke harness (§3), `mental-health.hosh.it` in `TLS_HOSTS`,
set the registry line to `live`, and test Actions → deploy → `status`.

**Revert:** `cd /srv/mental-health && sudo docker compose --env-file mental-health.env down` +
`sudo rm /root/hosh-deploy/edge/traefik/dynamic/mental-health.yml /etc/hosh-deploy/apps/mental-health.conf` +
`sudo bash /home/pazka/MIGRATION/scripts/setup-hosh-deploy.sh unkey mental-health` +
`gh secret delete HOSH_DEPLOY_KEY -R pazka/mental-health` + `sudo rm -rf /srv/mental-health`. The volume
`mental-health-data` holds the owner's forms: keep it (or `docker volume rm` it only on the owner's word).

**Backup:** the volume is small (blank PDFs + JSON models). Add `mental-health-data` to the box backup
set; restoring = putting `forms/<id>/` folders back. The owner can also re-import a pack (Importer un pack).

## 2. Variables (`mental-health.env`, mode 600)
| Variable | Default | Meaning |
|---|---|---|
| `APP_IMAGE` | `ghcr.io/pazka/mental-health:v0.1.0` | Release tag running (the only line hosh-deploy rewrites). |
| `APP_BIND` | `127.0.0.1:9145` | Loopback port published for Traefik (reserved, hosh-management#65). |
| `APP_PASSWORD_HASH` | (none: login refused) | **Owner secret.** `scrypt$N$r$p$salt$hash`, written by `scripts/set-password.sh`. |
| `ANTHROPIC_API_KEY` | (none) | **Owner secret, optional.** Enables "Créer le modèle" (stage 2). Without it, models are loaded as JSON. |
| `APP_LLM_MODEL` | `claude-opus-5-5` | Model used to read a form. |
| `APP_DATA_DIR` | `/data` | The volume. |
| `APP_MAX_UPLOAD_MB` | `25` | Largest upload (held in memory). |
| `APP_MAX_IMPORT_MB` | `32` | Largest import pack (JSON with base64 PDFs). |
| `APP_MAX_GENERATE_MB` | `16` | Largest set of page images sent for "Créer le modèle" (one run at a time on the server). |
| `APP_SESSION_HOURS` | `12` | Login lifetime (sessions are in memory: a restart logs out). |
| `APP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` (JSON lines). |

**Login brake.** From the 5th wrong password, logins are refused for 5 s, doubling at each new failure
(15 min at most); one password check runs at a time. The brake is global (one account), so someone
hammering the login page can keep the owner out too. Way out: restart the container
(`sudo docker restart mental-health` on the box, or Actions → deploy → current tag); it clears the
brake and the sessions.

## 3. Capability checks
All run by `/nodejs/bin/node /app/server/smoke.js http://127.0.0.1:8000` (`POST_DEPLOY`, and CI):

| Feature | Request → expected |
|---|---|
| Health | `GET /healthz` → 200 `{"status":"ok","index":true,"pdf_lib":true,"data_writable":true,"login_configured":…,"llm_configured":…}` |
| Login page + CSP | `GET /` (no session) → 200 login page, `X-Robots-Tag: noindex, nofollow`, CSP `default-src 'self'; script-src 'self'; …; form-action 'none'; frame-ancestors 'none'`, no inline script, no absolute URL |
| Login assets | `/login.js`, `/styles.css` → 200, brotli |
| Gated | without a session `/app.js`, `/fill.js`, `/vendor/pdf-lib.esm.min.js` → 404, `/api/forms` → 401 |
| Closed | `/.env`, `/.git/config`, `/server/main.js`, `/package.json`, `/vendor/` → 404 |
| Writes | `POST`/`PUT`/`DELETE /` → 405; cross-site `POST /api/forms` → 403 |
| Browser (manual, owner) | log in, open a form, fill it, download: DevTools shows no request outside the site and no answer sent |

## 4. What runs
Image `ghcr.io/pazka/mental-health:vX.Y.Z` (distroless Node 26, uid 10001; the SDK adds about 37 MB), container :8000 →
`127.0.0.1:9145`, route `mental-health@file` (resolver `le`, HSTS), volume `mental-health-data` at
`/data`, Node permission model `--allow-fs-read=/app/,/data/ --allow-fs-write=/data/ --allow-net`.
Outbound: only `api.anthropic.com`, and only when the key is set and the owner presses "Créer le
modèle" (images of the blank pages + example models, never answers). Without the key, none. Answers never reach the server; client-side the CSP blocks
every other origin.

Memory (limit 256m in compose, measured by QA on the hardened image): idle about 50 MiB; one model
run with 16 MB of page images stays well under the limit, and runs are one at a time. Uploads are
the heavy part: a 22 MB scan peaks at about 126 MiB, or 174 MiB when its pages are turned (it is
redrawn upright at upload); two such uploads at once reach about 244 MiB, three at once can stop the
container (it restarts; nothing on /data is lost, writes are atomic). This is a one-person tool:
upload one large file at a time. Raise `mem_limit` if needed.
