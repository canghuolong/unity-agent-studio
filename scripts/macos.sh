#!/bin/bash
set -eu

cd -P "$(dirname "$0")/.."
# Finder can start Terminal without a login shell. Check both Homebrew prefixes,
# including the keg-only node@24 formula. Never source a user's shell scripts.
export PATH="$PATH:$HOME/.local/bin:$HOME/.unity/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
node_bin=''
for node_path in "$(command -v node || true)" \
  /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node \
  /opt/homebrew/bin/node /usr/local/bin/node; do
  case "$node_path" in
    /*) ;;
    *) continue ;;
  esac
  if [[ -x "$node_path" ]] && "$node_path" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    node_bin="$node_path"
    break
  fi
done
if [[ -z "$node_bin" ]]; then
  echo '需要 Node.js 24 或更新版本。请参阅 INSTALL.md。' >&2
  exit 1
fi
export PATH="$(dirname "$node_bin"):$PATH"
case "$1" in
  install) shift; exec "$node_bin" scripts/install.mjs "$@" ;;
  open)
    shift
    mode=--open
    if [[ "$#" == 1 && "$1" == --url ]]; then mode=--url; fi
    exec "$node_bin" --disable-warning=ExperimentalWarning plugins/unity-agent-studio/server.mjs "$mode" ;;
  *) echo 'Usage: macos.sh install | open' >&2; exit 1 ;;
esac
