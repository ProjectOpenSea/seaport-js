import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  getTypesForEIP712Domain,
  type Hex,
  HttpRequestError,
  hashTypedData,
  isAddressEqual,
  LimitExceededRpcError,
  parseSignature,
  ResourceUnavailableRpcError,
  recoverAddress,
  serializeCompactSignature,
  serializeTypedData,
  signatureToCompactSignature,
  size,
  TimeoutError,
  WebSocketRequestError,
  zeroAddress,
  zeroHash,
} from "viem"
import { domainRegistryAbi, seaportAbi } from "./abi"
import {
  CROSS_CHAIN_SEAPORT_V1_6_ADDRESS,
  DOMAIN_REGISTRY_ADDRESS,
  EIP_712_ORDER_TYPE,
  ItemType,
  KNOWN_CONDUIT_KEYS_TO_CONDUIT,
  MAX_INT,
  NO_CONDUIT,
  OrderType,
  SEAPORT_CONTRACT_NAME,
  SEAPORT_CONTRACT_VERSION_V1_6,
} from "./constants"
import { SeaportError } from "./errors"
import type {
  AccountOption,
  AdvancedOrder,
  ApprovalAction,
  CreateBulkOrdersAction,
  CreateOrderAction,
  CreateOrderInput,
  CreateOrderOptions,
  CriteriaResolver,
  ExchangeAction,
  FulfillOptions,
  FulfillOrderDetails,
  MatchOrdersFulfillment,
  OfferItem,
  Order,
  OrderComponents,
  OrderStatus,
  OrderUseCase,
  OrderWithCounter,
  SeaportConfig,
  TransactionMethods,
  TransactionOptions,
  TransactionOverrides,
} from "./types"
import { getApprovalActions, getApprovalDedupKey } from "./utils/approval"
import {
  type BalancesAndApprovals,
  getBalancesAndApprovals,
  getInsufficientBalanceAndApprovalAmounts,
  type InsufficientApprovals,
  validateOfferBalancesAndApprovals,
} from "./utils/balanceAndApprovalCheck"
import { getBulkOrderTree } from "./utils/eip712/bulk-orders"
import {
  assertNoNativeOffer,
  assertUnitsToFillIsPositive,
  type FulfillOrdersMetadata,
  fulfillAvailableOrders,
  fulfillBasicOrder,
  fulfillStandardOrder,
  hasExtraData,
  hasOrderExpired,
  mapTipsToConsiderationItems,
  offerItemsLandWithFulfiller,
  type SeaportFunctionResult,
  scaleOrderStatusToMaxUnits,
  shouldUseBasicFulfill,
  validateAndSanitizeFromOrderStatus,
} from "./utils/fulfill"
import { getOrderHash, toTypedOrderComponents } from "./utils/hash"
import {
  getMaximumSizeForOrder,
  getSummedTokenAndIdentifierAmounts,
  isCurrencyItem,
  isErc20Item,
} from "./utils/item"
import {
  areAllCurrenciesSame,
  deductFees,
  feeToConsiderationItem,
  freezeOrderComponents,
  generateRandomSalt,
  mapInputItemToOfferItem,
  totalItemsAmount,
} from "./utils/order"
import { batchReads, type Reader } from "./utils/reads"
import { isExecutionRevert } from "./utils/revert"
import {
  assertSameChain,
  type Clients,
  executeAllActions,
  executeApprovals,
  getTransactionMethods,
} from "./utils/usecase"

/** The Seaport errors that mean an order's signature no longer holds. */
const SIGNATURE_REJECTIONS = new Set([
  "InvalidSigner",
  "InvalidSignature",
  "BadContractSignature",
  "BadSignatureV",
])

/**
 * Whether a revert from `validate` rejects the signature. Seaport passes on an
 * ERC-1271 wallet's own revert data, so a wallet that reverts instead of
 * returning a non-magic value (Safe does) surfaces as `Error(string)` or as an
 * error Seaport's ABI does not know. Seaport itself only uses custom errors.
 */
const isSignatureRejection = ({ data, raw }: ContractFunctionRevertedError) => {
  if (data) {
    return (
      data.errorName === "Error" || SIGNATURE_REJECTIONS.has(data.errorName)
    )
  }
  return raw !== undefined && raw !== "0x"
}

/** How many domains getDomains reads at once when it falls back to one index at a time. */
const DOMAIN_READ_BATCH = 50

/**
 * Whether a call failed in transport (HTTP, timeout, rate limit) rather than in
 * execution. An execution failure includes a revert and running out of gas,
 * which is how a registry read too large for memory fails.
 */
const isTransportFailure = (error: unknown) =>
  error instanceof BaseError &&
  Boolean(
    error.walk(
      e =>
        e instanceof HttpRequestError ||
        e instanceof TimeoutError ||
        e instanceof LimitExceededRpcError ||
        e instanceof ResourceUnavailableRpcError ||
        e instanceof WebSocketRequestError ||
        // A rate limit sent as a JSON-RPC error in an HTTP 200 response.
        (e as { code?: unknown }).code === 429,
    ),
  )

/** Seaport verifies bulk order trees up to height 24. */
const MAX_BULK_ORDERS = 2 ** 24

/**
 * A bulk signature covers a tree of up to 2^24 orders. An empty batch would
 * ask the wallet to sign a tree of zero-filled placeholder orders.
 */
const assertBulkOrderCount = (count: number) => {
  if (count === 0) {
    throw new SeaportError(
      "INVALID_BULK_ORDER",
      "A bulk order needs at least one order.",
    )
  }
  if (count > MAX_BULK_ORDERS) {
    throw new SeaportError(
      "INVALID_BULK_ORDER",
      `A bulk order holds at most ${MAX_BULK_ORDERS} orders, the size of Seaport's largest bulk order tree (height 24).`,
    )
  }
}

const accountAddress = (account: AccountOption): Address =>
  typeof account === "string" ? account : account.address

export class Seaport {
  readonly publicClient: SeaportConfig["publicClient"]

  readonly walletClient: SeaportConfig["walletClient"]

  /** The Seaport contract this instance talks to. */
  readonly seaportAddress: Address

  /** The domain registry this instance talks to. */
  readonly domainRegistryAddress: Address

  private readonly config: {
    ascendingAmountFulfillmentBuffer: number
    balanceAndApprovalChecksOnOrderCreation: boolean
    conduitKeyToConduit: Record<string, Address>
    seaportVersion: string
  }

  private readonly defaultConduitKey: Hex

  /**
   * @param config.publicClient - Reads chain state, simulates and estimates gas.
   * @param config.walletClient - Signs orders and sends transactions. Optional for read-only use.
   * @param config.ascendingAmountFulfillmentBuffer - Seconds added to the latest block time when computing
   *   the amount of an ascending-amount item to fill. Defaults to 300.
   * @param config.balanceAndApprovalChecksOnOrderCreation - Whether order creation checks the offerer's
   *   balances and approvals and returns approval actions. Defaults to true.
   * @param config.conduitKeyToConduit - Extra conduit key to conduit address mappings, added to the known ones.
   * @param config.seaportVersion - The Seaport version in the EIP-712 domain. Defaults to "1.6".
   * @param config.seaportAddress - The Seaport contract. Defaults to the cross-chain Seaport 1.6 address.
   * @param config.domainRegistryAddress - The domain registry. Defaults to the cross-chain address.
   * @param config.defaultConduitKey - The conduit key used when none is passed to createOrder,
   *   createBulkOrders, fulfillOrder or fulfillOrders. Defaults to the zero hash (no conduit).
   */
  public constructor({
    publicClient,
    walletClient,
    // Five minute buffer
    ascendingAmountFulfillmentBuffer = 300,
    balanceAndApprovalChecksOnOrderCreation = true,
    conduitKeyToConduit,
    seaportVersion = SEAPORT_CONTRACT_VERSION_V1_6,
    seaportAddress = CROSS_CHAIN_SEAPORT_V1_6_ADDRESS,
    domainRegistryAddress = DOMAIN_REGISTRY_ADDRESS,
    defaultConduitKey = NO_CONDUIT,
  }: SeaportConfig) {
    if (!publicClient) {
      throw new SeaportError(
        "MISSING_PUBLIC_CLIENT",
        "Seaport needs a publicClient to read from the chain.",
      )
    }

    this.publicClient = publicClient
    this.walletClient = walletClient
    this.seaportAddress = seaportAddress
    this.domainRegistryAddress = domainRegistryAddress
    this.defaultConduitKey = defaultConduitKey

    this.config = {
      ascendingAmountFulfillmentBuffer,
      balanceAndApprovalChecksOnOrderCreation,
      // Keyed lower case so a conduit key still resolves when it arrives in a
      // different hex case; see _getConduit.
      conduitKeyToConduit: Object.fromEntries(
        Object.entries<Address>({
          ...KNOWN_CONDUIT_KEYS_TO_CONDUIT,
          [NO_CONDUIT]: seaportAddress,
          ...conduitKeyToConduit,
        }).map(([key, conduit]) => [key.toLowerCase(), conduit]),
      ),
      seaportVersion,
    }
  }

