import type {
  Account,
  Address,
  Hash,
  Hex,
  PublicClient,
  SignedAuthorizationList,
  Transport,
  WalletClient,
} from "viem"
import type { ItemType, OrderType, Side } from "./constants"

export type SeaportConfig = {
  /**
   * Reads chain state, simulates and estimates. Required.
   *
   * The chain and account are left open (`any`) on purpose: viem's client
   * types are invariant in both, so a client for a chain with its own
   * formatters (Base, Optimism, zkSync), or a wallet client extended with
   * public actions, would not fit `Chain | undefined` or `undefined`.
   */
  publicClient: PublicClient<Transport, any, any>

  /**
   * Signs orders and sends transactions. Optional: without one, orders can
   * still be built, hashed and checked, but not signed or sent.
   */
  walletClient?: WalletClient<Transport, any, any>

  /**
   * Seconds added to the latest block time when working out the amount of an
   * ascending-amount item to fill, because a fulfillment may be mined after
   * the price has moved. Defaults to 300.
   */
  ascendingAmountFulfillmentBuffer?: number

  /**
   * Whether order creation checks the offerer's balances and approvals and
   * returns approval actions. Defaults to true.
   */
  balanceAndApprovalChecksOnOrderCreation?: boolean

  /** Extra conduit key to conduit address mappings, added to the known ones. */
  conduitKeyToConduit?: Record<Hex, Address>

  /** The Seaport version in the EIP-712 domain. Defaults to "1.6". */
  seaportVersion?: string

  /** The Seaport contract. Defaults to the cross-chain Seaport 1.6 address. */
  seaportAddress?: Address

  /** The domain registry. Defaults to the cross-chain address. */
  domainRegistryAddress?: Address

  /**
   * The conduit key used when none is passed to createOrder,
   * createBulkOrders, fulfillOrder or fulfillOrders. Defaults to the zero
   * hash, which means no conduit (approvals go to Seaport itself).
   */
  defaultConduitKey?: Hex
}

/** The account that signs or sends: a viem `Account`, or an address the wallet client controls. */
export type AccountOption = Account | Address

export type OfferItem = {
  itemType: ItemType
  token: Address
  identifierOrCriteria: bigint
  startAmount: bigint
  endAmount: bigint
}

export type ConsiderationItem = OfferItem & {
  recipient: Address
}

export type Item = OfferItem | ConsiderationItem

export type OrderParameters = {
  offerer: Address
  zone: Address
  orderType: OrderType
  startTime: bigint
  endTime: bigint
  zoneHash: Hex
  salt: bigint
  offer: OfferItem[]
  consideration: ConsiderationItem[]
  totalOriginalConsiderationItems: bigint
  conduitKey: Hex
}

export type OrderComponents = OrderParameters & { counter: bigint }

export type Order = {
  parameters: OrderParameters
  signature: Hex
}

export type OrderWithCounter = {
  parameters: OrderComponents
  signature: Hex
}

export type AdvancedOrder = Order & {
  numerator: bigint
  denominator: bigint
  extraData: Hex
}

/** An item as JSON carries it: amounts, identifiers and times as decimal strings. */
export type OfferItemJson = Omit<
  OfferItem,
  "identifierOrCriteria" | "startAmount" | "endAmount"
> & {
  identifierOrCriteria: string
  startAmount: string
  endAmount: string
}

export type ConsiderationItemJson = OfferItemJson & { recipient: Address }

export type OrderComponentsJson = Omit<
  OrderComponents,
  | "offer"
  | "consideration"
  | "startTime"
  | "endTime"
  | "salt"
  | "totalOriginalConsiderationItems"
  | "counter"
> & {
  offer: OfferItemJson[]
  consideration: ConsiderationItemJson[]
  startTime: string
  endTime: string
  salt: string
  totalOriginalConsiderationItems: string
  counter: string
}

/** An order with its numbers as strings, safe to `JSON.stringify` and post to an API. */
export type OrderWithCounterJson = {
  parameters: OrderComponentsJson
  signature: Hex
}

/**
 * A number as an API may carry it: a JSON number, a decimal or 0x-prefixed hex
 * string, or a bigint.
 */
export type JsonNumberInput = number | string | bigint

/**
 * What `orderFromJson` reads. Every field is checked at runtime, so the types
 * take plain strings (as an API response has them) rather than `Address` and
 * `Hex`, and any number may be a JSON number, a string or a bigint.
 */
export type OfferItemJsonInput = {
  itemType: ItemType | JsonNumberInput
  token: string
  identifierOrCriteria: JsonNumberInput
  startAmount: JsonNumberInput
  endAmount: JsonNumberInput
}

