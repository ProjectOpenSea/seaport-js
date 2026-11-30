# Contributing

## Installation

We recommend using [nvm](https://github.com/nvm-sh/nvm) to manage Node.js versions. Execute `nvm use`, if you have `nvm` installed.

Then, run `npm install`. The tests also need [Foundry](https://getfoundry.sh) (`forge` and `anvil`) on your `PATH`.

## Running tests

```
npm run test
```

This compiles the contracts with `forge build`, generates test bindings into `test/typechain-types`, starts a local `anvil` node, and runs the suite with mocha. To use a node you started yourself, set `SEAPORT_JS_RPC_URL`. Start it with `anvil --chain-id 1 --accounts 20 --disable-code-size-limit` to match the node the suite starts.

## Contract ABIs

`src/abi` and `src/typechain-types` are generated from the Seaport contracts and committed, so the library build is plain `tsc`. After changing a contract or bumping `seaport-core`, regenerate them:

```
npm run generate:bindings
```

CI fails when the committed files differ from a fresh build.