  private get clients(): Clients {
    return { publicClient: this.publicClient, walletClient: this.walletClient }
  }

  /**
   * The account a call acts as: the one passed in, else the wallet client's.
   * Throws when there is neither, since every caller needs an address.
   */
  private _getAccount(account?: AccountOption): AccountOption {
    const resolved = this._resolveAccount(account)
    if (!resolved) {
      throw new SeaportError(
        "MISSING_ACCOUNT",
        "No account to act as. Pass `account`, or create the walletClient with an account.",
      )
    }
    return resolved
  }

  /**
   * The account passed in, else the wallet client's. An address that is the
   * wallet client's own account resolves to that account object, so a local
   * (private key) account keeps signing locally. viem would otherwise treat the
   * bare address as a JSON-RPC account and ask the node to sign, which a hosted
   * node refuses; 5.x always signed with the configured signer.
   */
  private _resolveAccount(account?: AccountOption): AccountOption | undefined {
    const own = this.walletClient?.account
    if (
      typeof account === "string" &&
      own &&
      isAddressEqual(account, own.address)
    ) {
      return own
    }
    return account ?? own
  }

  private _requireWalletClient() {
    if (!this.walletClient) {
      throw new SeaportError(
        "MISSING_WALLET_CLIENT",
        "Signing needs a walletClient. Pass one to the Seaport constructor.",
      )
    }
    return this.walletClient
  }

  /**
   * Returns a use case that will create an order.
   * The use case will contain the list of actions necessary to finish creating an order.
   * The list of actions will either be an approval if approvals are necessary
   * or a signature request that will then be supplied into the final Order struct, ready to be fulfilled.
   *
   * @param input
   * @param input.conduitKey The conduit key to derive where to source your approvals from. Defaults to the
   *                         `defaultConduitKey` setting, which is zero (Seaport itself) unless configured.
   * @param input.zone The zone of the order. Defaults to the zero address.
   * @param input.zoneHash A hash the zone receives with each fill. Defaults to the zero hash.
   * @param input.startTime The start time of the order. Defaults to the local clock's current unix time. Seaport compares
   *                        it with the block time, so a fill right after creation can revert with `InvalidTime` when
   *                        the chain is behind; pass an earlier time to avoid that.
   * @param input.endTime The end time of the order. Defaults to "never end".
   *                      It is HIGHLY recommended to pass in an explicit end time
   * @param input.offer The items you are willing to offer. This is a condensed version of the Seaport struct OfferItem for convenience.
   *                    An NFT item with `identifiers: []` matches any token in the collection (a collection offer), so
   *                    check that a filtered list of identifiers is not empty before passing it.
   * @param input.consideration The items that will go to their respective recipients upon receiving your offer.
   * @param input.counter The counter from which to create the order with. Automatically fetched from the contract if not provided
   * @param input.allowPartialFills Whether to allow the order to be partially filled
   * @param input.restrictedByZone Whether the order should be restricted by zone. Needs a `zone`: Seaport asks it to
   *                               authorize every fill, so a restricted order without one throws
   * @param input.fees Convenience array to apply fees onto the order. The fees will be deducted from the
   *                   existing consideration items and then tacked on as new consideration items
   * @param input.domain An optional domain to be hashed and included in the first four bytes of the random salt.
   * @param input.salt Arbitrary salt. If not passed in, a random salt will be generated with the first four bytes being the domain hash or empty.
   * @param options.account The account that signs, and sends any approvals. Defaults to the wallet client's account.
   * @param options.offerer The order's offerer. Defaults to the signing account; set it for a contract wallet whose owner signs.
   * @param options.exactApproval Approve only what the order needs instead of an unlimited approval.
   * @returns a use case containing the list of actions needed to be performed in order to create the order
   */
  public async createOrder(
    input: CreateOrderInput,
    { account, offerer, exactApproval = false }: CreateOrderOptions = {},
  ): Promise<OrderUseCase<CreateOrderAction>> {
    const signer = this._getAccount(account)
    const offererAddress = offerer ?? accountAddress(signer)

    const { orderComponents: builtComponents, approvalActions } =
      await this._formatOrder(
        signer,
        offererAddress,
        exactApproval,
        input,
        batchReads(this.publicClient),
      )

    // Frozen because this same object is both exposed on the action and signed
    // below; see freezeOrderComponents.
    const orderComponents = freezeOrderComponents(builtComponents)

    const createOrderAction = {
      type: "create",
      orderComponents,
      getMessageToSign: () => {
        return this._getMessageToSign(orderComponents)
      },
      createOrder: async () => {
        const signature = await this.signOrder(orderComponents, {
          account: signer,
        })

        return {
          parameters: orderComponents,
          signature,
        }
      },
    } as const

    const actions = [...approvalActions, createOrderAction] as const

    return {
      actions,
      executeAllActions: options =>
        executeAllActions(
          actions,
          this.publicClient,
          options,
        ) as Promise<OrderWithCounter>,
      executeApprovals: options =>
        executeApprovals(actions, this.publicClient, options),
    }
  }