export type ConsiderationItemJsonInput = OfferItemJsonInput & {
  recipient: string
}

export type OrderComponentsJsonInput = {
  offerer: string
  zone: string
  offer: OfferItemJsonInput[]
  consideration: ConsiderationItemJsonInput[]
  orderType: OrderType | JsonNumberInput
  startTime: JsonNumberInput
  endTime: JsonNumberInput
  zoneHash: string
  salt: JsonNumberInput
  conduitKey: string
  totalOriginalConsiderationItems: JsonNumberInput
  counter: JsonNumberInput
}

export type OrderWithCounterJsonInput = {
  parameters: OrderComponentsJsonInput
  signature: string
}

export type BasicErc721Item = {
  itemType: ItemType.ERC721
  token: Address
  identifier: bigint
}

export type Erc721ItemWithCriteria = {
  itemType: ItemType.ERC721
  token: Address
  amount?: bigint
  endAmount?: bigint
  // Used for criteria based items i.e. offering to buy 5 NFTs for a collection
} & ({ identifiers: bigint[] } | { criteria: Hex })

type Erc721Item = BasicErc721Item | Erc721ItemWithCriteria

export type BasicErc1155Item = {
  itemType: ItemType.ERC1155
  token: Address
  identifier: bigint
  amount: bigint
  endAmount?: bigint
}

export type Erc1155ItemWithCriteria = {
  itemType: ItemType.ERC1155
  token: Address
  amount: bigint
  endAmount?: bigint
} & ({ identifiers: bigint[] } | { criteria: Hex })

type Erc1155Item = BasicErc1155Item | Erc1155ItemWithCriteria

export type CurrencyItem = {
  /** An ERC20 token. Leave out, or pass the zero address, for the native token. */
  token?: Address
  amount: bigint
  endAmount?: bigint
}

export type CreateInputItem = Erc721Item | Erc1155Item | CurrencyItem

export type ConsiderationInputItem = CreateInputItem & { recipient?: Address }

export type TipInputItem = CreateInputItem & { recipient: Address }

export type Fee = {
  recipient: Address
  basisPoints: number
}

export type CreateOrderInput = {
  conduitKey?: Hex
  zone?: Address
  zoneHash?: Hex
  startTime?: bigint
  endTime?: bigint
  offer: readonly CreateInputItem[]
  consideration: readonly ConsiderationInputItem[]
  counter?: bigint
  /**
   * Each fee is charged on all the currency in the order, offer and
   * consideration together. Only the consideration's share is deducted from its
   * items. An order with no currency item carries no fees.
   */
  fees?: readonly Fee[]
  allowPartialFills?: boolean
  restrictedByZone?: boolean
  domain?: string
  salt?: bigint
}

export type CreateOrderOptions = {
  /** The account that signs and sends approvals. Defaults to the wallet client's account. */
  account?: AccountOption
  /**
   * The order's offerer. Defaults to the signing account. Set it to a
   * contract wallet whose owner signs for it (ERC-1271).
   */
  offerer?: Address
  /**
   * Approve only what the order needs instead of an unlimited approval. An
   * ERC1155 has no approval narrower than the whole collection, so it is still
   * approved with `setApprovalForAll`.
   */
  exactApproval?: boolean
}

export type InputCriteria = {
  identifier: bigint
  proof: Hex[]
}

export type OrderStatus = {
  isValidated: boolean
  isCancelled: boolean
  totalFilled: bigint
  totalSize: bigint
}

/** Transaction fields a caller can set on anything seaport-js sends. */
export type TransactionOverrides = {
  gas?: bigint
  gasPrice?: bigint
  maxFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
  nonce?: number
  value?: bigint
  /** EIP-7702 authorizations to send with the transaction. */
  authorizationList?: SignedAuthorizationList
}

/** Options for a method that sends one transaction. */
export type TransactionOptions = {
  /** The sending account. Defaults to the wallet client's account. */
  account?: AccountOption
  /** Hashed to a four byte tag and appended to the calldata. */
  domain?: string
  overrides?: TransactionOverrides
}

export type BuiltTransaction = {
  to: Address
  data: Hex
  value: bigint
  /** Present when the overrides carry one. */
  authorizationList?: SignedAuthorizationList
}

