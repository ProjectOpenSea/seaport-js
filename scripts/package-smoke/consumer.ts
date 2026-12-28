// Type-checked against the built declarations (lib/*.d.ts and lib/*.d.cts)
// through the package's own exports map, as a consumer resolves them. See
// scripts/check-package.mjs, which runs tsc on the .mts and .cts copies.
import {
  type CreateOrderInput,
  ItemType,
  type OrderWithCounter,
  orderToJson,
  Seaport,
  SeaportError,
  type SeaportFunctionResult,
  type TimeBasedItemParams,
} from "@opensea/seaport-js"
import type { seaportAbi } from "@opensea/seaport-js/abi"
import {
  createPublicClient,
  createWalletClient,
  http,
  publicActions,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { base } from "viem/chains"

type IsAny<T> = 0 extends 1 & T ? true : false

// A declaration that lost its types (say, a seaport-core import left
// unresolved) collapses to any, which every assignment below would accept.
const seaportAbiIsTyped: IsAny<typeof seaportAbi> = false
const seaportIsTyped: IsAny<Seaport> = false

const seaport = new Seaport({
  publicClient: createPublicClient({ chain: base, transport: http() }),
})

// A wallet client extended with public actions, in both roles.
const combined = createWalletClient({
  chain: base,
  transport: http(),
  account: privateKeyToAccount(`0x${"11".repeat(32)}`),
}).extend(publicActions)
const seaportOnCombinedClient = new Seaport({
  publicClient: combined,
  walletClient: combined,
})

const input: CreateOrderInput = {
  offer: [
    {
      itemType: ItemType.ERC721,
      token: "0x0000000000000000000000000000000000000001",
      identifier: 1n,
    },
  ],
  consideration: [{ amount: 1n }],
}

const toJson = (order: OrderWithCounter) => orderToJson(order).parameters.salt

const fulfillBasicOrder: Extract<
  (typeof seaportAbi)[number],
  { type: "function" }
>["name"] = "fulfillBasicOrder"

// Types that appear in public signatures have to be importable.
const validated: SeaportFunctionResult<"validate"> = true
const ascendingBuffer: TimeBasedItemParams["ascendingAmountTimestampBuffer"] = 300

export const used = [
  validated,
  ascendingBuffer,
  seaportAbiIsTyped,
  seaportIsTyped,
  seaport.seaportAddress,
  seaportOnCombinedClient,
  input,
  toJson,
  fulfillBasicOrder,
  SeaportError,
]