  /**
   * Returns a use case that will create bulk orders.
   * The use case will contain the list of actions necessary to finish creating the orders.
   * The list of actions will either be an approval if approvals are necessary
   * or a signature request that will then be supplied into the final orders, ready to be fulfilled.
   *
   * @param createOrderInput See {@link createOrder} for more details about the input parameters.
   * @param options See {@link createOrder}. `offerer` is the offerer of every order.
   * @returns a use case containing the list of actions needed to be performed in order to create the orders
   */
  public async createBulkOrders(
    createOrderInput: CreateOrderInput[],
    { account, offerer, exactApproval = false }: CreateOrderOptions = {},
  ): Promise<OrderUseCase<CreateBulkOrdersAction>> {
    assertBulkOrderCount(createOrderInput.length)

    const signer = this._getAccount(account)
    // Same as createOrder: the offerer differs from the signer when a contract
    // wallet's owner signs on its behalf.
    const offererAddress = offerer ?? accountAddress(signer)
    // Every order's reads go out together, and the counter, when an input
    // leaves it out, is read once for all of them.
    const reader = batchReads(this.publicClient)
    const offererCounter = createOrderInput.every(
      ({ counter }) => counter !== undefined,
    )
      ? undefined
      : this._readCounter(offererAddress, reader)
    // Awaited in _formatOrder; this only keeps a rejection from going
    // unhandled when every order fails before reaching it.
    offererCounter?.catch(() => {})

    const allOrderComponents: OrderComponents[] = []

    // An ERC20 allowance is shared by every order in the batch that spends
    // through the same operator, so ERC20 approvals are computed from the
    // batch's summed offer per operator. Checking orders one at a time misses
    // a batch whose existing allowance covers each order but not their total.
    // NFT approvals are not additive across orders: an ERC721 approved by id
    // (`getApproved`) has an approvedAmount of 1, so summing two listings of
    // the same token would ask for 2 and treat it as unapproved.
    const erc20OffersByOperator = new Map<
      string,
      {
        operator: Address
        offer: OfferItem[]
        balancesAndApprovals: BalancesAndApprovals
      }
    >()
    const nonErc20InsufficientApprovals: InsufficientApprovals = []

    // Built concurrently; the batch's approval actions are computed below from
    // per-order NFT approvals and per-operator summed ERC20 offers, so the
    // per-order actions are not built at all.
    const formattedOrders = await Promise.all(
      createOrderInput.map(input =>
        this._formatOrder(
          signer,
          offererAddress,
          exactApproval,
          input,
          reader,
          { buildApprovalActions: false, counter: offererCounter },
        ),
      ),
    )

    for (const {
      orderComponents,
      insufficientApprovals,
      operator,
      balancesAndApprovals,
    } of formattedOrders) {
      // Frozen because these same objects are both exposed on the action and
      // signed below; see freezeOrderComponents.
      allOrderComponents.push(freezeOrderComponents(orderComponents))

      if (operator === undefined) {
        continue
      }

      for (const approval of insufficientApprovals) {
        if (!isErc20Item(approval.itemType)) {
          nonErc20InsufficientApprovals.push(approval)
        }
      }

      const erc20Offer = orderComponents.offer.filter(({ itemType }) =>
        isErc20Item(itemType),
      )
      if (erc20Offer.length > 0) {
        const batch = erc20OffersByOperator.get(operator.toLowerCase()) ?? {
          operator,
          offer: [],
          balancesAndApprovals: [],
        }
        batch.offer.push(...erc20Offer)
        batch.balancesAndApprovals.push(
          ...balancesAndApprovals.filter(({ itemType }) =>
            isErc20Item(itemType),
          ),
        )
        erc20OffersByOperator.set(operator.toLowerCase(), batch)
      }
    }

    // An ERC721 token holds one approved address, so approving it for one
    // operator takes it from another. An approval for all is not affected.
    if (
      exactApproval &&
      nonErc20InsufficientApprovals.some(
        approval =>
          approval.itemType === ItemType.ERC721 &&
          formattedOrders.some(
            ({ operator, balancesAndApprovals }) =>
              operator !== undefined &&
              !isAddressEqual(operator, approval.operator) &&
              balancesAndApprovals.some(
                item =>
                  item.itemType === ItemType.ERC721 &&
                  isAddressEqual(item.token, approval.token) &&
                  item.identifierOrCriteria === approval.identifierOrCriteria &&
                  item.approvedAmount < MAX_INT,
              ),
          ),
      )
    ) {
      throw new SeaportError(
        "EXACT_APPROVAL_UNAVAILABLE",
        "Exact approval is not available when a bulk order lists the same ERC721 token through different conduits: a token has one approved address, so the last approval would replace the others. Approve the collection first, use one conduit, or create the orders without exactApproval.",
      )
    }

    const erc20InsufficientApprovals = [
      ...erc20OffersByOperator.values(),
    ].flatMap(
      ({ operator, offer, balancesAndApprovals }) =>
        getInsufficientBalanceAndApprovalAmounts({
          balancesAndApprovals,
          tokenAndIdentifierAmounts: getSummedTokenAndIdentifierAmounts({
            items: offer,
            criterias: [],
          }),
          operator,
        }).insufficientApprovals,
    )

    const batchInsufficientApprovals = [
      ...nonErc20InsufficientApprovals,
      ...erc20InsufficientApprovals,
    ]

    this._assertSignerCanApprove(
      signer,
      offererAddress,
      batchInsufficientApprovals,
    )

    // getApprovalActions keeps the last of a set of duplicates. Keep the first,
    // so a collection-wide approval names the first order's token.
    const seenApprovalKeys = new Set<string>()
    const allApprovalActions = getApprovalActions(
      batchInsufficientApprovals.filter(approval => {
        const key = getApprovalDedupKey(approval, exactApproval)
        if (seenApprovalKeys.has(key)) {
          return false
        }
        seenApprovalKeys.add(key)
        return true
      }),
      exactApproval,
      this.clients,
      signer,
    )

    // The array itself too, so a caller cannot reorder or drop an order after
    // reading it; the signature covers the batch in this exact order.
    Object.freeze(allOrderComponents)

    const createBulkOrdersAction = {
      type: "createBulk",
      orderComponents: allOrderComponents,
      getMessageToSign: () => {
        return this._getBulkMessageToSign(allOrderComponents)
      },
      createBulkOrders: async () => {
        return this.signBulkOrder(allOrderComponents, { account: signer })
      },
    } as const

    const actions = [...allApprovalActions, createBulkOrdersAction] as const

    return {
      actions,
      executeAllActions: options =>
        executeAllActions(actions, this.publicClient, options) as Promise<
          OrderWithCounter[]
        >,
      executeApprovals: options =>
        executeApprovals(actions, this.publicClient, options),
    }
  }

