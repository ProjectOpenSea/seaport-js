import {
  type BigNumberish,
  ethers,
  type JsonRpcProvider,
  type JsonRpcSigner,
  type Overrides,
  type Provider,
  type Signer,
  TypedDataEncoder,
} from "ethers"
import {
  CROSS_CHAIN_SEAPORT_V1_6_ADDRESS,
  DOMAIN_REGISTRY_ADDRESS,
  EIP_712_ORDER_TYPE,
  ItemType,
  KNOWN_CONDUIT_KEYS_TO_CONDUIT,
  MAX_INT,
  NO_CONDUIT,
  OPENSEA_CONDUIT_KEY,
  OrderType,
  SEAPORT_CONTRACT_NAME,
  SEAPORT_CONTRACT_VERSION_V1_6,
} from "./constants"
import {
  type DomainRegistry,
  DomainRegistry__factory,
  Seaport__factory,
} from "./typechain-types/index"
import type {
  AdvancedOrder,
  ApprovalAction,
  CreateBulkOrdersAction,
  CreateOrderAction,
  CreateOrderInput,
  CriteriaResolver,
  ExchangeAction,
  InputCriteria,
  MatchOrdersFulfillment,
  OfferItem,
  Order,
  OrderComponents,
  OrderStatus,
  OrderUseCase,
  OrderWithCounter,
  SeaportConfig,
  SeaportContract,
  TipInputItem,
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
  assertUnitsToFillIsPositive,
  type FulfillOrdersMetadata,
  fulfillAvailableOrders,
  fulfillBasicOrder,
  fulfillStandardOrder,
  hasExtraData,
  offerItemsLandWithFulfiller,
  scaleOrderStatusToMaxUnits,
  shouldUseBasicFulfill,
  validateAndSanitizeFromOrderStatus,
} from "./utils/fulfill"
import {
  getSummedTokenAndIdentifierAmounts,
  isCurrencyItem,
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
import {
  type ContractMethodReturnType,
  executeAllActions,
  executeApprovals,
  getTransactionMethods,
  type TransactionMethods,
} from "./utils/usecase"

export class Seaport {
  // Provides the raw interface to the contract for flexibility
  public contract: SeaportContract

  public domainRegistry: DomainRegistry

  private provider: Provider

  private signer?: Signer

  private config: Required<Omit<SeaportConfig, "overrides">> & {
    seaportVersion: string
  }

  private defaultConduitKey: string

  readonly OPENSEA_CONDUIT_KEY = OPENSEA_CONDUIT_KEY

  /**
   * @param providerOrSigner - The provider or signer to use for web3-related calls
   * @param config - Optional settings. See the Configuration section of the README.
   * @param config.ascendingAmountFulfillmentBuffer - Seconds added to the current block time when
   *                                                  computing the amount of an ascending-amount item to fill. Defaults to 300.
   * @param config.balanceAndApprovalChecksOnOrderCreation - Whether order creation checks the offerer's balances and
   *                                                        approvals and returns approval actions. Defaults to true.
   * @param config.conduitKeyToConduit - Extra conduit key to conduit address mappings, added to the known ones.
   * @param config.overrides.seaportVersion - The Seaport version used in the EIP-712 domain. Defaults to "1.6".
   * @param config.overrides.contractAddress - The Seaport contract address. Defaults to the cross-chain Seaport 1.6 address.
   * @param config.overrides.domainRegistryAddress - The domain registry address. Defaults to the cross-chain address.
   * @param config.overrides.defaultConduitKey - The conduit key used when none is passed to createOrder, createBulkOrders,
   *                                            fulfillOrder or fulfillOrders. Defaults to the zero hash (no conduit).
   */
  public constructor(
    providerOrSigner: JsonRpcProvider | Signer,
    {
      overrides,
      // Five minute buffer
      ascendingAmountFulfillmentBuffer = 300,
      balanceAndApprovalChecksOnOrderCreation = true,
      conduitKeyToConduit,
    }: SeaportConfig = {},
  ) {
    const provider =
      "provider" in providerOrSigner
        ? providerOrSigner.provider
        : providerOrSigner
    this.signer =
      "getAddress" in providerOrSigner
        ? (providerOrSigner as Signer)
        : undefined

    if (!provider) {
      throw new Error(
        "Either a provider or custom signer with provider must be provided",
      )
    }

    this.provider = provider

    const seaportVersion =
      overrides?.seaportVersion ?? SEAPORT_CONTRACT_VERSION_V1_6

    const seaportContractAddress =
      overrides?.contractAddress ?? CROSS_CHAIN_SEAPORT_V1_6_ADDRESS
    this.contract = Seaport__factory.connect(
      seaportContractAddress,
      this.provider,
    )

    const domainRegistryContractAddress =
      overrides?.domainRegistryAddress ?? DOMAIN_REGISTRY_ADDRESS
    this.domainRegistry = DomainRegistry__factory.connect(
      domainRegistryContractAddress,
      this.provider,
    )

    this.config = {
      ascendingAmountFulfillmentBuffer,
      balanceAndApprovalChecksOnOrderCreation,
      // Keyed lower case so a conduit key still resolves when it arrives in a
      // different hex case; see _getConduit.
      conduitKeyToConduit: Object.fromEntries(
        Object.entries({
          ...KNOWN_CONDUIT_KEYS_TO_CONDUIT,
          [NO_CONDUIT]: seaportContractAddress,
          ...conduitKeyToConduit,
        }).map(([key, conduit]) => [key.toLowerCase(), conduit]),
      ),
      seaportVersion,
    }

    this.defaultConduitKey = overrides?.defaultConduitKey ?? NO_CONDUIT
  }

  /**
   * Returns a use case that will create an order.
   * The use case will contain the list of actions necessary to finish creating an order.
   * The list of actions will either be an approval if approvals are necessary
   * or a signature request that will then be supplied into the final Order struct, ready to be fulfilled.
   *
   * @param input
   * @param input.conduitKey The conduitKey key to derive where to source your approvals from. Defaults to 0 which refers to the Seaport contract.
   *                         Another special value is address(1) will refer to the legacy proxy. All other must derive to the specified address.
   * @param input.zone The zone of the order. Defaults to the zero address.
   * @param input.startTime The start time of the order. Defaults to the current unix time.
   * @param input.endTime The end time of the order. Defaults to "never end".
   *                      It is HIGHLY recommended to pass in an explicit end time
   * @param input.offer The items you are willing to offer. This is a condensed version of the Seaport struct OfferItem for convenience
   * @param input.consideration The items that will go to their respective recipients upon receiving your offer.
   * @param input.counter The counter from which to create the order with. Automatically fetched from the contract if not provided
   * @param input.allowPartialFills Whether to allow the order to be partially filled
   * @param input.restrictedByZone Whether the order should be restricted by zone
   * @param input.fees Convenience array to apply fees onto the order. The fees will be deducted from the
   *                   existing consideration items and then tacked on as new consideration items
   * @param input.domain An optional domain to be hashed and included in the first four bytes of the random salt.
   * @param input.salt Arbitrary salt. If not passed in, a random salt will be generated with the first four bytes being the domain hash or empty.
   * @param input.offerer The order's creator address. Defaults to the first address on the provider.
   * @param accountAddress Optional address for which to create the order with
   * @param exactApproval optional boolean to indicate whether the approval should be exact or not
   * @returns a use case containing the list of actions needed to be performed in order to create the order
   */
  public async createOrder(
    input: CreateOrderInput,
    accountAddress?: string,
    exactApproval?: boolean,
  ): Promise<OrderUseCase<CreateOrderAction>> {
    const signer = await this._getSigner(accountAddress)
    const offerer = accountAddress ?? (await signer.getAddress())

    const { orderComponents: builtComponents, approvalActions } =
      await this._formatOrder(signer, offerer, Boolean(exactApproval), input)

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
        const signature = await this.signOrder(orderComponents, offerer)

        return {
          parameters: orderComponents,
          signature,
        }
      },
    } as const

    const actions = [...approvalActions, createOrderAction] as const

    return {
      actions,
      executeAllActions: () =>
        executeAllActions(actions) as Promise<OrderWithCounter>,
      executeApprovals: () => executeApprovals(actions),
    }
  }

  /**
   * Returns a use case that will create bulk orders.
   * The use case will contain the list of actions necessary to finish creating the orders.
   * The list of actions will either be an approval if approvals are necessary
   * or a signature request that will then be supplied into the final orders, ready to be fulfilled.
   *
   * @param createOrderInput See {@link createOrder} for more details about the input parameters.
   * @param accountAddress Optional address to create the orders for. It is the offerer of every order and
   *                       defaults to the signer's address, as in {@link createOrder}.
   * @param exactApproval optional boolean to indicate whether the approval should be exact or not
   * @returns a use case containing the list of actions needed to be performed in order to create the orders
   */
  public async createBulkOrders(
    createOrderInput: CreateOrderInput[],
    accountAddress?: string,
    exactApproval?: boolean,
  ): Promise<OrderUseCase<CreateBulkOrdersAction>> {
    const signer = await this._getSigner(accountAddress)
    // Same as createOrder: the account passed in is the offerer, which differs
    // from the signer when a contract wallet's owner signs on its behalf.
    const offerer = accountAddress ?? (await signer.getAddress())
    const offererCounter = await this.getCounter(offerer)

    const allOrderComponents: OrderComponents[] = []

    // An ERC20 allowance is shared by every order in the batch that spends
    // through the same operator, so approvals are computed from the batch's
    // summed offer per operator. Checking orders one at a time misses a batch
    // whose existing allowance covers each order but not their total.
    const offersByOperator = new Map<
      string,
      {
        operator: string
        offer: OfferItem[]
        balancesAndApprovals: BalancesAndApprovals
      }
    >()

    for (const input of createOrderInput) {
      const orderInput = { ...input, counter: input.counter ?? offererCounter }
      const { orderComponents, operator, balancesAndApprovals } =
        await this._formatOrder(
          signer,
          offerer,
          Boolean(exactApproval),
          orderInput,
        )

      // Frozen because these same objects are both exposed on the action and
      // signed below; see freezeOrderComponents.
      allOrderComponents.push(freezeOrderComponents(orderComponents))

      if (operator === undefined) {
        continue
      }

      const batch = offersByOperator.get(operator.toLowerCase()) ?? {
        operator,
        offer: [],
        balancesAndApprovals: [],
      }
      batch.offer.push(...orderComponents.offer)
      batch.balancesAndApprovals.push(...balancesAndApprovals)
      offersByOperator.set(operator.toLowerCase(), batch)
    }

    const batchInsufficientApprovals = this.config
      .balanceAndApprovalChecksOnOrderCreation
      ? [...offersByOperator.values()].flatMap(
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
      : []

    await this._assertSignerCanApprove(
      signer,
      offerer,
      batchInsufficientApprovals,
    )

    // getApprovalActions keeps the last of a set of duplicates. Keep the first,
    // so a collection-wide approval names the first order's token.
    const seenApprovalKeys = new Set<string>()
    const allApprovalActions = getApprovalActions(
      batchInsufficientApprovals.filter(approval => {
        const key = getApprovalDedupKey(approval, Boolean(exactApproval))
        if (seenApprovalKeys.has(key)) {
          return false
        }
        seenApprovalKeys.add(key)
        return true
      }),
      Boolean(exactApproval),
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
        const orders = await this.signBulkOrder(allOrderComponents, offerer)
        return orders
      },
    } as const

    const actions = [...allApprovalActions, createBulkOrdersAction] as const

    return {
      actions,
      executeAllActions: () =>
        executeAllActions(actions) as Promise<OrderWithCounter[]>,
      executeApprovals: () => executeApprovals(actions),
    }
  }

  /**
   * Formats an order for creation.
   */
  private async _formatOrder(
    signer: Signer | JsonRpcSigner,
    offerer: string,
    exactApproval: boolean,
    {
      conduitKey = this.defaultConduitKey,
      zone = ethers.ZeroAddress,
      zoneHash = ethers.ZeroHash,
      startTime = Math.floor(Date.now() / 1000).toString(),
      endTime = MAX_INT.toString(),
      offer,
      consideration,
      counter,
      allowPartialFills,
      restrictedByZone,
      fees,
      domain,
      salt,
    }: CreateOrderInput,
  ) {
    const offerItems = offer.map(mapInputItemToOfferItem)
    const considerationItems = [
      ...consideration.map(consideration => ({
        ...mapInputItemToOfferItem(consideration),
        recipient: consideration.recipient ?? offerer,
      })),
    ]

    if (
      fees?.length &&
      !areAllCurrenciesSame({
        offer: offerItems,
        consideration: considerationItems,
      })
    ) {
      throw new Error(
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

    const considerationItemsWithFees = [
      ...deductFees(considerationItems, fees),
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
                BigInt(startAmount) > 0n || BigInt(endAmount) > 0n,
            ) ?? [])
        : []),
    ]

    const saltFollowingConditional =
      salt !== undefined
        ? `0x${ethers.toBeHex(salt).slice(2).padStart(64, "0")}`
        : generateRandomSalt(domain)

    const orderComponents: OrderComponents = {
      offerer,
      zone,
      zoneHash,
      startTime,
      endTime,
      orderType,
      offer: offerItems,
      consideration: considerationItemsWithFees,
      totalOriginalConsiderationItems: considerationItemsWithFees.length,
      salt: saltFollowingConditional,
      conduitKey,
      counter: (counter ?? (await this.getCounter(offerer))).toString(),
    }

    let balancesAndApprovals: BalancesAndApprovals = []
    const approvalActions: ApprovalAction[] = []
    // Only the balance and approval checks need the conduit's address. Seaport
    // resolves the conduit from its key onchain, so with the checks off an
    // order can use a conduit this instance has no mapping for.
    let operator: string | undefined

    if (this.config.balanceAndApprovalChecksOnOrderCreation) {
      operator = this._getConduit(conduitKey)
      balancesAndApprovals = await getBalancesAndApprovals({
        owner: offerer,
        items: offerItems,
        criterias: [],
        provider: this.provider,
        operator,
      })

      const insufficientApprovals = validateOfferBalancesAndApprovals({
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
        throw new Error(
          "Exact approval is not available for a criteria-based ERC721 order because it does not identify a single token. Approve the collection first or create the order without exactApproval.",
        )
      }

      await this._assertSignerCanApprove(signer, offerer, insufficientApprovals)

      const approvals = getApprovalActions(
        insufficientApprovals,
        exactApproval,
        signer,
      )
      approvalActions.push(...approvals)
    }

    return { orderComponents, approvalActions, operator, balancesAndApprovals }
  }

  /**
   * Approval actions are sent by the signer, so they can only approve the
   * signer's own tokens. When the offerer is another account, such as a
   * contract wallet whose owner signs for it, an approval action would grant an
   * allowance on the signer's tokens and leave the offerer's order unfillable.
   */
  private async _assertSignerCanApprove(
    signer: Signer | JsonRpcSigner,
    offerer: string,
    insufficientApprovals: InsufficientApprovals,
  ) {
    if (insufficientApprovals.length === 0) {
      return
    }

    const signerAddress = await signer.getAddress()
    if (signerAddress.toLowerCase() === offerer.toLowerCase()) {
      return
    }

    const { token, operator } = insufficientApprovals[0]
    throw new Error(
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
  private _getConduit(conduitKey: string): string {
    const conduit = this.config.conduitKeyToConduit[conduitKey.toLowerCase()]

    if (!conduit) {
      throw new Error(
        `Unknown conduit key ${conduitKey}. Add it with its conduit address to the conduitKeyToConduit setting.`,
      )
    }

    return conduit
  }

  private async _getSigner(
    accountAddress?: string,
  ): Promise<Signer | JsonRpcSigner> {
    if (this.signer) {
      return this.signer
    }

    if (!("send" in this.provider)) {
      throw new Error(
        "Either signer or JsonRpcProvider with signer must be provided",
      )
    }

    return (this.provider as JsonRpcProvider).getSigner(accountAddress)
  }

  /**
   * Returns the corresponding order type based on whether it allows partial fills and is restricted by zone
   *
   * @param input
   * @param input.allowPartialFills Whether or not the order can be partially filled
   * @param input.restrictedByZone Whether or not the order can only be filled/cancelled by the zone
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
  private async _getDomainData() {
    const { chainId } = await this.provider.getNetwork()

    return {
      name: SEAPORT_CONTRACT_NAME,
      version: this.config.seaportVersion,
      chainId,
      verifyingContract: await this.contract.getAddress(),
    }
  }

  /**
   * Returns a raw message to be signed using EIP-712
   * @param orderParameters order parameter struct
   * @returns JSON string of the message to be signed
   */
  private async _getMessageToSign(orderComponents: OrderComponents) {
    const domainData = await this._getDomainData()

    return JSON.stringify(
      TypedDataEncoder.getPayload(
        domainData,
        EIP_712_ORDER_TYPE,
        orderComponents,
      ),
    )
  }

  /**
   * Returns a raw bulk order message to be signed using EIP-712
   * @param orderParameters order parameter struct
   * @param counter counter of the order
   * @returns JSON string of the message to be signed
   */
  private async _getBulkMessageToSign(orderComponents: OrderComponents[]) {
    const domainData = await this._getDomainData()

    const tree = getBulkOrderTree(orderComponents)
    const bulkOrderType = tree.types
    const chunks = tree.getDataToSign()

    return JSON.stringify(
      TypedDataEncoder.getPayload(domainData, bulkOrderType, { tree: chunks }),
    )
  }

  /**
   * Submits a request to your provider to sign the order. Signed orders are used for off-chain order books.
   * @param orderComponents standard order parameter struct
   * @param accountAddress optional account address from which to sign the order with.
   * @returns the order signature
   */
  public async signOrder(
    orderComponents: OrderComponents,
    accountAddress?: string,
  ): Promise<string> {
    const signer = await this._getSigner(accountAddress)

    const domainData = await this._getDomainData()

    const signature = await signer.signTypedData(
      domainData,
      EIP_712_ORDER_TYPE,
      orderComponents,
    )

    return this._compactOffererSignature(
      signature,
      TypedDataEncoder.hash(domainData, EIP_712_ORDER_TYPE, orderComponents),
      [orderComponents.offerer],
    )
  }

  /**
   * Submits a request to your provider to sign the bulk order. Signed orders are used for off-chain order books.
   * @param orderComponents standard order components struct
   * @param accountAddress optional account address from which to sign the order with.
   * @returns the orders with their signatures
   */
  public async signBulkOrder(
    orderComponents: OrderComponents[],
    accountAddress?: string,
  ): Promise<OrderWithCounter[]> {
    const signer = await this._getSigner(accountAddress)

    const domainData = await this._getDomainData()
    const tree = getBulkOrderTree(orderComponents)
    const bulkOrderType = tree.types
    const chunks = tree.getDataToSign()
    const value = { tree: chunks }

    const signature = this._compactOffererSignature(
      await signer.signTypedData(domainData, bulkOrderType, value),
      TypedDataEncoder.hash(domainData, bulkOrderType, value),
      orderComponents.map(({ offerer }) => offerer),
    )

    // Seaport reads a bulk order signature as 64 or 65 bytes followed by the
    // proof. At any other length it checks the whole value against the single
    // order's digest, which this signature does not cover, so the orders would
    // be returned but could never be fulfilled.
    const signatureLength = ethers.dataLength(signature)
    if (signatureLength !== 64 && signatureLength !== 65) {
      throw new Error(
        `Seaport only reads a 64 or 65 byte signature as a bulk order signature, but the signer returned ${signatureLength} bytes, as a contract wallet with more than one owner does. Sign these orders one at a time with signOrder or createOrder instead.`,
      )
    }

    const orders: OrderWithCounter[] = orderComponents.map((parameters, i) => ({
      parameters,
      signature: tree.getEncodedProofAndSignature(i, signature),
    }))

    return orders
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
   * ECDSA path never uses, such as the 31 or 32 of a Safe eth_sign signature,
   * which ethers refuses to parse.
   */
  private _compactOffererSignature(
    signature: string,
    digest: string,
    offerers: string[],
  ): string {
    if (signature.length !== 132) {
      return signature
    }

    let recoveredSigner: string
    try {
      recoveredSigner = ethers.recoverAddress(digest, signature)
    } catch {
      return signature
    }

    return offerers.every(
      offerer => offerer.toLowerCase() === recoveredSigner.toLowerCase(),
    )
      ? ethers.Signature.from(signature).compactSerialized
      : signature
  }

  /**
   * Cancels a list of orders so that they are no longer fulfillable.
   *
   * @param orders list of order components
   * @param accountAddress optional account address from which to cancel the orders from.
   * @param domain optional domain to be hashed and appended to calldata
   * @param overrides any transaction overrides the client wants, ignored if not set
   * @returns the set of transaction methods that can be used
   */
  public cancelOrders(
    orders: OrderComponents[],
    accountAddress?: string,
    domain?: string,
    overrides?: Overrides,
  ): TransactionMethods<ContractMethodReturnType<SeaportContract, "cancel">> {
    return getTransactionMethods(
      this._getSigner(accountAddress),
      this.contract,
      "cancel",
      [orders, overrides],
      domain,
    )
  }

  /**
   * Bulk cancels all existing orders for a given account
   * @param offerer the account to bulk cancel orders on
   * @param domain optional domain to be hashed and appended to calldata
   * @param overrides any transaction overrides the client wants, ignored if not set
   * @returns the set of transaction methods that can be used
   */
  public bulkCancelOrders(
    offerer?: string,
    domain?: string,
    overrides?: Overrides,
  ): TransactionMethods<
    ContractMethodReturnType<SeaportContract, "incrementCounter">
  > {
    return getTransactionMethods(
      this._getSigner(offerer),
      this.contract,
      "incrementCounter",
      [overrides],
      domain,
    )
  }

  /**
   * Approves a list of orders on-chain. This allows accounts to fulfill the order without requiring
   * a signature. Can also check if an order is valid using `staticCall`
   * @param orders list of order structs
   * @param accountAddress optional account address to approve orders.
   * @param domain optional domain to be hashed and appended to calldata
   * @param overrides any transaction overrides the client wants, ignored if not set
   * @returns the set of transaction methods that can be used
   */
  public validate(
    orders: Order[],
    accountAddress?: string,
    domain?: string,
    overrides?: Overrides,
  ): TransactionMethods<ContractMethodReturnType<SeaportContract, "validate">> {
    return getTransactionMethods(
      this._getSigner(accountAddress),
      this.contract,
      "validate",
      [orders, overrides],
      domain,
    )
  }

  /**
   * Returns the order status given an order hash
   * @param orderHash the hash of the order
   * @returns an order status struct
   */
  public async getOrderStatus(orderHash: string): Promise<OrderStatus> {
    const result = await this.contract.getOrderStatus(orderHash)
    const [isValidated, isCancelled, totalFilled, totalSize] = result
    return { isValidated, isCancelled, totalFilled, totalSize }
  }

  /**
   * Gets the counter of a given offerer
   * @param offerer the offerer to get the counter of
   * @returns counter as a number
   */
  public getCounter(offerer: string): Promise<bigint> {
    return this.contract.getCounter(offerer)
  }

  /**
   * A counter increment leaves the old hash's status untouched. Check the
   * current hash and let Seaport evaluate signatures, including ERC-1271.
   */
  private async _getOrderStatusForFulfiller(
    order: OrderWithCounter,
    fulfillerAddress: string,
  ): Promise<OrderStatus> {
    const orderParameters = order.parameters
    const [orderStatus, counter] = await Promise.all([
      this.getOrderStatus(this.getOrderHash(orderParameters)),
      this.getCounter(orderParameters.offerer),
    ])

    if (BigInt(orderParameters.counter) === counter) {
      return orderStatus
    }

    const currentStatus = await this.getOrderStatus(
      this.getOrderHash({ ...orderParameters, counter: counter.toString() }),
    )
    if (
      currentStatus.isCancelled ||
      currentStatus.isValidated ||
      orderParameters.offerer.toLowerCase() === fulfillerAddress.toLowerCase()
    ) {
      return currentStatus
    }

    try {
      await this.contract.validate.staticCall([order], {
        from: fulfillerAddress,
      })
      return currentStatus
    } catch (error) {
      // Only a signature rejection establishes that the counter invalidated
      // the order. Surface provider errors instead of silently dropping it.
      if (
        typeof error !== "object" ||
        error === null ||
        !("data" in error) ||
        typeof error.data !== "string" ||
        !ethers.isHexString(error.data) ||
        error.data.length < 10
      )
        throw error
      const reason = this.contract.interface.getError(
        error.data.slice(0, 10),
      )?.name
      if (
        reason === "InvalidSigner" ||
        reason === "InvalidSignature" ||
        reason === "BadContractSignature" ||
        reason === "BadSignatureV"
      ) {
        return { ...currentStatus, isCancelled: true }
      }
      throw error
    }
  }

  /**
   * Calculates the order hash of order components so we can forgo executing a request to the contract
   * This saves us RPC calls and latency.
   */
  public getOrderHash = (orderComponents: OrderComponents): string => {
    const offerItemTypeString =
      "OfferItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount)"
    const considerationItemTypeString =
      "ConsiderationItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount,address recipient)"
    const orderComponentsPartialTypeString =
      "OrderComponents(address offerer,address zone,OfferItem[] offer,ConsiderationItem[] consideration,uint8 orderType,uint256 startTime,uint256 endTime,bytes32 zoneHash,uint256 salt,bytes32 conduitKey,uint256 counter)"
    const orderTypeString = `${orderComponentsPartialTypeString}${considerationItemTypeString}${offerItemTypeString}`

    const offerItemTypeHash = ethers.keccak256(
      ethers.toUtf8Bytes(offerItemTypeString),
    )
    const considerationItemTypeHash = ethers.keccak256(
      ethers.toUtf8Bytes(considerationItemTypeString),
    )
    const orderTypeHash = ethers.keccak256(ethers.toUtf8Bytes(orderTypeString))

    const offerHash = ethers.keccak256(
      "0x" +
        orderComponents.offer
          .map(offerItem => {
            return ethers
              .keccak256(
                "0x" +
                  [
                    offerItemTypeHash.slice(2),
                    offerItem.itemType.toString().padStart(64, "0"),
                    offerItem.token.slice(2).padStart(64, "0"),
                    ethers
                      .toBeHex(offerItem.identifierOrCriteria)
                      .slice(2)
                      .padStart(64, "0"),
                    ethers
                      .toBeHex(offerItem.startAmount)
                      .slice(2)
                      .padStart(64, "0"),
                    ethers
                      .toBeHex(offerItem.endAmount)
                      .slice(2)
                      .padStart(64, "0"),
                  ].join(""),
              )
              .slice(2)
          })
          .join(""),
    )

    const considerationHash = ethers.keccak256(
      "0x" +
        orderComponents.consideration
          .map(considerationItem => {
            return ethers
              .keccak256(
                "0x" +
                  [
                    considerationItemTypeHash.slice(2),
                    considerationItem.itemType.toString().padStart(64, "0"),
                    considerationItem.token.slice(2).padStart(64, "0"),
                    ethers
                      .toBeHex(considerationItem.identifierOrCriteria)
                      .slice(2)
                      .padStart(64, "0"),
                    ethers
                      .toBeHex(considerationItem.startAmount)
                      .slice(2)
                      .padStart(64, "0"),
                    ethers
                      .toBeHex(considerationItem.endAmount)
                      .slice(2)
                      .padStart(64, "0"),
                    considerationItem.recipient.slice(2).padStart(64, "0"),
                  ].join(""),
              )
              .slice(2)
          })
          .join(""),
    )

    const derivedOrderHash = ethers.keccak256(
      "0x" +
        [
          orderTypeHash.slice(2),
          orderComponents.offerer.slice(2).padStart(64, "0"),
          orderComponents.zone.slice(2).padStart(64, "0"),
          offerHash.slice(2),
          considerationHash.slice(2),
          orderComponents.orderType.toString().padStart(64, "0"),
          ethers.toBeHex(orderComponents.startTime).slice(2).padStart(64, "0"),
          ethers.toBeHex(orderComponents.endTime).slice(2).padStart(64, "0"),
          orderComponents.zoneHash.slice(2),
          ethers.toBeHex(orderComponents.salt).slice(2).padStart(64, "0"),
          orderComponents.conduitKey.slice(2).padStart(64, "0"),
          ethers.toBeHex(orderComponents.counter).slice(2).padStart(64, "0"),
        ].join(""),
    )

    return derivedOrderHash
  }

  /**
   * Fulfills an order through either the basic method or the standard method
   * Units to fill are denominated by the max possible size of the order, which is the greatest common denominator (GCD).
   * We expose a helper to get this: getMaximumSizeForOrder
   * i.e. If the maximum size of an order is 4, supplying 2 as the units to fulfill will fill half of the order: ;
   * @param input
   * @param input.order The standard order struct
   * @param input.unitsToFill the number of units to fill for the given order. Only used if you wish to partially fill an order
   * @param input.offerCriteria an array of criteria with length equal to the number of offer criteria items
   * @param input.considerationCriteria an array of criteria with length equal to the number of consideration criteria items
   * @param input.tips an array of optional condensed consideration items to be added onto a fulfillment
   * @param input.extraData extra data supplied to the order
   * @param input.accountAddress optional address from which to fulfill the order from
   * @param input.conduitKey the conduitKey to source approvals from
   * @param input.recipientAddress optional recipient to forward the offer to as opposed to the fulfiller.
   *                               Defaults to the zero address which means the offer goes to the fulfiller
   * @param input.domain optional domain to be hashed and appended to calldata
   * @param input.exactApproval optional boolean to indicate whether the approval should be exact or not
   * @param input.overrides any transaction overrides the client wants, ignored if not set
   * @returns a use case containing the set of approval actions and fulfillment action
   */
  public async fulfillOrder({
    order,
    unitsToFill,
    offerCriteria = [],
    considerationCriteria = [],
    tips = [],
    extraData = "0x",
    accountAddress,
    conduitKey = this.defaultConduitKey,
    recipientAddress = ethers.ZeroAddress,
    domain,
    exactApproval = false,
    overrides,
  }: {
    order: OrderWithCounter
    unitsToFill?: BigNumberish
    offerCriteria?: InputCriteria[]
    considerationCriteria?: InputCriteria[]
    tips?: TipInputItem[]
    extraData?: string
    accountAddress?: string
    conduitKey?: string
    recipientAddress?: string
    domain?: string
    exactApproval?: boolean
    overrides?: Overrides
  }): Promise<
    OrderUseCase<
      ExchangeAction<
        ContractMethodReturnType<
          SeaportContract,
          "fulfillBasicOrder" | "fulfillOrder" | "fulfillAdvancedOrder"
        >
      >
    >
  > {
    if (!order.signature) {
      throw new Error("Order is missing signature")
    }

    assertUnitsToFillIsPositive(unitsToFill)

    const { parameters: orderParameters } = order
    const { offerer, offer, consideration } = orderParameters

    const fulfiller = await this._getSigner(accountAddress)

    const fulfillerAddress = await fulfiller.getAddress()

    const offererOperator = this._getConduit(orderParameters.conduitKey)

    const fulfillerOperator = this._getConduit(conduitKey)

    const tipConsiderationItems = tips.map(tip => ({
      ...mapInputItemToOfferItem(tip),
      recipient: tip.recipient,
    }))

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
        provider: this.provider,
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
        provider: this.provider,
        operator: fulfillerOperator,
      }),
      this.provider.getBlock("latest"),
      this._getOrderStatusForFulfiller(order, fulfillerAddress),
    ])

    const currentBlockTimestamp = currentBlock!.timestamp

    scaleOrderStatusToMaxUnits(order, orderStatus)

    const { totalFilled, totalSize } = orderStatus

    const sanitizedOrder = validateAndSanitizeFromOrderStatus(
      order,
      orderStatus,
    )

    const timeBasedItemParams = {
      startTime: sanitizedOrder.parameters.startTime,
      endTime: sanitizedOrder.parameters.endTime,
      currentBlockTimestamp,
      ascendingAmountTimestampBuffer:
        this.config.ascendingAmountFulfillmentBuffer,
    }

    const isRecipientSelf = offerItemsLandWithFulfiller(
      recipientAddress,
      fulfillerAddress,
    )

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
      // TODO: Use fulfiller proxy if there are approvals needed directly, but none needed for proxy
      return fulfillBasicOrder(
        {
          order: sanitizedOrder,
          seaportContract: this.contract,
          offererBalancesAndApprovals,
          fulfillerBalancesAndApprovals,
          timeBasedItemParams,
          conduitKey,
          offererOperator,
          fulfillerOperator,
          signer: fulfiller,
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
        order: sanitizedOrder,
        unitsToFill,
        totalFilled,
        totalSize,
        offerCriteria,
        considerationCriteria,
        tips: tipConsiderationItems,
        extraData,
        seaportContract: this.contract,
        offererBalancesAndApprovals,
        fulfillerBalancesAndApprovals,
        timeBasedItemParams,
        conduitKey,
        signer: fulfiller,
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
   * Fulfills an order through best-effort fashion. Orders that fail will not revert the whole transaction
   * unless there's an issue with approvals or balance checks
   * @param input
   * @param input.fulfillOrderDetails list of helper order details
   * @param input.accountAddress the account to fulfill orders on
   * @param input.conduitKey the key from which to source approvals from
   * @param input.recipientAddress optional recipient to forward the offer to as opposed to the fulfiller.
   *                               Defaults to the zero address which means the offer goes to the fulfiller
   * @param input.domain optional domain to be hashed and appended to calldata
   * @param input.exactApproval optional boolean to indicate whether the approval should be exact or not
   * @param input.overrides any transaction overrides the client wants, ignored if not set
   * @returns a use case containing the set of approval actions and fulfillment action
   */
  public async fulfillOrders({
    fulfillOrderDetails,
    accountAddress,
    conduitKey = this.defaultConduitKey,
    recipientAddress = ethers.ZeroAddress,
    domain,
    exactApproval = false,
    overrides,
  }: {
    fulfillOrderDetails: {
      order: OrderWithCounter
      unitsToFill?: BigNumberish
      offerCriteria?: InputCriteria[]
      considerationCriteria?: InputCriteria[]
      tips?: TipInputItem[]
      extraData?: string
    }[]
    accountAddress?: string
    conduitKey?: string
    recipientAddress?: string
    domain?: string
    exactApproval?: boolean
    overrides?: Overrides
  }) {
    if (
      fulfillOrderDetails.some(orderDetails => !orderDetails.order.signature)
    ) {
      throw new Error("All orders must include signatures")
    }

    for (const { unitsToFill } of fulfillOrderDetails) {
      assertUnitsToFillIsPositive(unitsToFill)
    }

    const fulfiller = await this._getSigner(accountAddress)

    const fulfillerAddress = await fulfiller.getAddress()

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
      tips.map(tip => ({
        ...mapInputItemToOfferItem(tip),
        recipient: tip.recipient,
      })),
    )
    const allOfferCriteria = fulfillOrderDetails.flatMap(
      ({ offerCriteria = [] }) => offerCriteria,
    )
    const allConsiderationCriteria = fulfillOrderDetails.flatMap(
      ({ considerationCriteria = [] }) => considerationCriteria,
    )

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
            provider: this.provider,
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
        provider: this.provider,
      }),
      this.provider.getBlock("latest"),
      Promise.all(
        fulfillOrderDetails.map(({ order }) =>
          this._getOrderStatusForFulfiller(order, fulfillerAddress),
        ),
      ),
    ])

    const ordersMetadata: FulfillOrdersMetadata = fulfillOrderDetails.map(
      (orderDetails, index) => {
        const order = {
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
        }

        return order
      },
    )

    return fulfillAvailableOrders({
      ordersMetadata,
      seaportContract: this.contract,
      fulfillerBalancesAndApprovals,
      currentBlockTimestamp: currentBlock!.timestamp,
      ascendingAmountTimestampBuffer:
        this.config.ascendingAmountFulfillmentBuffer,
      fulfillerOperator,
      signer: fulfiller,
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
   * @param input.accountAddress Optional address to send the transaction from.
   * @param input.domain Optional domain to be hashed and appended to calldata.
   * @returns A set of transaction methods (transact, estimateGas, staticCall, buildTransaction).
   */
  public matchOrders({
    orders,
    fulfillments,
    overrides,
    accountAddress,
    domain,
  }: {
    orders: (OrderWithCounter | Order)[]
    fulfillments: MatchOrdersFulfillment[]
    overrides?: Overrides
    accountAddress?: string
    domain?: string
  }): TransactionMethods<
    ContractMethodReturnType<SeaportContract, "matchOrders">
  > {
    this._validateMatchOrdersNativeValue(
      orders.map(o => o.parameters),
      overrides,
    )

    return getTransactionMethods(
      this._getSigner(accountAddress),
      this.contract,
      "matchOrders",
      [orders, fulfillments, overrides],
      domain,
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
   * @param input.accountAddress Optional address to send the transaction from.
   * @param input.domain Optional domain to be hashed and appended to calldata.
   * @returns A set of transaction methods (transact, estimateGas, staticCall, buildTransaction).
   */
  public matchAdvancedOrders({
    orders,
    criteriaResolvers,
    fulfillments,
    recipient,
    overrides,
    accountAddress,
    domain,
  }: {
    orders: AdvancedOrder[]
    criteriaResolvers: CriteriaResolver[]
    fulfillments: MatchOrdersFulfillment[]
    recipient: string
    overrides?: Overrides
    accountAddress?: string
    domain?: string
  }): TransactionMethods<
    ContractMethodReturnType<SeaportContract, "matchAdvancedOrders">
  > {
    this._validateMatchOrdersNativeValue(
      orders.map(o => o.parameters),
      overrides,
    )

    return getTransactionMethods(
      this._getSigner(accountAddress),
      this.contract,
      "matchAdvancedOrders",
      [orders, criteriaResolvers, fulfillments, recipient, overrides],
      domain,
    )
  }

  /**
   * Set a domain on the canonical domain registry.
   * @param domain The domain to set
   * @param accountAddress Address to send the transaction from
   * @param overrides Any transaction overrides the client wants, ignored if not set
   * @returns The domain tag (4 byte keccak hash of the domain)
   */
  public setDomain(
    domain: string,
    accountAddress?: string,
    overrides?: Overrides,
  ): TransactionMethods<ContractMethodReturnType<DomainRegistry, "setDomain">> {
    return getTransactionMethods(
      this._getSigner(accountAddress),
      this.domainRegistry,
      "setDomain",
      [domain, overrides],
    )
  }

  /**
   * Get the number of domains registered under a domain tag.
   * @param tag The domain tag.
   * @returns The number of domains registered under the tag.
   */
  public getNumberOfDomains(tag: string): Promise<bigint> {
    return this.domainRegistry.getNumberOfDomains(tag)
  }

  /**
   * Gets the domain at a given index under a domain tag.
   * @param tag The domain tag.
   * @param index The index.
   * @returns The domain at the index for the given tag.
   */
  public async getDomain(tag: string, index: number): Promise<string> {
    try {
      return await this.domainRegistry.getDomain(tag, index)
    } catch (error) {
      // The registry reads `_registry[tag].length - 1` before bounds-checking
      // the index, so a tag with no registered domains underflows and reverts
      // with Panic(0x11) instead of DomainIndexOutOfRange. The registry is
      // deployed and immutable, so the empty case is translated here. A tag
      // that does have domains already reverts with DomainIndexOutOfRange and
      // is left to propagate untouched.
      const totalDomains = await this.domainRegistry
        .getNumberOfDomains(tag)
        .catch(() => undefined)

      if (totalDomains === 0n) {
        throw new Error(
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
  public async getDomains(tag: string): Promise<string[]> {
    try {
      return await this.domainRegistry.getDomains(tag)
    } catch {
      // If there are too many domains set under the tag, it will revert when trying to return in memory.
      // This fallback will manually query each index to get the full list of domains.
      const totalDomains = await this.domainRegistry.getNumberOfDomains(tag)

      const domainArray = Promise.all(
        [...Array(Number(totalDomains)).keys()].map(i =>
          this.domainRegistry.getDomain(tag, i),
        ),
      )

      return await domainArray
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
    overrides?: Overrides,
  ) {
    const hasNativeToken = orderParams.some(
      params =>
        params.offer.some(item => item.itemType === ItemType.NATIVE) ||
        params.consideration.some(item => item.itemType === ItemType.NATIVE),
    )

    if (hasNativeToken && overrides?.value == null) {
      throw new Error(
        "Orders contain native ETH items but no `value` was provided in overrides. " +
          "Pass the required ETH amount via `overrides: { value }` to avoid a revert.",
      )
    }
  }
}
