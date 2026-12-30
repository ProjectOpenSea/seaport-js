# Contributing

## Installation

We recommend using [nvm](https://github.com/nvm-sh/nvm) to manage Node.js versions. Execute `nvm use`, if you have `nvm` installed.

Then, run `npm install`. The tests also need [Foundry](https://getfoundry.sh) (`forge` and `anvil`) on your `PATH`.

## Running tests

```
npm run test
```

This compiles the test contracts with `forge build`, writes their ABIs and bytecode to `test/utils/artifacts.ts` (gitignored), starts a local `anvil` node, and runs the suite with mocha against it through viem's test, public and wallet clients. To use a node you started yourself, set `SEAPORT_JS_RPC_URL`. Start it with `anvil --chain-id 1 --accounts 20 --disable-code-size-limit` to match the node the suite starts.

To run a few spec files rather than the whole suite:

```
./test/utils/run-spec.sh test/tips.spec.ts
```

## Building

```
npm run build
npm run check:package
```

`npm run build` runs tsdown, which writes ESM (`lib/*.js`, `lib/*.d.ts`) and CommonJS (`lib/*.cjs`, `lib/*.d.cts`) for the two entry points in the `exports` map. `npm run check:package` loads the result through that map in both module systems, checks no built file imports `seaport-core`, and type-checks `scripts/package-smoke/consumer.ts` against the built declarations as an ESM and a CommonJS consumer. It also checks that npm will include every file in `lib/` in the published tarball. CI runs both.

## Contract ABIs

The Seaport, ConduitController and Conduit ABIs come from the `seaport-core` package (`seaport-core/abi`), which builds them from the deployed contracts' sources. `src/abi` holds only what seaport-core does not have: the domain registry and the few ERC20, ERC721 and ERC1155 functions seaport-js calls, written by hand as `as const` arrays so viem can type every call.