  /**
   * Formats an order for creation.
   */
  private async _formatOrder(
    signer: AccountOption,
    offerer: Address,
    exactApproval: boolean,
    {
      conduitKey = this.defaultConduitKey,
      zone = zeroAddress,
      zoneHash = zeroHash,
      startTime = BigInt(Math.floor(Date.now() / 1000)),
      endTime = MAX_INT,
      offer,
      consideration,
      counter,
      allowPartialFills,
      restrictedByZone,
      fees,
      domain,
      salt,
    }: CreateOrderInput,
    reader: Reader,
    {
      buildApprovalActions = true,
      counter: sharedCounter,
    }: { buildApprovalActions?: boolean; counter?: Promise<bigint> } = {},
  ) {
    const offerItems = offer.map(mapInputItemToOfferItem)
    const considerationItems = [
      ...consideration.map(consideration => ({
        ...mapInputItemToOfferItem(consideration),
        recipient: consideration.recipient ?? offerer,
      })),
    ]

    if (
      [...offerItems, ...considerationItems].some(
        ({ startAmount, endAmount }) => startAmount < 0n || endAmount < 0n,
      )
    ) {
      throw new SeaportError(
        "INVALID_AMOUNT",
        "Item amounts cannot be negative",
      )
    }

    // Seaport rejects each of these only when the order is filled: a zero item
    // with MissingItemAmount and an ERC721 amount other than 1 with
    // InvalidERC721TransferAmount.
    for (const { itemType, startAmount, endAmount } of [
      ...offerItems,
      ...considerationItems,
    ]) {
      if (startAmount === 0n && endAmount === 0n) {
        throw new SeaportError(
          "INVALID_AMOUNT",
          "An item amount cannot be zero at both the start and the end of the order",
        )
      }
      if (
        itemType === ItemType.ERC721 &&
        (startAmount !== 1n || endAmount !== 1n)
      ) {
        throw new SeaportError(
          "INVALID_AMOUNT",
          "The amount of an ERC721 item must be 1",
        )
      }
    }

    if (endTime <= startTime) {
      throw new SeaportError(
        "INVALID_TIME",
        `The order's endTime (${endTime}) must be after its startTime (${startTime}). Both are Unix timestamps in seconds.`,
      )
    }

    if (
      fees?.length &&
      !areAllCurrenciesSame({
        offer: offerItems,
        consideration: considerationItems,
      })
    ) {
      throw new SeaportError(
        "MIXED_CURRENCIES",
        "All currency tokens in the order must be the same token when applying fees",
      )
    }

    const currencies = [...offerItems, ...considerationItems].filter(
      isCurrencyItem,
    )

    const totalCurrencyAmount = totalItemsAmount(currencies)

    const orderType = this._getOrderTypeFromOrderOptions({
      allowPartialFills,
      restrictedByZone,
    })

    // Seaport asks the zone to authorize every fill of a restricted order made
    // by anyone other than the zone itself, offerer included. The zero address
    // answers nothing, so such an order could be signed but never filled.
    if (restrictedByZone && isAddressEqual(zone, zeroAddress)) {
      throw new SeaportError(
        "MISSING_ZONE",
        "A restricted order needs a zone: Seaport asks the zone to authorize every fill, so with no zone no one can fill it. Pass `zone`, or leave out `restrictedByZone`.",
      )
    }

    // Deducting a fee can take a small price item to zero (its 1 wei can be the
    // unit a fee needs), and Seaport rejects a zero-amount item with
    // MissingItemAmount. Its recipient is owed nothing either way, so drop it.
    const deductedConsiderationItems = deductFees(
      considerationItems,
      fees,
    ).filter(
      ({ startAmount, endAmount }, index) =>
        startAmount !== 0n ||
        endAmount !== 0n ||
        (considerationItems[index].startAmount === 0n &&
          considerationItems[index].endAmount === 0n),
    )

    const considerationItemsWithFees = [
      ...deductedConsiderationItems,
      ...(currencies.length
        ? (fees
            ?.map(fee =>
              feeToConsiderationItem({
                fee,
                token: currencies[0].token,
                baseAmount: totalCurrencyAmount.startAmount,
                baseEndAmount: totalCurrencyAmount.endAmount,
              }),
            )
            // A fee small enough to floor to zero on both ends carries nothing,
            // and Seaport rejects a zero-amount item with MissingItemAmount, so
            // including it would leave the order permanently unfulfillable. An
            // item that is only zero at one end still pays over the rest of its
            // range and is kept.
            .filter(
              ({ startAmount, endAmount }) =>
                startAmount > 0n || endAmount > 0n,
            ) ?? [])
        : []),
    ]

    // A criteria item resolves to one ERC721 token per fill, and Seaport
    // rejects any other transfer amount with InvalidERC721TransferAmount. So a
    // criteria item of amount N above 1 can only be filled one token per fill,
    // which needs partial fills and amounts, fees included, that split the
    // order into exactly N units. Amounts that change over time are not checked.
    const isPartialOrder =
      orderType === OrderType.PARTIAL_OPEN ||
      orderType === OrderType.PARTIAL_RESTRICTED
    let orderUnits: bigint | undefined
    for (const { itemType, startAmount, endAmount } of [
      ...offerItems,
      ...considerationItemsWithFees,
    ]) {
      if (
        itemType !== ItemType.ERC721_WITH_CRITERIA ||
        startAmount !== endAmount ||
        startAmount <= 1n
      ) {
        continue
      }

      orderUnits ??= getMaximumSizeForOrder({
        parameters: {
          offer: offerItems,
          consideration: considerationItemsWithFees,
        },
      } as Pick<Order, "parameters">)

      if (!isPartialOrder || orderUnits !== startAmount) {
        throw new SeaportError(
          "INVALID_AMOUNT",
          `An ERC721 criteria item of amount ${startAmount} can only be filled one token per fill, so the order must allow partial fills and split into exactly ${startAmount} units, fees included. This order ${isPartialOrder ? "" : "does not allow partial fills and "}splits into ${orderUnits} unit(s). Set \`allowPartialFills\` and use amounts that divide by ${startAmount} after fees, or create one order per token.`,
        )
      }
    }

    const approvalActions: ApprovalAction[] = []
    let insufficientApprovals: InsufficientApprovals = []
    // Only the balance and approval checks need the conduit's address. Seaport
    // resolves the conduit from its key onchain, so with the checks off an
    // order can use a conduit this instance has no mapping for.
    const operator = this.config.balanceAndApprovalChecksOnOrderCreation
      ? this._getConduit(conduitKey)
      : undefined

    // The counter and the balances and approvals are read together.
    const [resolvedCounter, balancesAndApprovals] = await Promise.all([
      counter ?? sharedCounter ?? this._readCounter(offerer, reader),
      operator === undefined
        ? ([] as BalancesAndApprovals)
        : getBalancesAndApprovals({
            owner: offerer,
            items: offerItems,
            criterias: [],
            reader,
            operator,
          }),
    ])

    const orderComponents: OrderComponents = {
      offerer,
      zone,
      zoneHash,
      startTime,
      endTime,
      orderType,
      offer: offerItems,
      consideration: considerationItemsWithFees,
      totalOriginalConsiderationItems: BigInt(
        considerationItemsWithFees.length,
      ),
      salt: salt ?? generateRandomSalt(domain),
      conduitKey,
      counter: resolvedCounter,
    }

    if (operator !== undefined) {
      insufficientApprovals = validateOfferBalancesAndApprovals({
        offer: offerItems,
        criterias: [],
        balancesAndApprovals,
        throwOnInsufficientBalances: true,
        operator,
      })

      if (
        exactApproval &&
        insufficientApprovals.some(
          ({ itemType }) => itemType === ItemType.ERC721_WITH_CRITERIA,
        )
      ) {
        throw new SeaportError(
          "EXACT_APPROVAL_UNAVAILABLE",
          "Exact approval is not available for a criteria-based ERC721 order because it does not identify a single token. Approve the collection first or create the order without exactApproval.",
        )
      }

      this._assertSignerCanApprove(signer, offerer, insufficientApprovals)

      if (buildApprovalActions) {
        approvalActions.push(
          ...getApprovalActions(
            insufficientApprovals,
            exactApproval,
            this.clients,
            signer,
          ),
        )
      }
    }

    return {
      orderComponents,
      approvalActions,
      insufficientApprovals,
      operator,
      balancesAndApprovals,
    }
  }

  /**
   * Approval actions are sent by the signer, so they can only approve the
   * signer's own tokens. When the offerer is another account, such as a
   * contract wallet whose owner signs for it, an approval action would grant an
   * allowance on the signer's tokens and leave the offerer's order unfillable.
   */
  private _assertSignerCanApprove(
    signer: AccountOption,
    offerer: Address,
    insufficientApprovals: InsufficientApprovals,
  ) {
    if (insufficientApprovals.length === 0) {
      return
    }

    const signerAddress = accountAddress(signer)
    if (isAddressEqual(signerAddress, offerer)) {
      return
    }

    const { token, operator } = insufficientApprovals[0]
    throw new SeaportError(
      "SIGNER_CANNOT_APPROVE",
      `The offerer ${offerer} has not approved ${operator} to transfer ${token}. Approvals are sent by the signer ${signerAddress}, which cannot approve for the offerer, so approve from the offerer and then create the order.`,
    )
  }

  /**
   * Resolves the operator to source approvals from for a conduit key.
   *
   * A conduit key is a bytes32, so the same key can be written in any hex
   * case and still be the same value on chain. Looking it up as a raw string
   * would miss on a key that only differs in case, leaving the operator
   * undefined and failing later with an error that names neither the conduit
   * nor the key. A key that is not configured at all, such as one on an order
   * from another marketplace, fails here for the same reason.
   */
  private _getConduit(conduitKey: Hex): Address {
    const conduit = this.config.conduitKeyToConduit[conduitKey.toLowerCase()]

    if (!conduit) {
      throw new SeaportError(
        "UNKNOWN_CONDUIT",
        `Unknown conduit key ${conduitKey}. Add it with its conduit address to the conduitKeyToConduit setting.`,
      )
    }

    return conduit
  }

  /**
   * Returns the corresponding order type based on whether it allows partial fills and is restricted by zone
   *
   * @param input
   * @param input.allowPartialFills Whether or not the order can be partially filled
   * @param input.restrictedByZone Whether the zone must authorize every fill it does not make itself
   * @returns the order type
   */
  private _getOrderTypeFromOrderOptions({
    allowPartialFills,
    restrictedByZone,
  }: Pick<CreateOrderInput, "allowPartialFills" | "restrictedByZone">) {
    if (allowPartialFills) {
      return restrictedByZone
        ? OrderType.PARTIAL_RESTRICTED
        : OrderType.PARTIAL_OPEN
    }

    return restrictedByZone ? OrderType.FULL_RESTRICTED : OrderType.FULL_OPEN
  }

