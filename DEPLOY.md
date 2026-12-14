# Deploying mental-health.hosh.it

Deployment on the hosh.it box (box standard: `docs/BOX-CONTRACT.md`, copied from blueprincedraw).
Releases deploy themselves through **hosh-deploy** (§1); a first install is a one-time on-box step
(§1b). **Work in progress**: the current image is the static scaffold. The full app will add a login
(owner-set password hash), a `/data` volume for uploaded forms and an Anthropic API key (owner secret,
outbound `api.anthropic.com`); this file is updated with them.

## 0. Owner inputs before the first deploy (not guessed here)
- DNS `mental-health.hosh.it` A → 54.37.70.57 (`scripts/dns-add.sh mental-health` in hosh-migration).
- A loopback port from the registry in `11-BOX-STANDARD.md`. **9133 is a placeholder** asked to the
  box in pazka/hosh-management#65; change it in `.env.example`, `deploy/hosh-deploy.conf` and
  `docker-compose.example.yml` once answered.
- New third-party dependency **pdf-lib 1.17.1** (MIT): approved by the owner on 2026-12-14.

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
`gh secret delete HOSH_DEPLOY_KEY -R pazka/mental-health` + `sudo rm -rf /srv/mental-health`. No volume.

## 2. Variables (`mental-health.env`, mode 600)
| Variable | Default | Meaning |
|---|---|---|
| `APP_IMAGE` | `ghcr.io/pazka/mental-health:v0.1.0` | Release tag running (the only line hosh-deploy rewrites). |
| `APP_BIND` | `127.0.0.1:9133` | Loopback port published for Traefik (to confirm). |
| `APP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` (JSON lines). |

## 3. Capability checks
All run by `/nodejs/bin/node /app/server/smoke.js http://127.0.0.1:8000` (`POST_DEPLOY`, and CI):

| Feature | Request → expected |
|---|---|
| Health | `GET /healthz` → 200 `{"status":"ok","index":true,"pdf_lib":true,…}` |
| Page + CSP | `GET /` → 200, `X-Robots-Tag: noindex, nofollow`, CSP `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'`, no inline script, no absolute URL |
| Modules | `/fill.js`, `/vendor/pdf-lib.esm.min.js` → 200 JS, brotli |
| Closed | `/.env`, `/.git/config`, `/server/main.js`, `/package.json`, `/vendor/` → 404 |
| Read-only | `POST`/`PUT`/`DELETE /` → 405 |
| Browser (manual) | open the site: the private-access page shows, DevTools shows no request outside the site |

## 4. What runs
Image `ghcr.io/pazka/mental-health:vX.Y.Z` (distroless Node 26, uid 10001, ~50 MB), container :8000 →
`127.0.0.1:9133`, route `mental-health@file` (resolver `le`, HSTS), no volume, no outbound connection,
Node permission model `--allow-fs-read=/app/ --allow-net` (listen only). Exfiltration route: none
server-side (no data reaches the server); client-side the CSP blocks every other origin.
