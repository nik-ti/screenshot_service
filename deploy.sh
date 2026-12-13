#!/usr/bin/env bash
# Deploys the screenshot service (Docker, port 3001) to the VPS (hetzner-main) from this Mac: the server pulls GitHub's main, then restarts.
# It refuses to run if this Mac copy is not committed and pushed, or if files were edited on the server.
# Usage: ./deploy.sh            (restarts only when the pull brought changes)
#        ./deploy.sh --restart  (restarts even with no new changes)
set -euo pipefail

force_restart="no"
if [ "${1:-}" = "--restart" ]; then force_restart="yes"; fi

cd "$(dirname "$0")"
git fetch -q origin main
if [ -n "$(git status --porcelain)" ]; then
  echo "Stop: this Mac copy has uncommitted changes. Commit and push them first."; exit 1
fi
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "Stop: this Mac copy and GitHub's main are different. Push (or pull) first, so the server gets exactly what is on GitHub."; exit 1
fi

ssh hetzner-main "FORCE_RESTART=$force_restart bash -s" <<'ON_SERVER'
set -euo pipefail
cd /home/nikita/systems/screenshot-service
as_owner() { sudo -u nikita "$@"; }
if [ -n "$(as_owner git status --porcelain)" ]; then
  echo "Stop: files were edited directly on the server. Move these changes to the Mac first:"
  as_owner git status --short; exit 1
fi
before=$(as_owner git rev-parse HEAD)
as_owner git pull -q --ff-only origin main
after=$(as_owner git rev-parse HEAD)
if [ "$before" = "$after" ] && [ "$FORCE_RESTART" = "no" ]; then
  echo "Server is already up to date ($(as_owner git log -1 --format='%h %s')). Nothing restarted."; exit 0
fi
if [ "$before" != "$after" ]; then
  echo "Updated to: $(as_owner git log -1 --format='%h %s')"
  if as_owner git diff --name-only "$before" "$after" | grep -q "requirements.txt"; then
    echo "WARNING: requirements.txt changed. Install the new packages on the server, then run ./deploy.sh --restart."
  fi
fi
echo "Restarting..."
# Build first, so a failed build leaves the old container running. The old docker-compose (1.29) cannot
# replace a container on this Docker version, so the old one is removed before starting the new one.
docker-compose build
docker rm -f screenshot-service_screenshot-service_1 >/dev/null 2>&1 || true
docker-compose up -d
sleep 8
docker ps --filter name=screenshot-service --format "{{.Names}}: {{.Status}}"
docker logs --tail 8 screenshot-service_screenshot-service_1 2>&1
ON_SERVER
