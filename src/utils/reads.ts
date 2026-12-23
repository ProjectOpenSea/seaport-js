import type { Address, CallParameters, ContractFunctionParameters } from "viem"
import { readContract as readContractAction } from "viem/actions"
import type { SeaportConfig } from "../types"

/** The reads an operation makes: contract reads and native balances. */
export type Reader = Pick<
  SeaportConfig["publicClient"],
  "readContract" | "getBalance"
> & {
  /** True when reads started together go out as one Multicall3 call. */
  batched?: boolean
}

type Queued = {
  call: ContractFunctionParameters
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
}

/**
 * Returns a reader for one operation. Contract reads started in the same tick
 * go out as one Multicall3 call when the client's chain has a Multicall3
 * address, and each read resolves or rejects as its own `readContract` would.
 * Without one, it is the public client itself, so the reads go out in parallel.
 * A native balance is read once per address and operation.
 */
export const batchReads = (
  publicClient: SeaportConfig["publicClient"],
): Reader => {
  const balances = new Map<string, Promise<bigint>>()
  const getBalance: Reader["getBalance"] = ({ address }) => {
    const key = address.toLowerCase()
    let balance = balances.get(key)
    if (!balance) {
      balance = publicClient.getBalance({ address })
      balances.set(key, balance)
    }
    return balance
  }

  const multicallAddress: Address | undefined =
    publicClient.chain?.contracts?.multicall3?.address
  if (!multicallAddress) {
    return {
      readContract: publicClient.readContract.bind(publicClient),
      getBalance,
      batched: false,
    }
  }

  // A client with viem's own multicall batching enabled would otherwise
  // batch the individual reads again, including retries after a failed
  // Multicall3 call. Keep viem's ABI encoding and error handling, but
  // disable automatic batching on the underlying call for these reads.
  const directClient = publicClient.batch?.multicall
    ? {
        ...publicClient,
        call: (params: CallParameters) =>
          publicClient.call({ ...params, batch: false }),
      }
    : undefined
  const readDirectly = (call: Queued["call"]) =>
    directClient
      ? readContractAction(directClient, call)
      : publicClient.readContract(call)

  let queue: Queued[] = []
  const flush = async () => {
    const batch = queue
    queue = []
    if (batch.length === 1) {
      const [{ call, resolve, reject }] = batch
      readDirectly(call).then(resolve, reject)
      return
    }
    try {
      const results = await publicClient.multicall({
        contracts: batch.map(({ call }) => call),
        allowFailure: true,
        multicallAddress,
        // One request however many reads; viem otherwise splits the calldata
        // into 1 KB chunks sent as separate calls.
        batchSize: 0,
      })
      // Every read failing usually means the aggregate call itself failed: no
      // Multicall3 at the chain's configured address (a non-forked local
      // node, a fork pinned before the deployment). Read each one directly,
      // so the operation works as it did without batching and each read
      // fails, if it does, with its own error.
      if (results.every(read => read.status === "failure")) {
        for (const { call, resolve, reject } of batch) {
          readDirectly(call).then(resolve, reject)
        }
        return
      }
      results.forEach((read, i) => {
        if (read.status === "success") batch[i].resolve(read.result)
        else batch[i].reject(read.error)
      })
    } catch (error) {
      for (const { reject } of batch) reject(error)
    }
  }

  const readContract = (call: Queued["call"]) =>
    new Promise((resolve, reject) => {
      if (queue.push({ call, resolve, reject }) === 1) {
        queueMicrotask(flush)
      }
    })

  return {
    readContract: readContract as Reader["readContract"],
    getBalance,
    batched: true,
  }
}