  /**
   * Returns the domain data used when signing typed data
   * @returns domain data
   */
  private async _getDomainData(checkedChainId?: number) {
    // Asked of the node each time, as 5.x did: a client's configured chain can
    // differ from the node it talks to, and a browser wallet can switch chains,
    // and either would sign over a domain Seaport rejects. Signing passes the
    // chain id it has just checked against the wallet's.
    const chainId = checkedChainId ?? (await this.publicClient.getChainId())

    return {
      name: SEAPORT_CONTRACT_NAME,
      version: this.config.seaportVersion,
      chainId,
      verifyingContract: this.seaportAddress,
    }
  }

  private _getOrderTypedData = async (
    orderComponents: OrderComponents,
    chainId?: number,
  ) =>
    ({
      domain: await this._getDomainData(chainId),
      types: EIP_712_ORDER_TYPE,
      primaryType: "OrderComponents",
      message: toTypedOrderComponents(orderComponents),
    }) as const

  private _getBulkOrderTypedData = async (
    orderComponents: readonly OrderComponents[],
    chainId?: number,
  ) => {
    const tree = getBulkOrderTree(orderComponents.map(toTypedOrderComponents))
    return {
      tree,
      typedData: {
        domain: await this._getDomainData(chainId),
        types: tree.types,
        primaryType: "BulkOrder",
        message: { tree: tree.getDataToSign() },
      } as const,
    }
  }

  /**
   * Returns a raw message to be signed using EIP-712
   * @returns JSON string of the message to be signed
   */
  private async _getMessageToSign(orderComponents: OrderComponents) {
    const typedData = await this._getOrderTypedData(orderComponents)
    // serializeTypedData writes the domain only when EIP712Domain is in types,
    // which eth_signTypedData_v4 expects as well.
    return serializeTypedData({
      ...typedData,
      types: {
        EIP712Domain: getTypesForEIP712Domain({ domain: typedData.domain }),
        ...typedData.types,
      },
      // viem cannot type the message against a types map that includes
      // EIP712Domain; the payload is the one signOrder signs.
    } as Parameters<typeof serializeTypedData>[0])
  }

  /**
   * Returns a raw bulk order message to be signed using EIP-712
   * @returns JSON string of the message to be signed
   */
  private async _getBulkMessageToSign(orderComponents: OrderComponents[]) {
    const { typedData } = await this._getBulkOrderTypedData(orderComponents)
    return serializeTypedData({
      ...typedData,
      types: {
        EIP712Domain: getTypesForEIP712Domain({ domain: typedData.domain }),
        ...typedData.types,
      },
    } as any)
  }

  /**
   * Asks the wallet to sign the order. Signed orders are used for offchain order books.
   * @param orderComponents standard order parameter struct
   * @param options.account the account that signs. Defaults to the wallet client's account.
   * @returns the order signature
   */
  public async signOrder(
    orderComponents: OrderComponents,
    { account }: { account?: AccountOption } = {},
  ): Promise<Hex> {
    const walletClient = this._requireWalletClient()
    const chainId = await assertSameChain(this.clients)
    const typedData = await this._getOrderTypedData(orderComponents, chainId)

    const signature = await walletClient.signTypedData({
      account: this._getAccount(account),
      ...typedData,
    })

    return this._compactOffererSignature(signature, hashTypedData(typedData), [
      orderComponents.offerer,
    ])
  }

  /**
   * Asks the wallet to sign several orders with one signature. Signed orders are used for offchain order books.
   * @param orderComponents standard order components struct
   * @param options.account the account that signs. Defaults to the wallet client's account.
   * @returns the orders with their signatures
   */
  public async signBulkOrder(
    orderComponents: readonly OrderComponents[],
    { account }: { account?: AccountOption } = {},
  ): Promise<OrderWithCounter[]> {
    assertBulkOrderCount(orderComponents.length)
    const walletClient = this._requireWalletClient()
    const chainId = await assertSameChain(this.clients)
    const { tree, typedData } = await this._getBulkOrderTypedData(
      orderComponents,
      chainId,
    )

    const signature = await this._compactOffererSignature(
      await walletClient.signTypedData({
        account: this._getAccount(account),
        ...(typedData as any),
      }),
      hashTypedData(typedData as any),
      orderComponents.map(({ offerer }) => offerer),
    )

    // Seaport reads a bulk order signature as 64 or 65 bytes followed by the
    // proof. At any other length it checks the whole value against the single
    // order's digest, which this signature does not cover, so the orders would
    // be returned but could never be fulfilled.
    const signatureLength = size(signature)
    if (signatureLength !== 64 && signatureLength !== 65) {
      throw new SeaportError(
        "INVALID_BULK_SIGNATURE",
        `Seaport only reads a 64 or 65 byte signature as a bulk order signature, but the signer returned ${signatureLength} bytes, as a contract wallet with more than one owner does. Sign these orders one at a time with signOrder or createOrder instead.`,
      )
    }

    return orderComponents.map((parameters, i) => ({
      parameters,
      signature: tree.getEncodedProofAndSignature(i, signature),
    }))
  }

  /**
   * Shortens a signature to its EIP-2098 compact form to save gas, but only
   * when it is the offerer's own ECDSA signature over `digest`.
   *
   * Seaport runs ecrecover on a 64 or 65 byte signature and, when that does not
   * yield the offerer, passes the signature as given to the offerer's ERC-1271
   * `isValidSignature`. A contract wallet's signature can be 65 bytes too (a
   * 1-of-1 Safe returns its owner's r, s and v over the Safe's own message
   * hash), and the wallet verifies it in exactly that form, so rewriting it to
   * 64 bytes leaves the order unfulfillable. Its v can also be a value the
   * ECDSA path never uses, such as the 31 or 32 of a Safe eth_sign signature.
   */
  private async _compactOffererSignature(
    signature: Hex,
    digest: Hex,
    offerers: Address[],
  ): Promise<Hex> {
    if (size(signature) !== 65) {
      return signature
    }

    let recoveredSigner: Address
    let compact: Hex
    try {
      const parsed = parseSignature(signature)
      if (parsed.yParity === undefined || parsed.yParity > 1) {
        return signature
      }
      recoveredSigner = await recoverAddress({ hash: digest, signature })
      compact = serializeCompactSignature(signatureToCompactSignature(parsed))
    } catch {
      return signature
    }

    return offerers.every(offerer => isAddressEqual(offerer, recoveredSigner))
      ? compact
      : signature
  }

  private _seaportTransaction<
    F extends
      | "cancel"
      | "incrementCounter"
      | "validate"
      | "matchOrders"
      | "matchAdvancedOrders",
  >(
    functionName: F,
    args: readonly unknown[],
    { account, domain, overrides }: TransactionOptions,
  ): TransactionMethods<SeaportFunctionResult<F>> {
    return getTransactionMethods({
      clients: this.clients,
      account: this._resolveAccount(account),
      address: this.seaportAddress,
      abi: seaportAbi,
      functionName,
      args: args as any,
      domain,
      overrides,
    }) as unknown as TransactionMethods<SeaportFunctionResult<F>>
  }

  /**
   * Cancels a list of orders so that they are no longer fulfillable.
   *
   * @param orders list of order components
   * @param options.account the account to cancel from. Defaults to the wallet client's account.
   * @param options.domain optional domain to be hashed and appended to calldata
   * @param options.overrides transaction overrides
   * @returns the set of transaction methods that can be used
   */
  public cancelOrders(
    orders: OrderComponents[],
    options: TransactionOptions = {},
  ): TransactionMethods<SeaportFunctionResult<"cancel">> {
    return this._seaportTransaction("cancel", [orders], options)
  }

