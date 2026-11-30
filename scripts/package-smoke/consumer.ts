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
} from "@opensea/seaport-js"
import type { seaportAbi } from "@opensea/seaport-js/abi"
import { createPublicClient, http } from "viem"
import { base } from "viem/chains"

type IsAny<T> = 0 extends 1 & T ? true : false

// A declaration that lost its types (say, a seaport-core import left
// unresolved) collapses to any, which every assignment below would accept.
const seaportAbiIsTyped: IsAny<typeof seaportAbi> = false
const seaportIsTyped: IsAny<Seaport> = false

const seaport = new Seaport({
  publicClient: createPublicClient({ chain: base, transport: http() }),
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

export const used = [
  seaportAbiIsTyped,
  seaportIsTyped,
  seaport.seaportAddress,
  input,
  toJson,
  fulfillBasicOrder,
  SeaportError,
]
