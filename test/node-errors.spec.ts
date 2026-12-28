import { expect } from "chai"
import {
  type Address,
  createPublicClient,
  custom,
  erc721Abi,
  getContractError,
  InternalRpcError,
  toFunctionSelector,
} from "viem"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import { getTagFromDomain } from "../src/utils/usecase"
import { describeWithFixture } from "./utils/setup"

// Older viem versions drop the node's error from the revert they report, which
// leaves nothing to tell the two apart by.
const viemKeepsNodeError =
  getContractError(
    new InternalRpcError(
      Object.assign(new Error("upstream timeout"), {
        code: InternalRpcError.code,
      }),
    ),
    {
      abi: erc721Abi,
      args: [],
      functionName: "ownerOf",
    },
  ).walk(e => e instanceof InternalRpcError) !== null

type NodeError = { code: number; message: string; data?: string }

// viem reports every -32603 as a ContractFunctionRevertedError, so these go
// through a real client and a node that answers one selector with an error.
describeWithFixture("A node error is not read as a revert", fixture => {
  const domain = "opensea.io"
  const tag = getTagFromDomain(domain)
  const emptyTag = "0xdeadbeef"
  let offerer: Address

  beforeEach(async () => {
    const { seaport, publicClient, testErc721, accounts } = fixture
    ;[offerer] = accounts
    await testErc721.write.mint([offerer, 1n])
    await publicClient.waitForTransactionReceipt({
      hash: await seaport.setDomain(domain).transact(),
    })
  })

  const withNodeError = (signature: string, error: NodeError) => {
    const selector = toFunctionSelector(signature)
    const calls: string[] = []
    const publicClient = createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            if (method === "eth_call") {
              const { data } = params[0]
              calls.push(data)
              if (data.startsWith(selector)) throw error
            }
            return fixture.publicClient.request({ method, params })
          },
        },
        { retryCount: 0 },
      ),
    })
    return {
      calls,
      seaport: new Seaport({
        publicClient,
        seaportAddress: fixture.seaport.seaportAddress,
        domainRegistryAddress: fixture.seaport.domainRegistryAddress,
      }),
    }
  }

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (e: unknown) => e,
    )

  const internal = { code: -32603, message: "upstream timeout" }
  const reverts: [string, NodeError][] = [
    ["code 3 with no data", { code: 3, message: "execution reverted" }],
    [
      "-32603 with a revert message",
      { code: -32603, message: "VM Exception: reverted without a reason" },
    ],
    [
      "-32603 with revert data",
      {
        code: -32603,
        message: "call failed",
        data: `0x4e487b71${"11".padStart(64, "0")}`,
      },
    ],
  ]

  const listing = (seaport: Seaport) =>
    seaport.createOrder(
      {
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: fixture.testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: 1n }],
      },
      { account: offerer },
    )

  it("does not report a missing balance when ownerOf fails in the node", async function () {
    if (!viemKeepsNodeError) this.skip()
    const { seaport } = withNodeError("ownerOf(uint256)", internal)
    const error = await failure(listing(seaport))
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(SeaportError)
    expect((error as Error).message).to.contain("upstream timeout")
  })

  it("does not report an empty tag when getDomain fails in the node", async function () {
    if (!viemKeepsNodeError) this.skip()
    const { seaport, calls } = withNodeError(
      "getDomain(bytes4,uint256)",
      internal,
    )
    const error = await failure(seaport.getDomain(emptyTag, 0))
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(SeaportError)
    expect(calls).to.have.length(1)
  })

  for (const [name, revert] of reverts) {
    it(`still reads a revert sent as ${name}`, async () => {
      const balance = withNodeError("ownerOf(uint256)", revert)
      const balanceError = await failure(listing(balance.seaport))
      expect(balanceError).to.be.instanceOf(SeaportError)
      expect((balanceError as SeaportError).code).to.eq(
        "OFFERER_INSUFFICIENT_BALANCE",
      )

      const registry = withNodeError("getDomain(bytes4,uint256)", revert)
      const domainError = await failure(registry.seaport.getDomain(emptyTag, 0))
      expect(domainError).to.be.instanceOf(SeaportError)
      expect((domainError as SeaportError).code).to.eq(
        "DOMAIN_INDEX_OUT_OF_RANGE",
      )
    })
  }

  for (const code of [429, -32002, -32005]) {
    it(`does not answer a ${code} from getDomains with more calls`, async () => {
      const { seaport, calls } = withNodeError("getDomains(bytes4)", {
        code,
        message: "too many requests",
      })
      expect(await failure(seaport.getDomains(tag))).to.be.instanceOf(Error)
      expect(calls).to.have.length(1)
    })
  }

  it("still reads domains one at a time when getDomains fails in execution", async () => {
    const { seaport } = withNodeError("getDomains(bytes4)", {
      code: -32603,
      message: "out of gas",
    })
    expect(await seaport.getDomains(tag)).to.deep.eq([domain])
  })
})
