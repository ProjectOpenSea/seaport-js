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
  - [Values](#values)
  - [Configuration](#configuration)
  - [Use cases](#use-cases)
  - [Exports](#exports)
- [Examples](#examples)
- [Contributing](#contributing)
- [Security](#security)

## Synopsis

This is a TypeScript library to help interface with Seaport. It includes various helper methods and constants that makes interfacing with Seaport easier. These include creating orders, fulfilling orders, doing the necessary balance and approval checks, and more. We recommend taking a look at the [Seaport][seaport-link] docs to get a better understanding of how the Seaport marketplace works.

Seaport.js talks to the Seaport contracts directly and knows nothing about OpenSea. To list, buy, or make offers on OpenSea, use the [OpenSea SDK](https://github.com/ProjectOpenSea/opensea-sdk) (`@opensea/sdk`) instead. It builds on this library and also handles the OpenSea API, including posting orders and fetching listings and offers.

## Installation

Seaport.js runs on [viem](https://viem.sh) 2.24 or newer, which is a peer dependency. Node.js 22 or newer is required.

```console
npm install @opensea/seaport-js viem
```

The package ships ESM and CommonJS builds.

## Getting started

Create a `Seaport` instance from a viem public client, plus a wallet client when you need to sign orders or send transactions:

```ts
import { Seaport } from "@opensea/seaport-js"
import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"

const transport = http("https://<network>.g.alchemy.com/v2/YOUR-API-KEY")

const seaport = new Seaport({
  publicClient: createPublicClient({ chain: mainnet, transport }),
  walletClient: createWalletClient({
    chain: mainnet,
    transport,
    account: privateKeyToAccount(PRIVATE_KEY),
  }),
})
```

The public client does every read: balances, approvals, counters, order status, simulations and gas estimates. When its `chain` has a Multicall3 address (most chains in `viem/chains` have one), each create or fulfill call sends its contract reads as one Multicall3 call; otherwise they go out in parallel. To also batch the remaining JSON-RPC calls (the native balance, the block, the chain id), create the transport with `http(url, { batch: true })`. The wallet client signs orders and sends transactions; without one, you can still build, hash and check orders. Methods that sign or send act as the wallet client's account unless you pass `account` (an address or a viem `Account`).

To connect through a browser wallet, see [Examples](#examples). The public methods and their parameters are documented in [`src/seaport.ts`](src/seaport.ts).

### Values

Amounts, token identifiers, times, salts and counters are `bigint`. Addresses are viem `Address` values and byte strings (`zoneHash`, `conduitKey`, signatures, proofs) are `Hex`. Orders that seaport-js returns use the same types, so convert them before `JSON.stringify` with `orderToJson`, and read an order from JSON (for example an API response) with `orderFromJson`.

### Configuration

Besides `publicClient` and `walletClient`, the constructor takes optional settings. Every setting has a default, so you only pass the ones you want to change. [`examples/configuration.ts`](examples/configuration.ts) shows each of them in use.

- `ascendingAmountFulfillmentBuffer` (default `300`) is the number of seconds added to the current block time when computing how much to pay for an item whose amount rises over time, so the fill still covers it if the transaction confirms later.
- `balanceAndApprovalChecksOnOrderCreation` (default `true`) turns the offerer's balance and approval checks in `createOrder` and `createBulkOrders` on or off. When `false`, both skip the checks and return no approval actions.
- `conduitKeyToConduit` (default: the OpenSea conduit only) adds mappings from conduit key to conduit address. Add one for each custom conduit you use, so approvals are checked against the right address.
- `seaportAddress` (default `0x0000000000000068F116a894984e2DB1123eB395`) is the Seaport contract address. The default is Seaport 1.6, deployed at the same address on every supported chain.
- `seaportVersion` (default `"1.6"`) is the Seaport version in the EIP-712 domain used for signing. Set it to match `seaportAddress`.
- `domainRegistryAddress` (default `0x000000000DaD0DE04D2B2D4a5A74581EBA94124A`) is the domain registry contract address.
- `defaultConduitKey` (default: the zero hash, meaning no conduit) is the conduit key used when you don't pass `conduitKey` to `createOrder`, `createBulkOrders`, `fulfillOrder` or `fulfillOrders`. With no conduit, approvals go to the Seaport contract itself.

### Use cases

Most of the main flows return a _use case_. When you create an order with `createOrder`, the library checks the offerer's balances and approvals for the order's `offer`. If the offerer still needs to approve an asset contract, the use case's `actions` include an approval action to run first, so the trade can succeed later. `executeAllActions` runs every action in order, waiting for each approval to be mined, and returns the result of the last one: the signed order for a create, or the transaction hash for a fulfillment.

```ts
const hash = await (await seaport.fulfillOrder({ order })).executeAllActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
```

`waitForTransactionReceipt` does not throw when the transaction reverted, so check `status`. Both take optional `{ confirmations, timeout }` for the approval receipts.

`executeAllActions` sends the approvals and the fulfillment without asking again, for whatever the order says. When an order comes from an API or another party, show its offer, consideration and recipients to the user (or check them in code) before calling it. `orderFromJson` checks that an order is well-formed, not that its terms are what you expect.

To create an order the offerer approves onchain instead of by signature, as a smart contract wallet may have to, run `executeApprovals()` and then send `validate([{ parameters: orderComponents, signature: "0x" }])` with the create action's `orderComponents`, from the offerer's account. Neither asks the wallet for a signature.

Each transaction action has `transactionMethods` with `transact()` (send, resolves to the hash), `simulate()`, `estimateGas()` and `buildTransaction()`. A Seaport revert is thrown as viem's `ContractFunctionExecutionError`, whose `ContractFunctionRevertedError` cause names the Seaport error. When one of the library's own checks fails first (an unknown conduit, a missing balance, an order already filled), it throws a `SeaportError` with a `code` to branch on.

To cancel particular orders, pass their `parameters` to `cancelOrders()`. To invalidate orders signed under an offerer's previous counter, use `bulkCancelOrders()`. A counter change does not mark every old order hash as cancelled in `getOrderStatus()`; use `getCounter()` to read the new counter. Wait for a successful transaction receipt before updating your application. See [`examples/cancel-orders.ts`](examples/cancel-orders.ts).

### Exports

- `@opensea/seaport-js` has `Seaport`, the types, the constants (`ItemType`, `OrderType`, Seaport and conduit addresses, `EIP_712_ORDER_TYPE`) and helpers such as `getOrderHash`, `getMaximumSizeForOrder`, `generateRandomSalt`, `MerkleTree`, `orderToJson` and `orderFromJson`, and `SeaportError`.
- `@opensea/seaport-js/abi` has `seaportAbi`, `conduitControllerAbi`, `conduitAbi`, `domainRegistryAbi`, `erc20Abi`, `erc721Abi` and `erc1155Abi`, typed `as const` for use with viem.

## Examples

Each example is a TypeScript file in [`examples/`](examples) that CI type-checks against the library source, so it stays in step with the API.

- [`rpc-provider.ts`](examples/rpc-provider.ts) connects to a JSON-RPC node that holds its own accounts, such as a local anvil node. The examples below that trade tokens use it with a mainnet fork; the file has the command.
- [`browser-provider.ts`](examples/browser-provider.ts) connects through an injected browser wallet such as MetaMask.
- [`custom-signer.ts`](examples/custom-signer.ts) signs with a private key you hold.
- [`configuration.ts`](examples/configuration.ts) passes every setting from the list above.
- [`list-erc721.ts`](examples/list-erc721.ts) lists an ERC-721 for 10 ETH and fulfills the listing.
- [`offer-erc721.ts`](examples/offer-erc721.ts) offers 10 WETH for one ERC-721 and fulfills the offer.
- [`collection-offer.ts`](examples/collection-offer.ts) offers 10 WETH for any ERC-721 in a collection and fulfills it with a token the fulfiller picks.
- [`bulk-listing.ts`](examples/bulk-listing.ts) lists three ERC-721s for 10 ETH each with one signature and fulfills one of them.
- [`partial-fill-erc1155.ts`](examples/partial-fill-erc1155.ts) lists ten units of an ERC-1155 that can be bought in parts, then buys three of them with a marketplace tip.
- [`cancel-orders.ts`](examples/cancel-orders.ts) cancels a specific order or invalidates previously signed orders by changing the offerer's counter, then reads the result.
- [`order-json.ts`](examples/order-json.ts) serializes an order to JSON and restores its bigint fields without losing precision or changing its order hash. It can run without a wallet or RPC connection: `npx tsx --tsconfig examples/tsconfig.json examples/order-json.ts`.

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
