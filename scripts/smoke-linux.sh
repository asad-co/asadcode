#!/usr/bin/env bash
# Installs the .deb, launches it on a virtual display and checks what AsadCode promises.
set -euo pipefail

mkdir -p smoke
sudo apt-get update -y
sudo apt-get install -y xvfb imagemagick x11-apps "$(realpath "$1")"

APP=/usr/share/asadcode/resources/app
fail() { echo "FAIL: $*" >&2; exit 1; }

asadcode --version

if grep -rl packages.microsoft.com /etc/apt/sources.list.d | grep -i 'vscode'; then
  fail 'package added the VS Code apt repository'
fi
[ "$(jq -r '.updateUrl // "none"' $APP/product.json)" = none ] || fail 'updateUrl is set'
if ls $APP/extensions | grep -i copilot; then fail 'Copilot is bundled'; fi
[ -f $APP/extensions/asadcode-claude/extension.js ] || fail 'Claude bootstrap is missing'

# Ubuntu 24.04 runners block Electron's user-namespace sandbox outside a real session.
xvfb-run -a -s '-screen 0 1440x900x24' bash -c '
  asadcode --no-sandbox --disable-gpu --user-data-dir "$PWD/smoke/data" --extensions-dir "$PWD/smoke/ext" --wait . &
  for i in $(seq 1 90); do
    sleep 1
    compgen -G "smoke/ext/anthropic.claude-code-*" >/dev/null && break
  done
  sleep 15
  import -window root smoke/screenshot.png
' || true
pkill -f /usr/share/asadcode/asadcode || true

mv smoke/data/logs smoke/logs || true
compgen -G 'smoke/ext/anthropic.claude-code-*' || fail 'Claude Code was not installed on first launch'
rm -rf smoke/data smoke/ext
echo 'Smoke test passed'