  /**
   * Bulk cancels all existing orders for the sending account by incrementing its counter.
   * @param options.account the account whose orders to cancel. Defaults to the wallet client's account.
   * @param options.domain optional domain to be hashed and appended to calldata
   * @param options.overrides transaction overrides
   * @returns the set of transaction methods that can be used
   */
  public bulkCancelOrders(
    options: TransactionOptions = {},
  ): TransactionMethods<SeaportFunctionResult<"incrementCounter">> {
    return this._seaportTransaction("incrementCounter", [], options)
  }

  /**
   * Approves a list of orders onchain. This allows accounts to fulfill the order without requiring
   * a signature. Can also check if an order is valid with `simulate`.
   * @param orders list of order structs
   * @param options.account the account to validate from. Defaults to the wallet client's account.
   * @param options.domain optional domain to be hashed and appended to calldata
   * @param options.overrides transaction overrides
   * @returns the set of transaction methods that can be used
   */
  public validate(
    orders: Order[],
    options: TransactionOptions = {},
  ): TransactionMethods<SeaportFunctionResult<"validate">> {
    return this._seaportTransaction("validate", [orders], options)
  }

  /**
   * Returns the order status given an order hash
   * @param orderHash the hash of the order
   * @returns an order status struct
   */
  public getOrderStatus(orderHash: Hex): Promise<OrderStatus> {
    return this._readOrderStatus(orderHash, this.publicClient)
  }

  private async _readOrderStatus(
    orderHash: Hex,
    reader: Reader,
  ): Promise<OrderStatus> {
    const [isValidated, isCancelled, totalFilled, totalSize] =
      await reader.readContract({
        address: this.seaportAddress,
        abi: seaportAbi,
        functionName: "getOrderStatus",
        args: [orderHash],
      })
    return { isValidated, isCancelled, totalFilled, totalSize }
  }

  /**
   * Gets the counter of a given offerer
   * @param offerer the offerer to get the counter of
   * @returns the counter
   */
  public getCounter(offerer: Address): Promise<bigint> {
    return this._readCounter(offerer, this.publicClient)
  }

  private _readCounter(offerer: Address, reader: Reader): Promise<bigint> {
    return reader.readContract({
      address: this.seaportAddress,
      abi: seaportAbi,
      functionName: "getCounter",
      args: [offerer],
    })
  }

  /**
   * A counter increment leaves the old hash's status untouched. Check the
   * current hash and let Seaport evaluate signatures, including ERC-1271.
   */
  private async _getOrderStatusForFulfiller(
    order: OrderWithCounter,
    fulfillerAddress: Address,
    reader: Reader,
  ): Promise<OrderStatus> {
    const orderParameters = order.parameters
    const [orderStatus, counter] = await Promise.all([
      this._readOrderStatus(this.getOrderHash(orderParameters), reader),
      this._readCounter(orderParameters.offerer, reader),
    ])

    if (orderParameters.counter === counter) {
      return orderStatus
    }

    const currentStatus = await this._readOrderStatus(
      this.getOrderHash({ ...orderParameters, counter }),
      reader,
    )
    if (
      currentStatus.isCancelled ||
      currentStatus.isValidated ||
      isAddressEqual(orderParameters.offerer, fulfillerAddress)
    ) {
      return currentStatus
    }

    try {
      await this.publicClient.simulateContract({
        address: this.seaportAddress,
        abi: seaportAbi,
        functionName: "validate",
        args: [[order]],
        account: fulfillerAddress,
      })
      return currentStatus
    } catch (error) {
      // Only a signature rejection establishes that the counter invalidated
      // the order. Surface provider errors instead of silently dropping it.
      const revert =
        error instanceof BaseError
          ? error.walk(e => e instanceof ContractFunctionRevertedError)
          : undefined
      if (
        revert instanceof ContractFunctionRevertedError &&
        isSignatureRejection(revert)
      ) {
        return { ...currentStatus, isCancelled: true }
      }
      throw error
    }
  }

  /**
   * Calculates the order hash of order components locally, without an RPC call.
   */
  public getOrderHash(orderComponents: OrderComponents): Hex {
    return getOrderHash(orderComponents)
  }

  /**
   * Fulfills an order through either the basic method or the standard method
   * Units to fill are denominated by the max possible size of the order, which is the greatest common divisor (GCD).
   * We expose a helper to get this: getMaximumSizeForOrder
   * i.e. If the maximum size of an order is 4, supplying 2 as the units to fulfill will fill half of the order.
   * @param input.order The standard order struct
   * @param input.unitsToFill the number of units to fill for the given order. Only used if you wish to partially fill an order
   * @param input.offerCriteria an array of criteria with length equal to the number of offer criteria items
   * @param input.considerationCriteria an array of criteria with length equal to the number of consideration criteria items
   * @param input.tips an array of optional condensed consideration items to be added onto a fulfillment.
   *                     Amounts are for the whole order and are scaled by the fill fraction, like the order's own amounts
   * @param input.extraData extra data supplied to the order
   * @param input.account the account to fulfill from. Defaults to the wallet client's account.
   * @param input.conduitKey the conduitKey to source approvals from
   * @param input.recipient optional recipient to forward the offer to as opposed to the fulfiller.
   *                               Defaults to the zero address which means the offer goes to the fulfiller
   * @param input.domain optional domain to be hashed and appended to calldata
   * @param input.exactApproval optional boolean to indicate whether the approval should be exact or not
   * @param input.overrides transaction overrides
   * @returns a use case containing the set of approval actions and fulfillment action
   */
  public async fulfillOrder({
    order,
    unitsToFill,
    offerCriteria = [],
    considerationCriteria = [],
    tips = [],
    extraData = "0x",
    account,
    conduitKey = this.defaultConduitKey,
    recipient: recipientAddress = zeroAddress,
    domain,
    exactApproval = false,
    overrides,
  }: FulfillOrderDetails & FulfillOptions): Promise<
    OrderUseCase<ExchangeAction<boolean>>
  > {
    if (!order.signature) {
      throw new SeaportError("MISSING_SIGNATURE", "Order is missing signature")
    }

    assertUnitsToFillIsPositive(unitsToFill)
    assertNoNativeOffer(order)

    const { parameters: orderParameters } = order
    const { offerer, offer, consideration } = orderParameters

    const fulfiller = this._getAccount(account)
    const fulfillerAddress = accountAddress(fulfiller)

    const offererOperator = this._getConduit(orderParameters.conduitKey)

    const fulfillerOperator = this._getConduit(conduitKey)

    const tipConsiderationItems = mapTipsToConsiderationItems(tips)

    // Every read goes out together; see batchReads.
    const reader = batchReads(this.publicClient)
    const [
      offererBalancesAndApprovals,
      fulfillerBalancesAndApprovals,
      currentBlock,
      orderStatus,
    ] = await Promise.all([
      getBalancesAndApprovals({
        owner: offerer,
        items: offer,
        criterias: offerCriteria,
        reader,
        operator: offererOperator,
      }),
      // Get fulfiller balances and approvals of all items in the set, as offer items
      // may be received by the fulfiller for standard fulfills.
      // Tips are paid by the fulfiller too, and the balance and approval checks
      // sum them in alongside the order's consideration, so they have to be
      // covered here as well. A tip in a token the order does not already carry
      // would otherwise have no entry to look up.
      getBalancesAndApprovals({
        owner: fulfillerAddress,
        items: [...offer, ...consideration, ...tipConsiderationItems],
        criterias: [...offerCriteria, ...considerationCriteria],
        reader,
        operator: fulfillerOperator,
      }),
      this.publicClient.getBlock({ blockTag: "latest" }),
      this._getOrderStatusForFulfiller(order, fulfillerAddress, reader),
    ])

    scaleOrderStatusToMaxUnits(order, orderStatus)

    const { totalFilled, totalSize } = orderStatus

    const sanitizedOrder = validateAndSanitizeFromOrderStatus(
      order,
      orderStatus,
    )

    if (hasOrderExpired(sanitizedOrder, currentBlock.timestamp)) {
      throw new SeaportError(
        "ORDER_EXPIRED",
        `The order expired at ${sanitizedOrder.parameters.endTime}.`,
      )
    }

    const timeBasedItemParams = {
      startTime: sanitizedOrder.parameters.startTime,
      endTime: sanitizedOrder.parameters.endTime,
      currentBlockTimestamp: currentBlock.timestamp,
      ascendingAmountTimestampBuffer:
        this.config.ascendingAmountFulfillmentBuffer,
    }

    const isRecipientSelf = offerItemsLandWithFulfiller(
      recipientAddress,
      fulfillerAddress,
    )

    const target = {
      clients: this.clients,
      account: fulfiller,
      seaportAddress: this.seaportAddress,
    }

    // We use basic fulfills as they are more optimal for simple and "hot" use cases
    // We cannot use basic fulfill if user is trying to partially fill though,
    // or has extraData for the zone, which a basic fulfill cannot carry.
    if (
      !unitsToFill &&
      isRecipientSelf &&
      !hasExtraData(extraData) &&
      shouldUseBasicFulfill(
        sanitizedOrder.parameters,
        totalFilled,
        tipConsiderationItems,
      )
    ) {
      return fulfillBasicOrder(
        {
          ...target,
          order: sanitizedOrder,
          offererBalancesAndApprovals,
          fulfillerBalancesAndApprovals,
          timeBasedItemParams,
          conduitKey,
          offererOperator,
          fulfillerOperator,
          tips: tipConsiderationItems,
          domain,
          overrides,
        },
        exactApproval,
      )
    }

    // Else, we fallback to the standard fulfill order
    return fulfillStandardOrder(
      {
        ...target,
        order: sanitizedOrder,
        unitsToFill,
        totalFilled,
        totalSize,
        offerCriteria,
        considerationCriteria,
        tips: tipConsiderationItems,
        extraData,
        offererBalancesAndApprovals,
        fulfillerBalancesAndApprovals,
        timeBasedItemParams,
        conduitKey,
        offererOperator,
        fulfillerOperator,
        recipientAddress,
        fulfillerAddress,
        domain,
        overrides,
      },
      exactApproval,
    )
  }

