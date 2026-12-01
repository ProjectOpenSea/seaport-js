import type {
  Abi,
  Address,
  ContractFunctionArgs,
  ContractFunctionName,
  ContractFunctionReturnType,
} from "viem"
import type { SeaportConfig } from "../types"

export type ReadResult<T = unknown> =
  | { status: "success"; result: T }
  | { status: "failure"; error: Error }

/** Returns a read's value, or throws the error the read failed with. */
export const unwrap = <T>(read: ReadResult<T>): T => {
  if (read.status === "failure") {
    throw read.error
  }
  return read.result
}

/**
 * The Multicall3 getters reads use, besides `aggregate3`, which viem's
 * `multicall` brings. viem's own `multicall3Abi` lacks them in the oldest
 * viem the peer range allows.
 */
const multicall3Abi = [
  {
    type: "function",
    name: "getEthBalance",
    stateMutability: "view",
    inputs: [{ name: "addr", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
  },
  {
    type: "function",
    name: "getCurrentBlockTimestamp",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "timestamp", type: "uint256" }],
  },
  {
    type: "function",
    name: "getChainId",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "chainid", type: "uint256" }],
  },
] as const

type ContractRead = {
  address: Address
  abi: Abi
  functionName: string
  args?: readonly unknown[]
}

type Pending = {
  call: ContractRead
  resolve: (result: ReadResult) => void
}

/**
 * Collects the onchain reads one operation needs and sends them together.
 *
 * Each read is queued first, and `flush()` sends every queued read as one
 * Multicall3 `aggregate3` call: a fulfillment's balance and approval checks,
 * order statuses, counters, block timestamp and chain id take one request and
 * one round trip, whatever the number of orders and items, and all of them read
 * the same block. viem's `batch.multicall` client option merges reads only
 * when they are issued in the same tick, and cannot merge the native balance,
 * block timestamp or chain id, which are not contract reads.
 *
 * Native balances, the block timestamp and the chain id come from Multicall3's
 * `getEthBalance`, `getCurrentBlockTimestamp` and `getChainId`. On a chain
 * without a Multicall3 deployment (or a client without a chain), every read is
 * sent as its own request, all in parallel, so the operation still waits for a
 * single round trip.
 *
 * A read never rejects: it resolves to a `ReadResult`, so a read whose value
 * turns out not to be needed (an ERC721 `getApproved` when the operator is
 * already approved for all) can fail without an unhandled rejection. Use
 * `unwrap` on the reads whose failure should propagate.
 */
export class Reads {
  private pending: Pending[] = []
  private queued = new Map<string, Promise<ReadResult>>()
  private rpc: Promise<void>[] = []
  private readonly multicallAddress?: Address

  constructor(private readonly publicClient: SeaportConfig["publicClient"]) {
    this.multicallAddress = publicClient.chain?.contracts?.multicall3?.address
  }

  /**
   * Queues a contract read. The same read queued twice, such as the offerer's
   * `isApprovedForAll` for every order of a bulk listing on one collection,
   * is sent once and shared.
   */
  contract<
    const TAbi extends Abi,
    TFunctionName extends ContractFunctionName<TAbi, "pure" | "view">,
  >(call: {
    address: Address
    abi: TAbi
    functionName: TFunctionName
    args?: ContractFunctionArgs<TAbi, "pure" | "view", TFunctionName>
  }): Promise<
    ReadResult<ContractFunctionReturnType<TAbi, "pure" | "view", TFunctionName>>
  > {
    const key = `call:${call.address.toLowerCase()}:${call.functionName}:${(
      (call.args ?? []) as readonly unknown[]
    )
      .map(arg => String(arg).toLowerCase())
      .join(",")}`
    let read = this.queued.get(key)
    if (!read) {
      read = new Promise(resolve => {
        this.pending.push({ call: call as ContractRead, resolve })
      })
      this.queued.set(key, read)
    }
    return read as Promise<
      ReadResult<
        ContractFunctionReturnType<TAbi, "pure" | "view", TFunctionName>
      >
    >
  }

  balance(owner: Address): Promise<ReadResult<bigint>> {
    if (this.multicallAddress) {
      return this.contract({
        address: this.multicallAddress,
        abi: multicall3Abi,
        functionName: "getEthBalance",
        args: [owner],
      })
    }
    return this.viaRpc(`balance:${owner.toLowerCase()}`, () =>
      this.publicClient.getBalance({ address: owner }),
    )
  }

  timestamp(): Promise<ReadResult<bigint>> {
    if (this.multicallAddress) {
      return this.contract({
        address: this.multicallAddress,
        abi: multicall3Abi,
        functionName: "getCurrentBlockTimestamp",
      })
    }
    return this.viaRpc("timestamp", () =>
      this.publicClient
        .getBlock({ blockTag: "latest" })
        .then(({ timestamp }) => timestamp),
    )
  }

  /** The chain id of the node the public client talks to. */
  chainId(): Promise<ReadResult<number>> {
    if (this.multicallAddress) {
      return this.contract({
        address: this.multicallAddress,
        abi: multicall3Abi,
        functionName: "getChainId",
      }).then(read =>
        read.status === "success"
          ? { status: "success", result: Number(read.result) }
          : read,
      )
    }
    return this.viaRpc("chainId", () => this.publicClient.getChainId())
  }

  /** Sends every read queued so far. Never rejects; see the class comment. */
  async flush(): Promise<void> {
    const pending = this.pending
    const rpc = this.rpc
    this.pending = []
    this.rpc = []
    this.queued.clear()

    await Promise.all([this.multicall(pending), ...rpc])
  }

  private viaRpc<T>(
    key: string,
    read: () => Promise<T>,
  ): Promise<ReadResult<T>> {
    let result = this.queued.get(key)
    if (!result) {
      result = new Promise(resolve => {
        this.rpc.push(
          read().then(
            result => resolve({ status: "success", result }),
            error => resolve({ status: "failure", error }),
          ),
        )
      })
      this.queued.set(key, result)
    }
    return result as Promise<ReadResult<T>>
  }

  private async multicall(pending: Pending[]) {
    if (pending.length === 0) return
    if (!this.multicallAddress) {
      await Promise.all(
        pending.map(({ call, resolve }) =>
          this.publicClient.readContract(call).then(
            result => resolve({ status: "success", result }),
            error => resolve({ status: "failure", error }),
          ),
        ),
      )
      return
    }
    try {
      const results = await this.publicClient.multicall({
        contracts: pending.map(({ call }) => call),
        allowFailure: true,
        // One request no matter how many reads; viem would otherwise split
        // the calldata into 1 KB chunks sent as separate eth_calls.
        batchSize: 0,
        multicallAddress: this.multicallAddress,
      })
      for (let i = 0; i < pending.length; i++) {
        pending[i].resolve(results[i] as ReadResult)
      }
    } catch (error) {
      for (const { resolve } of pending) {
        resolve({ status: "failure", error: error as Error })
      }
    }
  }
}

/**
 * Runs `queue`, which queues its reads on a fresh `Reads` and returns what to
 * await, then sends the reads and resolves with that result. A failure inside
 * `queue` rejects without leaving the batch's promises unhandled.
 */
export const withReads = async <T>(
  publicClient: SeaportConfig["publicClient"],
  queue: (reads: Reads) => Promise<T>,
): Promise<T> => {
  const reads = new Reads(publicClient)
  const [result] = await Promise.all([queue(reads), reads.flush()])
  return result
}
