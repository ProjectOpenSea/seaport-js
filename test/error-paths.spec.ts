import { expect } from "chai"
import { seaportAbi } from "../src/abi"
import { SeaportError } from "../src/errors"
import { batchReads } from "../src/utils/reads"
import { executeApprovals, getTransactionMethods } from "../src/utils/usecase"

const rejectsWithCode = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
    SeaportError,
  )
  expect((error as SeaportError).code).to.eq(code)
}

const ADDRESS = "0x0000000000000000000000000000000000000001" as const
const OPERATOR = "0x0000000000000000000000000000000000000002" as const

describe("Error paths that no other spec reaches", () => {
  const methods = (clients: Record<string, unknown>) =>
    getTransactionMethods({
      clients: clients as any,
      address: ADDRESS,
      abi: seaportAbi,
      functionName: "cancel",
      args: [[]],
    } as any)

  it("refuses to send a transaction without a walletClient", async () => {
    await rejectsWithCode(
      methods({ publicClient: {} }).transact(),
      "MISSING_WALLET_CLIENT",
    )
  })

  it("refuses to send a transaction without an account to send from", async () => {
    await rejectsWithCode(
      methods({ publicClient: {}, walletClient: {} }).transact(),
      "MISSING_ACCOUNT",
    )
  })

  it("stops at an approval that reverted and sends no later approval", async () => {
    const sent: string[] = []
    const approval = (name: string) => ({
      type: "approval",
      token: ADDRESS,
      operator: OPERATOR,
      transactionMethods: {
        transact: async () => {
          sent.push(name)
          return "0x01"
        },
      },
    })
    const actions = [
      approval("first"),
      approval("second"),
      { type: "create", createOrder: async () => undefined },
    ] as any
    const publicClient = {
      waitForTransactionReceipt: async () => ({ status: "reverted" }),
    } as any

    await rejectsWithCode(
      executeApprovals(actions, publicClient),
      "APPROVAL_REVERTED",
    )
    expect(sent).to.deep.eq(["first"])
  })

  it("rejects every read of a batch when the multicall itself throws", async () => {
    const boom = new Error("multicall unavailable")
    const publicClient = {
      chain: {
        contracts: {
          multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
        },
      },
      multicall: async () => {
        throw boom
      },
      readContract: async () => {
        throw new Error("the multicall path must not read directly")
      },
      getBalance: async () => 0n,
    } as any

    const reader = batchReads(publicClient)
    const call = {
      address: ADDRESS,
      abi: [],
      functionName: "balanceOf",
      args: [],
    } as any
    const results = await Promise.allSettled([
      reader.readContract(call),
      reader.readContract(call),
    ])

    expect(results.map(r => r.status)).to.deep.eq(["rejected", "rejected"])
    for (const result of results) {
      expect((result as PromiseRejectedResult).reason).to.eq(boom)
    }
  })
})
