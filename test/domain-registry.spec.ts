import { expect } from "chai"
import {
  type Address,
  HttpRequestError,
  keccak256,
  type PublicClient,
  slice,
  stringToHex,
} from "viem"
import { Seaport } from "../src/seaport"
import {
  OPENSEA_DOMAIN,
  OPENSEA_DOMAIN_TAG,
  OVERRIDE_GAS_LIMIT,
} from "./utils/constants"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to register or look up a domain",
  fixture => {
    let user: Address

    const expectedExampleDomainArray = [
      "join_tg_invmru_haha_fd06787(address,bool)",
      "func_2093253501(bytes)",
      "transfer(bytes4[9],bytes5[6],int48[11])",
      "many_msg_babbage(bytes1)",
    ]
    const exampleTag = slice(
      keccak256(stringToHex(expectedExampleDomainArray[0])),
      0,
      4,
    )

    beforeEach(async () => {
      const { seaport, publicClient, accounts } = fixture

      ;[user] = accounts

      const overrides = { gas: BigInt(OVERRIDE_GAS_LIMIT) }
      const setDomainTxWithOverrides = await seaport
        .setDomain(expectedExampleDomainArray[0], { account: user, overrides })
        .transact()
      const tx = await publicClient.getTransaction({
        hash: setDomainTxWithOverrides,
      })
      expect(tx.gas).to.eq(BigInt(OVERRIDE_GAS_LIMIT))

      await seaport
        .setDomain(expectedExampleDomainArray[1], { account: user })
        .transact()

      await seaport
        .setDomain(expectedExampleDomainArray[2], { account: user })
        .transact()

      await seaport
        .setDomain(expectedExampleDomainArray[3], { account: user })
        .transact()
    })

    it("Should return the proper domain for a given tag", async () => {
      const { seaport } = fixture

      await seaport.setDomain(OPENSEA_DOMAIN, { account: user }).transact()

      expect(await seaport.getDomain(`0x${OPENSEA_DOMAIN_TAG}`, 0)).to.eq(
        OPENSEA_DOMAIN,
      )

      expect(await seaport.getDomain(exampleTag, 0)).to.eq(
        expectedExampleDomainArray[0],
      )

      expect(await seaport.getDomain(exampleTag, 1)).to.eq(
        expectedExampleDomainArray[1],
      )

      expect(await seaport.getDomain(exampleTag, 2)).to.eq(
        expectedExampleDomainArray[2],
      )

      expect(await seaport.getDomain(exampleTag, 3)).to.eq(
        expectedExampleDomainArray[3],
      )
    })

    it("Should return the array of registered domains for a given tag", async () => {
      const { seaport } = fixture

      expect(await seaport.getDomains(exampleTag)).to.deep.eq(
        expectedExampleDomainArray,
      )
    })

    it("Should return the number of registered domains for a given tag", async () => {
      const { seaport } = fixture

      expect(await seaport.getNumberOfDomains(exampleTag)).to.eq(4n)
    })

    it("Should return an array of domains even if getDomains throws", async () => {
      const { publicClient, walletClient, seaportContract, domainRegistry } =
        fixture

      // The registry is read through the public client, so make its
      // getDomains read throw and leave every other read untouched.
      const failingGetDomainsClient = {
        ...publicClient,
        readContract: (args: { functionName: string }) => {
          if (args.functionName === "getDomains") {
            throw new Error("intentional error")
          }
          return publicClient.readContract(
            args as Parameters<typeof publicClient.readContract>[0],
          )
        },
      } as PublicClient

      const seaport = new Seaport({
        publicClient: failingGetDomainsClient,
        walletClient,
        seaportAddress: seaportContract.address,
        domainRegistryAddress: domainRegistry.address,
      })

      expect(await seaport.getDomains(exampleTag)).to.deep.eq(
        expectedExampleDomainArray,
      )
    })

    it("Should rethrow a network failure from getDomains instead of reading each index", async () => {
      const { publicClient, walletClient, seaportContract, domainRegistry } =
        fixture

      const reads: string[] = []
      const offlineClient = {
        ...publicClient,
        readContract: (args: { functionName: string }) => {
          reads.push(args.functionName)
          throw new HttpRequestError({
            url: "http://rpc.invalid",
            status: 503,
          })
        },
      } as PublicClient

      const seaport = new Seaport({
        publicClient: offlineClient,
        walletClient,
        seaportAddress: seaportContract.address,
        domainRegistryAddress: domainRegistry.address,
      })

      await expect(seaport.getDomains(exampleTag)).to.be.rejectedWith(
        HttpRequestError,
      )
      expect(reads).to.deep.eq(["getDomains"])
    })

    it("Should explain the out-of-range index when the tag has no domains", async () => {
      const { seaport } = fixture

      const unregisteredTag = "0xdeadbeef"

      expect(await seaport.getNumberOfDomains(unregisteredTag)).to.eq(0n)

      // The registry underflows on `length - 1` before it bounds-checks, so
      // without translation this surfaces as Panic(0x11).
      await expect(seaport.getDomain(unregisteredTag, 0)).to.be.rejectedWith(
        `No domains are registered under tag ${unregisteredTag}, so index 0 is out of range.`,
      )
    })

    it("Should leave DomainIndexOutOfRange intact when the tag has domains", async () => {
      const { seaport } = fixture

      await expect(
        seaport.getDomain(exampleTag, 4),
      ).to.be.revertedWithCustomError("DomainIndexOutOfRange")
    })

    it("Should still return an empty array of domains for an unregistered tag", async () => {
      const { seaport } = fixture

      expect(await seaport.getDomains("0xdeadbeef")).to.deep.eq([])
    })
  },
)
