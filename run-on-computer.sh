#!/bin/sh
# Builds OpenClaw before and after the fix in ./telegram-live-work, then sends the replies through your bot.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (!(a===24&&b>=16)&&!(a===26&&b>=1)&&a<27) { console.error("Node 24.16 or newer is needed"); process.exit(1) }'
printf 'Bot token (hidden while you type): '; stty -echo; read -r TELEGRAM_BOT_TOKEN; stty echo; echo
[ -n "$TELEGRAM_BOT_TOKEN" ] || { echo "No token given."; exit 1; }
work="$PWD/telegram-live-work"; mkdir -p "$work"; cd "$work"
TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" node "$here/telegram-live.mjs" --check
if [ ! -d before ]; then
  git clone --filter=blob:none --no-checkout https://github.com/openclaw/openclaw before
  git -C before fetch https://github.com/markerspoint/openclaw fix/telegram-quoted-code-blocks
  git -C before worktree add --detach "$work/after" a5a7bb3b5
  git -C before checkout --detach 9081fa1f4
fi
for d in before after; do
  [ -f "$d/.built" ] || (cd "$d" && npx --yes pnpm@12.15.0 install --frozen-lockfile && node --import ./scripts/tsx.mjs scripts/build-all.mts && touch .built)
done
TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" node "$here/telegram-live.mjs" before after out
echo "The record is $work/out/telegram-live.json"
