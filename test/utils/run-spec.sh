#!/bin/sh
# Runs only the given spec files (the mocha config's `spec` would add every file).
exec npx mocha --no-config --node-option import=tsx --require test/utils/anvil.ts --require test/utils/mocha-setup.ts --timeout 60000 "$@"