export type TransactionMethods<TResult = unknown> = {
  /** The transaction as it would be sent, calldata and value included. */
  buildTransaction: (overrides?: TransactionOverrides) => BuiltTransaction
  /** Runs the call with `eth_call` and returns the decoded result. */
  simulate: (overrides?: TransactionOverrides) => Promise<TResult>
  estimateGas: (overrides?: TransactionOverrides) => Promise<bigint>
  /**
   * Sends the transaction and returns its hash. Wait for it with
   * `publicClient.waitForTransactionReceipt({ hash })`.
   */
  transact: (overrides?: TransactionOverrides) => Promise<Hash>
}

/** How long to wait on each approval's receipt in `executeAllActions` and `executeApprovals`. */
export type ReceiptOptions = {
  /** Blocks to wait after inclusion. Defaults to 1. */
  confirmations?: number
  /** Milliseconds to wait per receipt before giving up. Defaults to viem's. */
  timeout?: number
}

export type ApprovalAction = {
  type: "approval"
  token: Address
  identifierOrCriteria: bigint
  itemType: ItemType
  operator: Address
  transactionMethods: TransactionMethods
}

export type ExchangeAction<T = unknown> = {
  type: "exchange"
  transactionMethods: TransactionMethods<T>
}

export type CreateOrderAction = {
  type: "create"
  /**
   * The fully built order, ready to sign or to validate onchain. Reading this
   * requests nothing from the wallet, unlike `createOrder()`.
   */
  orderComponents: OrderComponents
  /** The EIP-712 payload that `createOrder()` signs, as JSON. */
  getMessageToSign: () => Promise<string>
  createOrder: () => Promise<OrderWithCounter>
}

export type CreateBulkOrdersAction = {
  type: "createBulk"
  /**
   * The fully built orders, in input order, ready to sign or to validate
   * onchain. Reading this requests nothing from the wallet, unlike
   * `createBulkOrders()`.
   */
  orderComponents: OrderComponents[]
  getMessageToSign: () => Promise<string>
  createBulkOrders: () => Promise<OrderWithCounter[]>
}

export type TransactionAction = ApprovalAction | ExchangeAction

export type CreateOrderActions = readonly [
  ...ApprovalAction[],
  CreateOrderAction,
]

export type CreateBulkOrdersActions = readonly [
  ...ApprovalAction[],
  CreateBulkOrdersAction,
]

export type OrderExchangeActions<T> = readonly [
  ...ApprovalAction[],
  ExchangeAction<T>,
]

export type OrderUseCase<
  T extends CreateOrderAction | CreateBulkOrdersAction | ExchangeAction,
> = {
  actions: T extends CreateOrderAction
    ? CreateOrderActions
    : T extends CreateBulkOrdersAction
      ? CreateBulkOrdersActions
      : OrderExchangeActions<T extends ExchangeAction<infer U> ? U : never>
  /**
   * Sends each approval and waits for its receipt, then performs the final
   * action. An exchange resolves to its transaction hash.
   */
  executeAllActions: (
    options?: ReceiptOptions,
  ) => Promise<
    T extends CreateOrderAction
      ? OrderWithCounter
      : T extends CreateBulkOrdersAction
        ? OrderWithCounter[]
        : Hash
  >
  /**
   * Performs the approval transactions only, skipping the final action. Use
   * with a create action's `orderComponents` to build an order the offerer
   * approves onchain rather than by signature.
   */
  executeApprovals: (options?: ReceiptOptions) => Promise<void>
}

export type FulfillmentComponent = {
  orderIndex: bigint
  itemIndex: bigint
}

export type Fulfillment = {
  offerComponents: FulfillmentComponent[]
  considerationComponents: FulfillmentComponent[]
}

export type CriteriaResolver = {
  orderIndex: bigint
  side: Side
  index: bigint
  identifier: bigint
  criteriaProof: Hex[]
}

export type MatchOrdersFulfillment = Fulfillment

export type FulfillOrderDetails = {
  order: OrderWithCounter
  /** Units to fill, out of `getMaximumSizeForOrder(order)`. Leave out to fill what is left. */
  unitsToFill?: bigint
  offerCriteria?: InputCriteria[]
  considerationCriteria?: InputCriteria[]
  /**
   * Extra consideration items the fulfiller pays, such as a marketplace fee.
   * Amounts are for the whole order: Seaport scales them by the fill fraction,
   * and a tip that does not divide evenly throws `INEXACT_TIP`.
   */
  tips?: TipInputItem[]
  extraData?: Hex
}

export type FulfillOptions = TransactionOptions & {
  /** The conduit to source the fulfiller's approvals from. Defaults to `defaultConduitKey`. */
  conduitKey?: Hex
  /** Where the offer goes. Defaults to the fulfiller. */
  recipient?: Address
  /** Approve only what the fulfillment needs instead of an unlimited approval. */
  exactApproval?: boolean
}
