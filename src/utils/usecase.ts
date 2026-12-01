import {
  type Abi,
  type BaseError,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  concat,
  decodeFunctionResult,
  encodeFunctionData,
  getContractError,
  type Hex,
  keccak256,
  slice,
  stringToHex,
} from "viem"
import { SeaportError } from "../errors"
import type {
  AccountOption,
  BuiltTransaction,
  CreateBulkOrdersAction,
  CreateOrderAction,
  ExchangeAction,
  OrderUseCase,
  ReceiptOptions,
  SeaportConfig,
  TransactionMethods,
  TransactionOverrides,
} from "../types"

export type Clients = Pick<SeaportConfig, "publicClient" | "walletClient"> & {
  /**
   * The public client's chain id, when the operation already read it with its
   * other reads: the chain its balance, approval and order checks ran on.
   */
  publicChainId?: number
}

/**
 * Whether `account` is a viem local account, which signs in process. viem
 * signs its transactions for the wallet client's `chain`, so that chain is the
 * one the transaction is for, whatever the wallet's transport is connected to.
 */
export const isLocalAccount = (
  account: AccountOption | undefined,
): account is Extract<AccountOption, { type: "local" }> =>
  typeof account === "object" && account.type === "local"

/**
 * Sends every approval transaction in a use case and waits for its receipt,
 * without performing the use case's final action.
 *
 * Useful when the offerer approves an order onchain instead of by signature,
 * for example through Seaport's `validate()`. A smart contract account may not
 * be able to produce an offchain signature at all, so requesting one in order
 * to build the order is a hard blocker rather than just a wasted prompt. Pair
 * this with the create action's `orderComponents` to get a ready-to-validate
 * order without any signature request.
 *
 * Approvals run sequentially because they are transactions from a single
 * account and take consecutive nonces. Each is awaited to its receipt, and a
 * reverted approval throws, because what follows depends on it.
 *
 * Note that this grants the approvals and then stops, so abandoning the flow
 * afterwards leaves them standing with no order behind them. With the default
 * `exactApproval: false` an ERC721/ERC1155 approval is `setApprovalForAll`,
 * which is collection-wide. Callers who may not go on to create or fulfill
 * should prefer `exactApproval: true`, or revoke afterwards.
 */
export const executeApprovals = async <
  T extends CreateOrderAction | CreateBulkOrdersAction | ExchangeAction,
>(
  actions: OrderUseCase<T>["actions"],
  publicClient: SeaportConfig["publicClient"],
  { confirmations, timeout }: ReceiptOptions = {},
) => {
  for (let i = 0; i < actions.length - 1; i++) {
    const action = actions[i]
    if (action.type === "approval") {
      const hash = await action.transactionMethods.transact()
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        confirmations,
        timeout,
      })
      if (receipt.status !== "success") {
        throw new SeaportError(
          "APPROVAL_REVERTED",
          `The approval of ${action.operator} for ${action.token} reverted in transaction ${hash}.`,
        )
      }
    }
  }
}

export const executeAllActions = async <
  T extends CreateOrderAction | CreateBulkOrdersAction | ExchangeAction,
>(
  actions: OrderUseCase<T>["actions"],
  publicClient: SeaportConfig["publicClient"],
  options?: ReceiptOptions,
) => {
  await executeApprovals(actions, publicClient, options)

  const finalAction = actions[actions.length - 1] as T

  switch (finalAction.type) {
    case "create":
      return finalAction.createOrder()
    case "createBulk":
      return finalAction.createBulkOrders()
    default:
      return finalAction.transactionMethods.transact()
  }
}

/**
 * Throws unless the wallet client is on the public client's chain. Every
 * check before a send or a signature (balances, approvals, order status, gas,
 * the EIP-712 domain's chain id) reads the public client, so a wallet on
 * another chain would send or sign for a chain nothing was checked on.
 *
 * Resolves to the public client's chain id. For a local account with a
 * configured chain, and a public chain id the operation already read, this
 * makes no request.
 */
export const assertSameChain = async (
  { publicClient, walletClient, publicChainId }: Clients,
  account: AccountOption | undefined,
): Promise<number> => {
  const [walletChainId, publicId] = await Promise.all([
    walletClient &&
      (isLocalAccount(account) && walletClient.chain
        ? walletClient.chain.id
        : walletClient.getChainId()),
    publicChainId ?? publicClient.getChainId(),
  ])
  if (walletChainId !== undefined && walletChainId !== publicId) {
    throw new SeaportError(
      "CHAIN_MISMATCH",
      `The walletClient is on chain ${walletChainId} but the publicClient is on chain ${publicId}. Use clients for the same chain, or switch the wallet's chain.`,
    )
  }
  return publicId
}

/** The four byte tag a domain adds to calldata: the first four bytes of its keccak256. */
export const getTagFromDomain = (domain: string): Hex =>
  slice(keccak256(stringToHex(domain)), 0, 4)

