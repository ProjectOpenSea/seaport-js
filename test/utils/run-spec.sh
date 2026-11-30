#!/bin/sh
# Runs only the given spec files (the mocha config's `spec` would add every file).
set -e
cd "$(dirname "$0")/../.."
# npm test builds the test contracts in pretest; this path skips npm, so build
# them here too. forge build is incremental, so an unchanged tree costs little,
# and a changed contract is never tested against stale bytecode.
npm run --silent build:test-contracts
exec npx mocha --no-config --node-option import=tsx --require test/utils/anvil.ts --require test/utils/mocha-setup.ts --timeout 60000 "$@"
