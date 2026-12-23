import { expect } from "chai"
import {
  BaseError,
  ContractFunctionRevertedError,
  concat,
  HttpRequestError,
  numberToHex,
  type PublicClient,
} from "viem"
import { domainRegistryAbi } from "../src/abi"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"

describe("Domain registry error handling", () => {
  const tag = "0xdeadbeef"

  const withFailure = (failure: Error, count = 0n) => {
    const reads: string[] = []
    const publicClient = {
      readContract: async ({ functionName }: { functionName: string }) => {
        reads.push(functionName)
        if (functionName === "getDomain") throw failure
        return count
      },
    } as unknown as PublicClient

    return {
      seaport: new Seaport({ publicClient }),
      reads,
    }
  }

  const panic = (code: bigint) =>
    new ContractFunctionRevertedError({
      abi: domainRegistryAbi,
      data: concat(["0x4e487b71", numberToHex(code, { size: 32 })]),
      functionName: "getDomain",
    })

  it("preserves a transport error without reading the domain count", async () => {
    const failure = new HttpRequestError({
      url: "http://rpc.invalid",
      status: 503,
    })
    const { seaport, reads } = withFailure(failure)

    const received = await seaport.getDomain(tag, 0).catch(error => error)
    expect(received === failure, "the original error is preserved").to.eq(true)
    expect(reads).to.deep.eq(["getDomain"])
  })

  it("preserves a wrapped transport error", async () => {
    const failure = new BaseError("Read failed", {
      cause: new HttpRequestError({
        url: "http://rpc.invalid",
        status: 503,
      }),
    })
    const { seaport, reads } = withFailure(failure)

    const received = await seaport.getDomain(tag, 0).catch(error => error)
    expect(received === failure, "the original error is preserved").to.eq(true)
    expect(reads).to.deep.eq(["getDomain"])
  })

  it("preserves a non-viem client error", async () => {
    const failure = new Error("Read failed")
    const { seaport, reads } = withFailure(failure)

    const received = await seaport.getDomain(tag, 0).catch(error => error)
    expect(received === failure, "the original error is preserved").to.eq(true)
    expect(reads).to.deep.eq(["getDomain"])
  })

  it("explains an empty tag when the node strips the revert data", async () => {
    const { seaport, reads } = withFailure(
      new ContractFunctionRevertedError({
        abi: domainRegistryAbi,
        functionName: "getDomain",
        message: "execution reverted",
      }),
    )

    const error = await seaport.getDomain(tag, 0).catch(error => error)

    expect(error).to.be.instanceOf(SeaportError)
    expect(error.code).to.eq("DOMAIN_INDEX_OUT_OF_RANGE")
    expect(reads).to.deep.eq(["getDomain", "getNumberOfDomains"])
  })

  it("still explains arithmetic underflow for an empty tag", async () => {
    const { seaport, reads } = withFailure(panic(0x11n))

    const error = await seaport.getDomain(tag, 0).catch(error => error)

    expect(error).to.be.instanceOf(SeaportError)
    expect(error.code).to.eq("DOMAIN_INDEX_OUT_OF_RANGE")
    expect(reads).to.deep.eq(["getDomain", "getNumberOfDomains"])
  })

  it("preserves arithmetic underflow when the tag is not empty", async () => {
    const failure = panic(0x11n)
    const { seaport, reads } = withFailure(failure, 1n)

    const received = await seaport.getDomain(tag, 0).catch(error => error)
    expect(received === failure, "the original error is preserved").to.eq(true)
    expect(reads).to.deep.eq(["getDomain", "getNumberOfDomains"])
  })
})