const feeFields = ({
  gas,
  gasPrice,
  maxFeePerGas,
  maxPriorityFeePerGas,
  nonce,
  authorizationList,
}: TransactionOverrides) =>
  Object.fromEntries(
    Object.entries({
      gas,
      gasPrice,
      maxFeePerGas,
      maxPriorityFeePerGas,
      nonce,
      authorizationList,
    }).filter(([, value]) => value !== undefined),
  )

export const getTransactionMethods = <
  const TAbi extends Abi,
  TFunctionName extends ContractFunctionName<TAbi, "nonpayable" | "payable">,
>({
  clients,
  account,
  address,
  abi,
  functionName,
  args,
  domain,
  overrides: initialOverrides,
}: {
  clients: Clients
  account?: AccountOption
  address: `0x${string}`
  abi: TAbi
  functionName: TFunctionName
  args: ContractFunctionArgs<
    TAbi,
    "nonpayable" | "payable",
    TFunctionName
  > extends infer A
    ? A extends readonly unknown[]
      ? A
      : never
    : never
  domain?: string
  overrides?: TransactionOverrides
}): TransactionMethods<
  ContractFunctionReturnType<TAbi, "nonpayable" | "payable", TFunctionName>
> => {
  const { publicClient, walletClient } = clients
  const sender = account ?? walletClient?.account

  // A key the caller left undefined (say `value: maybeValue`) keeps the
  // value already set, such as the native amount a fulfillment computed.
  const merge = (overrides?: TransactionOverrides): TransactionOverrides => ({
    ...initialOverrides,
    ...Object.fromEntries(
      Object.entries(overrides ?? {}).filter(
        ([, value]) => value !== undefined,
      ),
    ),
  })

  // Synchronous: encoding the call and the domain tag needs no I/O.
  const buildTransaction = (
    overrides?: TransactionOverrides,
  ): BuiltTransaction => {
    const encoded = encodeFunctionData({
      abi,
      functionName,
      args,
    } as Parameters<typeof encodeFunctionData>[0])

    const { value, authorizationList } = merge(overrides)
    return {
      to: address,
      data: domain ? concat([encoded, getTagFromDomain(domain)]) : encoded,
      value: value ?? 0n,
      ...(authorizationList ? { authorizationList } : {}),
    }
  }

  // Reported the way viem's writeContract and simulateContract report a
  // revert: a ContractFunctionExecutionError whose cause is a
  // ContractFunctionRevertedError with the Seaport error decoded by name.
  const asContractError = (error: unknown) =>
    getContractError(error as BaseError, {
      abi,
      address,
      args,
      functionName,
      sender: typeof sender === "string" ? sender : sender?.address,
    })

  return {
    buildTransaction,
    simulate: async overrides => {
      const merged = merge(overrides)
      const { to, data, value } = buildTransaction(merged)
      try {
        const { data: result } = await publicClient.call({
          account: sender,
          to,
          data,
          value,
          ...feeFields(merged),
        })
        return decodeFunctionResult({
          abi,
          functionName,
          data: result ?? "0x",
        } as Parameters<typeof decodeFunctionResult>[0]) as any
      } catch (error) {
        throw asContractError(error)
      }
    },
    estimateGas: async overrides => {
      const merged = merge(overrides)
      const { to, data, value } = buildTransaction(merged)
      try {
        return await publicClient.estimateGas({
          account: sender,
          to,
          data,
          value,
          ...feeFields(merged),
        })
      } catch (error) {
        throw asContractError(error)
      }
    },
    transact: async overrides => {
      if (!walletClient) {
        throw new SeaportError(
          "MISSING_WALLET_CLIENT",
          "Sending a transaction needs a walletClient. Pass one to the Seaport constructor.",
        )
      }
      if (!sender) {
        throw new SeaportError(
          "MISSING_ACCOUNT",
          "No account to send from. Pass `account`, or create the walletClient with an account.",
        )
      }
      await assertSameChain(clients, sender)
      const merged = merge(overrides)
      const { to, data, value } = buildTransaction(merged)
      try {
        // Estimate first, as ethers did. A JSON-RPC account sends
        // eth_sendTransaction as is, and a node that fills in the gas itself
        // mines a transaction that reverts instead of rejecting it, charging
        // gas and losing the decoded error. A local account needs no separate
        // estimate: viem fills in its gas before signing, and a call that
        // would revert throws there with the revert data.
        const gas =
          merged.gas ??
          (isLocalAccount(sender)
            ? undefined
            : await publicClient.estimateGas({
                account: sender,
                to,
                data,
                value,
                ...feeFields(merged),
              }))
        return await walletClient.sendTransaction({
          account: sender,
          chain: walletClient.chain ?? null,
          to,
          data,
          value,
          ...feeFields(merged),
          gas,
        } as Parameters<typeof walletClient.sendTransaction>[0])
      } catch (error) {
        throw asContractError(error)
      }
    },
  }
}
