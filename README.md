<p align="center">
  <img src="https://raw2.seadn.io/app_logos/repo-banners/opensea-repo-banner-2026.png" alt="OpenSea" />
</p>

[![Version][version-badge]][version-link]
[![npm][npm-badge]][npm-link]
[![Test CI][ci-badge]][ci-link]
[![Code Coverage][coverage-badge]][coverage-link]
[![License][license-badge]][license-link]
[![Docs][docs-badge]][docs-link]
[![Discussions][discussions-badge]][discussions-link]

# Seaport.js

[Seaport][seaport-link] is a marketplace protocol for safely and efficiently buying and selling NFTs. This is a TypeScript library intended to make interfacing with the contract reasonable and easy.

- [Synopsis](#synopsis)
- [Installation](#installation)
- [Getting started](#getting-started)
  - [Configuration](#configuration)
  - [Use cases](#use-cases)
- [Examples](#examples)
- [Contributing](#contributing)
- [Security](#security)

## Synopsis

This is a TypeScript library to help interface with Seaport. It includes various helper methods and constants that makes interfacing with Seaport easier. These include creating orders, fulfilling orders, doing the necessary balance and approval checks, and more. We recommend taking a look at the [Seaport][seaport-link] docs to get a better understanding of how the Seaport marketplace works.

Seaport.js talks to the Seaport contracts directly and knows nothing about OpenSea. To list, buy, or make offers on OpenSea, use the [OpenSea SDK](https://github.com/ProjectOpenSea/opensea-sdk) (`@opensea/sdk`) instead. It builds on this library and also handles the OpenSea API, including posting orders and fetching listings and offers.

## Installation

We recommend using [nvm](https://github.com/nvm-sh/nvm) to manage Node.js versions. Execute `nvm use`, if you have `nvm` installed.

Then, in your project, run:

```console
npm install --save @opensea/seaport-js
```

## Getting started

Create a `Seaport` instance from an ethers provider or signer:

```ts
import { Seaport } from "@opensea/seaport-js"
import { ethers } from "ethers"

const provider = new ethers.JsonRpcProvider(
  "https://<network>.g.alchemy.com/v2/YOUR-API-KEY",
)

const seaport = new Seaport(provider)
```

To connect through a browser wallet or sign with your own key, see [Examples](#examples). The public methods and their parameters are documented in [`src/seaport.ts`](src/seaport.ts).

### Configuration

`Seaport` takes an optional second argument with settings. Every setting has a default, so you only pass the ones you want to change. [`examples/configuration.ts`](examples/configuration.ts) shows each of them in use.

- `ascendingAmountFulfillmentBuffer` (default `300`) is the number of seconds added to the current block time when computing how much to pay for an item whose amount rises over time, so the fill still covers it if the transaction confirms later.
- `balanceAndApprovalChecksOnOrderCreation` (default `true`) turns the offerer's balance and approval checks in `createOrder` and `createBulkOrders` on or off. When `false`, both skip the checks and return no approval actions.
- `conduitKeyToConduit` (default: the OpenSea conduit only) adds mappings from conduit key to conduit address. Add one for each custom conduit you use, so approvals are checked against the right address.
- `overrides.contractAddress` (default `0x0000000000000068F116a894984e2DB1123eB395`) is the Seaport contract address. The default is Seaport 1.6, deployed at the same address on every supported chain.
- `overrides.seaportVersion` (default `"1.6"`) is the Seaport version in the EIP-712 domain used for signing. Set it to match `overrides.contractAddress`.
- `overrides.domainRegistryAddress` (default `0x000000000DaD0DE04D2B2D4a5A74581EBA94124A`) is the domain registry contract address.
- `overrides.defaultConduitKey` (default: the zero hash, meaning no conduit) is the conduit key used when you don't pass `conduitKey` to `createOrder`, `createBulkOrders`, `fulfillOrder` or `fulfillOrders`. With no conduit, approvals go to the Seaport contract itself.

### Use cases

Most of the main flows return a _use case_. When you create an order with `createOrder`, the library checks the offerer's balances and approvals for the order's `offer`. If the offerer still needs to approve an asset contract, the use case's `actions` include an approval action to run first, so the trade can succeed later. `executeAllActions` runs every action in order and returns the result of the last one.

## Examples

Each example is a TypeScript file in [`examples/`](examples) that CI type-checks against the library source, so it stays in step with the API.

- [`rpc-provider.ts`](examples/rpc-provider.ts) connects through a JSON-RPC endpoint such as Alchemy.
- [`browser-provider.ts`](examples/browser-provider.ts) connects through an injected browser wallet such as MetaMask.
- [`custom-signer.ts`](examples/custom-signer.ts) signs with a private key you hold.
- [`configuration.ts`](examples/configuration.ts) passes every setting from the list above.
- [`list-erc721.ts`](examples/list-erc721.ts) lists an ERC-721 for 10 ETH and fulfills the listing.
- [`offer-erc721.ts`](examples/offer-erc721.ts) offers 10 WETH for one ERC-721 and fulfills the offer.
- [`collection-offer.ts`](examples/collection-offer.ts) offers 10 WETH for any ERC-721 in a collection and fulfills it with a token the fulfiller picks.

Run `npm run typecheck:examples` to check them locally.

## Contributing

See [the contributing guide](./.github/CONTRIBUTING.md) for detailed instructions on how to get started with this project.

## Security

Found a vulnerability? Report it through OpenSea's Bugcrowd program at https://bugcrowd.com/engagements/opensea rather than opening a public issue. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) Copyright 2022 Ozone Networks, Inc.

[seaport-link]: https://github.com/ProjectOpenSea/seaport
[version-badge]: https://img.shields.io/github/package-json/v/ProjectOpenSea/seaport-js
[version-link]: https://github.com/ProjectOpenSea/seaport-js/releases
[npm-badge]: https://img.shields.io/npm/v/@opensea/seaport-js?color=red
[npm-link]: https://www.npmjs.com/package/@opensea/seaport-js
[ci-badge]: https://github.com/ProjectOpenSea/seaport-js/actions/workflows/main.yaml/badge.svg
[ci-link]: https://github.com/ProjectOpenSea/seaport-js/actions/workflows/main.yaml
[coverage-badge]: https://codecov.io/gh/ProjectOpenSea/seaport-js/branch/main/graph/badge.svg
[coverage-link]: https://codecov.io/gh/ProjectOpenSea/seaport-js
[license-badge]: https://img.shields.io/github/license/ProjectOpenSea/seaport-js
[license-link]: https://github.com/ProjectOpenSea/seaport-js/blob/main/LICENSE
[docs-badge]: https://img.shields.io/badge/Seaport.js-documentation-informational
[docs-link]: https://github.com/ProjectOpenSea/seaport-js/blob/main/README.md#getting-started
[discussions-badge]: https://img.shields.io/badge/Seaport.js-discussions-blueviolet
[discussions-link]: https://github.com/ProjectOpenSea/seaport-js/discussions
