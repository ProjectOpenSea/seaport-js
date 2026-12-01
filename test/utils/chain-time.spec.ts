import { expect } from "chai"
import { type ChainTimeClients, syncChainTimeToWallClock } from "./setup"

// Guards the fixture's clock sync. The bug it prevents is not visible in a fast
// run: the simulated chain advances one second per mined block, so over a slow
// suite chain time falls behind wall clock, and orders created with the default
// `startTime` (wall clock) land in the chain's future and get skipped as not yet
// active. Asserting on the drift directly keeps that logic honest without
// needing a slow suite to expose it.
describe("syncChainTimeToWallClock", () => {
  const stubClients = (blockTimestamp: number | null) => {
    const calls: { method: string; params: unknown }[] = []

    const clients: ChainTimeClients = {
      publicClient: {
        getBlock: async () =>
          blockTimestamp === null
            ? null
            : { timestamp: BigInt(blockTimestamp) },
      },
      testClient: {
        setNextBlockTimestamp: async params => {
          calls.push({ method: "setNextBlockTimestamp", params })
        },
        mine: async params => {
          calls.push({ method: "mine", params })
        },
      },
    }

    return { clients, calls }
  }

  it("jumps the chain forward when it has drifted behind wall clock", async () => {
    const { clients, calls } = stubClients(1_000)

    const advanced = await syncChainTimeToWallClock(clients, 1_060)

    expect(advanced).to.be.true
    expect(calls).to.deep.equal([
      { method: "setNextBlockTimestamp", params: { timestamp: 1_060n } },
      { method: "mine", params: { blocks: 1 } },
    ])
  })

  it("does nothing when the chain is already ahead", async () => {
    // Mining blocks pushes chain time past wall clock, which is the normal case
    // in a fast run. setNextBlockTimestamp would reject a timestamp at or
    // behind the current block, so this has to be a no-op rather than a clamp.
    const { clients, calls } = stubClients(1_100)

    expect(await syncChainTimeToWallClock(clients, 1_060)).to.be.false
    expect(calls).to.be.empty
  })

  it("does nothing when the chain is exactly at wall clock", async () => {
    const { clients, calls } = stubClients(1_060)

    expect(await syncChainTimeToWallClock(clients, 1_060)).to.be.false
    expect(calls).to.be.empty
  })

  it("does nothing when there is no block to read", async () => {
    const { clients, calls } = stubClients(null)

    expect(await syncChainTimeToWallClock(clients, 1_060)).to.be.false
    expect(calls).to.be.empty
  })
})
