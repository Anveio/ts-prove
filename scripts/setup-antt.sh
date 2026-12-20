#!/bin/sh
# Rebuild the upstream AnTT proof checker. No VM or Rattle compiler required.
set -eu
cd "$(dirname "$0")/.."
rev=3237c1496bb7566637d2bacf51c67d8c984d4e56
mkdir -p .tools
if [ ! -d .tools/rattle/.git ]; then
  git init --quiet .tools/rattle
  git -C .tools/rattle remote add origin https://github.com/anthropics/rattle.git
fi
cd .tools/rattle
if ! git rev-parse -q --verify HEAD >/dev/null; then
  git sparse-checkout init --no-cone
  git sparse-checkout set --no-cone '/antt/*' '!/antt/mathlib/'
  git fetch --depth=1 --filter=blob:none origin "$rev"
  git checkout -q --detach "$rev"
fi
test "$(git rev-parse HEAD)" = "$rev" && git diff --quiet HEAD -- antt || {
  echo "Expected a clean pinned copy of AnTT under .tools/rattle." >&2
  exit 1
}
cd antt
CARGO_PROFILE_DEV_INCREMENTAL=false cargo build --locked --target-dir target -j 6 -p antt
