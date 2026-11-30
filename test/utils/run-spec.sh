#!/bin/sh
# Runs only the given spec files (the mocha config's `spec` would add every file).
set -e
cd "$(dirname "$0")/../.."
# npm test builds the test contracts in pretest; this path skips npm, so build
# them here when a fresh checkout has none yet.
[ -f test/utils/artifacts.ts ] || npm run build:test-contracts
exec npx mocha --no-config --node-option import=tsx --require test/utils/anvil.ts --require test/utils/mocha-setup.ts --timeout 60000 "$@"