  /**
   * Fulfills orders in a best-effort fashion. Orders that fail will not revert the whole transaction
   * unless there's an issue with approvals or balance checks
   * @param input.fulfillOrderDetails list of helper order details
   * @param input.account the account to fulfill from. Defaults to the wallet client's account.
   * @param input.conduitKey the key from which to source approvals from
   * @param input.recipient optional recipient to forward the offer to as opposed to the fulfiller.
   *                               Defaults to the zero address which means the offer goes to the fulfiller
   * @param input.domain optional domain to be hashed and appended to calldata
   * @param input.exactApproval optional boolean to indicate whether the approval should be exact or not
   * @param input.overrides transaction overrides
   * @returns a use case containing the set of approval actions and fulfillment action
   */
  public async fulfillOrders({
    fulfillOrderDetails,
    account,
    conduitKey = this.defaultConduitKey,
    recipient: recipientAddress = zeroAddress,
    domain,
    exactApproval = false,
    overrides,
  }: FulfillOptions & {
    fulfillOrderDetails: FulfillOrderDetails[]
  }): Promise<
    OrderUseCase<
      ExchangeAction<SeaportFunctionResult<"fulfillAvailableAdvancedOrders">>
    >
  > {
    if (
      fulfillOrderDetails.some(orderDetails => !orderDetails.order.signature)
    ) {
      throw new SeaportError(
        "MISSING_SIGNATURE",
        "All orders must include signatures",
      )
    }

    for (const { order, unitsToFill } of fulfillOrderDetails) {
      assertUnitsToFillIsPositive(unitsToFill)
      assertNoNativeOffer(order)
    }

    const fulfiller = this._getAccount(account)
    const fulfillerAddress = accountAddress(fulfiller)

    const allOffererOperators = fulfillOrderDetails.map(({ order }) =>
      this._getConduit(order.parameters.conduitKey),
    )

    const fulfillerOperator = this._getConduit(conduitKey)

    // Criteria are matched to items by object identity, so an order passed
    // twice, such as a collection offer filled with a different NFT for each
    // unit, needs its own copy of each item to keep its own criteria.
    const allOfferItems = fulfillOrderDetails.flatMap(({ order }) =>
      order.parameters.offer.map(item => ({ ...item })),
    )

    const allConsiderationItems = fulfillOrderDetails.flatMap(({ order }) =>
      order.parameters.consideration.map(item => ({ ...item })),
    )
    const allTipItems = fulfillOrderDetails.map(({ tips = [] }) =>
      mapTipsToConsiderationItems(tips),
    )
    const allOfferCriteria = fulfillOrderDetails.flatMap(
      ({ offerCriteria = [] }) => offerCriteria,
    )
    const allConsiderationCriteria = fulfillOrderDetails.flatMap(
      ({ considerationCriteria = [] }) => considerationCriteria,
    )

    // Every read goes out together; see batchReads.
    const reader = batchReads(this.publicClient)
    const [
      offerersBalancesAndApprovals,
      fulfillerBalancesAndApprovals,
      currentBlock,
      orderStatuses,
    ] = await Promise.all([
      Promise.all(
        fulfillOrderDetails.map(({ order, offerCriteria = [] }, i) =>
          getBalancesAndApprovals({
            owner: order.parameters.offerer,
            items: order.parameters.offer,
            criterias: offerCriteria,
            operator: allOffererOperators[i],
            reader,
          }),
        ),
      ),
      // Get fulfiller balances and approvals of all items in the set, as offer items
      // may be received by the fulfiller for standard fulfills.
      // Tips are paid by the fulfiller too, and the balance and approval checks
      // sum them in alongside each order's consideration, so they have to be
      // covered here as well. A tip in a token the orders do not already carry
      // would otherwise have no entry to look up.
      getBalancesAndApprovals({
        owner: fulfillerAddress,
        items: [
          ...allOfferItems,
          ...allConsiderationItems,
          ...allTipItems.flat(),
        ],
        criterias: [...allOfferCriteria, ...allConsiderationCriteria],
        operator: fulfillerOperator,
        reader,
      }),
      this.publicClient.getBlock({ blockTag: "latest" }),
      Promise.all(
        fulfillOrderDetails.map(({ order }) =>
          this._getOrderStatusForFulfiller(order, fulfillerAddress, reader),
        ),
      ),
    ])

    const ordersMetadata: FulfillOrdersMetadata = fulfillOrderDetails.map(
      (orderDetails, index) => ({
        order: orderDetails.order,
        orderHash: this.getOrderHash(orderDetails.order.parameters),
        unitsToFill: orderDetails.unitsToFill,
        orderStatus: scaleOrderStatusToMaxUnits(
          orderDetails.order,
          orderStatuses[index],
        ),
        offerCriteria: orderDetails.offerCriteria ?? [],
        considerationCriteria: orderDetails.considerationCriteria ?? [],
        tips: allTipItems[index],
        extraData: orderDetails.extraData ?? "0x",
        offererBalancesAndApprovals: offerersBalancesAndApprovals[index],
        offererOperator: allOffererOperators[index],
      }),
    )

    return fulfillAvailableOrders({
      clients: this.clients,
      account: fulfiller,
      seaportAddress: this.seaportAddress,
      ordersMetadata,
      fulfillerBalancesAndApprovals,
      currentBlockTimestamp: currentBlock.timestamp,
      ascendingAmountTimestampBuffer:
        this.config.ascendingAmountFulfillmentBuffer,
      fulfillerOperator,
      conduitKey,
      recipientAddress,
      fulfillerAddress,
      domain,
      exactApproval,
      overrides,
    })
  }

