#!/bin/bash
# Self-update. The app runs this in its own systemd unit (tiltpi-update), so restarting the
# tiltpi service does not kill it half-way. See server/src/system/updater.js.
#   update.sh release <tag> <status-file>   install a published GitHub release ("Update App")
#   update.sh dev <branch> <status-file>     install the newest commit of a branch ("tiltpi-dev")
# Progress goes to <status-file> as one JSON object, shown by the app under "Update App"; all
# output goes to update.log in the same folder.
set -uo pipefail
APP=/home/pi/TILTpi-v3
APP_USER=pi
KIND="${1:-}"
REF="${2:-}"
STATUS="${3:-}"
if [[ ! "$KIND" =~ ^(release|dev)$ || ! "$REF" =~ ^[A-Za-z0-9._-]+$ || "$STATUS" != /* ]]; then
  echo "usage: update.sh release|dev <tag|branch> <absolute path of the status file>" >&2
  exit 2
fi
LOG="$(dirname "$STATUS")/update.log"
exec >"$LOG" 2>&1
chown "$APP_USER:" "$LOG" 2>/dev/null || true
STEP=""
COMMIT=""

# Rewrites the status file in one move, so the app never reads half of it.
status() {
  printf '{"state":"%s","step":"%s","kind":"%s","ref":"%s","commit":"%s","time":"%s"}\n' \
    "$1" "$STEP" "$KIND" "$REF" "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATUS.tmp" &&
    chown "$APP_USER:" "$STATUS.tmp" && mv -f "$STATUS.tmp" "$STATUS"
}
step() { STEP="$1"; echo "== $(date) $STEP"; status running; }
fail() { echo "FAILED: $STEP"; status failed; exit 1; }
git_() { sudo -u "$APP_USER" -H git -C "$APP" "$@"; }

echo "Tilt Pi update: $KIND $REF"
# Images built before the workflow set persist-credentials: false carry the image build's GitHub
# token in .git/config. It expired when the build ended, and GitHub refuses fetches that send it.
git_ config --local --unset-all http.https://github.com/.extraheader || true

step "downloading"
if [ "$KIND" = release ]; then
  git_ fetch --depth 1 --no-tags origin "refs/tags/$REF" || fail
else
  git_ fetch --depth 1 --no-tags origin "refs/heads/$REF" || fail
fi
COMMIT=$(git_ rev-parse --verify --quiet 'FETCH_HEAD^{commit}') || fail
echo "commit $COMMIT"

step "switching to the new version"
git_ -c advice.detachedHead=false checkout --force --detach "$COMMIT" || fail

step "installing libraries"
(cd "$APP/server" && sudo -u "$APP_USER" -H npm ci --omit=dev --no-audit --no-fund) || fail

step "updating the service"
{ cp "$APP/deploy/tiltpi.service" /etc/systemd/system/tiltpi.service && systemctl daemon-reload; } || fail

step "restarting Tilt Pi"
status restarting
systemctl restart tiltpi || fail
