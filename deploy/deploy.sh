#!/bin/sh
# Build, install and restart everything that runs the app, so no process is left on old code.
# The owner and console are systemd units; worker controllers are plain background
# processes, so they are restarted explicitly (their stage sessions keep running).
set -eu
cd "$(dirname "$0")/.."
APP="${SOFTDEV_APP_DIR:-$HOME/.local/share/softdev-manager/app}"
BIN="${SOFTDEV_BIN:-$HOME/.local/share/softdev-manager/bin/softdev}"

npm run build
mkdir -p "$APP/dist" "$APP/resources"
cp dist/cli.js "$APP/dist/cli.js"
cp -r resources/. "$APP/resources/"

if systemctl --user is-enabled softdev-owner.service >/dev/null 2>&1; then
  systemctl --user restart softdev-owner.service softdev-console.service
  sleep 5
  systemctl --user is-active softdev-owner.service softdev-console.service
fi
"$BIN" worker restart --all