  /**
   * Matches a set of orders against each other so that the total offer amounts
   * satisfy the total consideration amounts across all matched fulfillments.
   *
   * WARNING: This is a low-level method that passes arguments directly to the Seaport
   * contract. It does NOT perform balance or approval checks. Callers are responsible
   * for ensuring all parties have sufficient balances and approvals before calling.
   * Pass `value` in `overrides` when matching orders that include ETH.
   *
   * @param input.orders The list of orders to match.
   * @param input.fulfillments The list of fulfillments pairing offer and consideration
   *   components across the provided orders.
   * @param input.overrides Transaction overrides (e.g. `{ value }` for ETH-based matches).
   * @param input.account Optional account to send the transaction from.
   * @param input.domain Optional domain to be hashed and appended to calldata.
   * @returns A set of transaction methods (transact, estimateGas, simulate, buildTransaction).
   */
  public matchOrders({
    orders,
    fulfillments,
    ...options
  }: TransactionOptions & {
    orders: (OrderWithCounter | Order)[]
    fulfillments: MatchOrdersFulfillment[]
  }): TransactionMethods<SeaportFunctionResult<"matchOrders">> {
    this._validateMatchOrdersNativeValue(
      orders.map(o => o.parameters),
      options.overrides,
    )

    return this._seaportTransaction(
      "matchOrders",
      [orders, fulfillments],
      options,
    )
  }

  /**
   * Matches a set of advanced orders against each other, supporting partial fills
   * (numerator/denominator), criteria resolvers, extra data, and an explicit recipient
   * for any unspent offer amounts or native tokens.
   *
   * WARNING: This is a low-level method that passes arguments directly to the Seaport
   * contract. It does NOT perform balance or approval checks. Callers are responsible
   * for ensuring all parties have sufficient balances and approvals before calling.
   * Pass `value` in `overrides` when matching orders that include ETH.
   *
   * @param input.orders The list of advanced orders to match. Each order includes
   *   numerator/denominator for partial fill amounts and extraData for zone validation.
   * @param input.criteriaResolvers Resolvers for criteria-based items (e.g. collection offers),
   *   mapping criteria to specific token identifiers with merkle proofs.
   * @param input.fulfillments The list of fulfillments pairing offer and consideration
   *   components across the provided orders.
   * @param input.recipient The address to receive any unspent offer item amounts or
   *   native tokens remaining after all fulfillments are applied.
   * @param input.overrides Transaction overrides (e.g. `{ value }` for ETH-based matches).
   * @param input.account Optional account to send the transaction from.
   * @param input.domain Optional domain to be hashed and appended to calldata.
   * @returns A set of transaction methods (transact, estimateGas, simulate, buildTransaction).
   */
  public matchAdvancedOrders({
    orders,
    criteriaResolvers,
    fulfillments,
    recipient,
    ...options
  }: TransactionOptions & {
    orders: AdvancedOrder[]
    criteriaResolvers: CriteriaResolver[]
    fulfillments: MatchOrdersFulfillment[]
    recipient: Address
  }): TransactionMethods<SeaportFunctionResult<"matchAdvancedOrders">> {
    this._validateMatchOrdersNativeValue(
      orders.map(o => o.parameters),
      options.overrides,
    )

    return this._seaportTransaction(
      "matchAdvancedOrders",
      [orders, criteriaResolvers, fulfillments, recipient],
      options,
    )
  }

  /**
   * Set a domain on the configured domain registry (`domainRegistryAddress`).
   * @param domain The domain to set
   * @param options.account the account to send from. Defaults to the wallet client's account.
   * @param options.overrides transaction overrides
   * @returns transaction methods; `simulate` returns the domain tag (4 byte keccak hash of the domain)
   */
  public setDomain(
    domain: string,
    { account, overrides }: Omit<TransactionOptions, "domain"> = {},
  ): TransactionMethods<Hex> {
    return getTransactionMethods({
      clients: this.clients,
      account: this._resolveAccount(account),
      address: this.domainRegistryAddress,
      abi: domainRegistryAbi,
      functionName: "setDomain",
      args: [domain],
      overrides,
    })
  }

  /**
   * Get the number of domains registered under a domain tag.
   * @param tag The domain tag.
   * @returns The number of domains registered under the tag.
   */
  public getNumberOfDomains(tag: Hex): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.domainRegistryAddress,
      abi: domainRegistryAbi,
      functionName: "getNumberOfDomains",
      args: [tag],
    })
  }

  /**
   * Gets the domain at a given index under a domain tag.
   * @param tag The domain tag.
   * @param index The index.
   * @returns The domain at the index for the given tag.
   */
  public async getDomain(tag: Hex, index: number | bigint): Promise<string> {
    try {
      return await this.publicClient.readContract({
        address: this.domainRegistryAddress,
        abi: domainRegistryAbi,
        functionName: "getDomain",
        args: [tag, BigInt(index)],
      })
    } catch (error) {
      // The registry reads `_registry[tag].length - 1` before bounds-checking
      // the index, so a tag with no registered domains underflows and reverts
      // with Panic(0x11) instead of DomainIndexOutOfRange. The registry is
      // deployed and immutable, so the empty case is translated here. A tag
      // that does have domains already reverts with DomainIndexOutOfRange and
      // is left to propagate untouched.
      // Any revert qualifies, since some nodes strip the panic data. A failure
      // that is not a revert is rethrown without another call.
      if (!isExecutionRevert(error)) {
        throw error
      }

      const totalDomains = await this.getNumberOfDomains(tag).catch(
        () => undefined,
      )

      if (totalDomains === 0n) {
        throw new SeaportError(
          "DOMAIN_INDEX_OUT_OF_RANGE",
          `No domains are registered under tag ${tag}, so index ${index} is out of range.`,
        )
      }

      throw error
    }
  }

  /**
   * Gets the domains registered under a tag.
   * @param tag The domain tag.
   * @returns The domains registered under the tag.
   */
  public async getDomains(tag: Hex): Promise<string[]> {
    try {
      return [
        ...(await this.publicClient.readContract({
          address: this.domainRegistryAddress,
          abi: domainRegistryAbi,
          functionName: "getDomains",
          args: [tag],
        })),
      ]
    } catch (error) {
      // A tag with too many domains fails when the registry tries to return
      // them all in memory, so read them one index at a time. A network or
      // rate-limit failure is not that, and is rethrown rather than answered
      // with a burst of more calls.
      if (isTransportFailure(error)) {
        throw error
      }

      const totalDomains = Number(await this.getNumberOfDomains(tag))
      const domains: string[] = []
      for (let start = 0; start < totalDomains; start += DOMAIN_READ_BATCH) {
        domains.push(
          ...(await Promise.all(
            Array.from(
              { length: Math.min(DOMAIN_READ_BATCH, totalDomains - start) },
              (_, offset) => this.getDomain(tag, start + offset),
            ),
          )),
        )
      }
      return domains
    }
  }

  /**
   * Validates that `overrides.value` is provided when any of the matched orders
   * involve native ETH. Forgetting to set `value` is a common mistake that
   * results in an opaque revert from the Seaport contract.
   */
  private _validateMatchOrdersNativeValue(
    orderParams: {
      offer: { itemType: ItemType }[]
      consideration: { itemType: ItemType }[]
    }[],
    overrides?: TransactionOverrides,
  ) {
    const hasNativeToken = orderParams.some(
      params =>
        params.offer.some(item => item.itemType === ItemType.NATIVE) ||
        params.consideration.some(item => item.itemType === ItemType.NATIVE),
    )

    if (hasNativeToken && overrides?.value == null) {
      throw new SeaportError(
        "MISSING_NATIVE_VALUE",
        "Orders contain native ETH items but no `value` was provided in overrides. " +
          "Pass the required ETH amount via `overrides: { value }` to avoid a revert.",
      )
    }
  }
}
