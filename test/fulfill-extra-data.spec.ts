import { expect } from "chai"
import {
  type Address,
  type GetContractReturnType,
  getContract,
  parseEther,
} from "viem"
import { ItemType } from "../src/constants"
import { TestExtraDataZone } from "./utils/artifacts"
import { describeWithFixture, type Fixture } from "./utils/setup"

describeWithFixture(
  "As a user I want the extraData I pass to fulfillOrder to reach the zone",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let zone: GetContractReturnType<
      typeof TestExtraDataZone.abi,
      { public: Fixture["publicClient"] }
    >
    const extraData = "0x1234abcd"

    beforeEach(async () => {
      const { accounts, deploy, publicClient } = fixture
      ;[offerer, , fulfiller] = accounts

      const zoneAddress = await deploy(TestExtraDataZone)
      zone = getContract({
        address: zoneAddress,
        abi: TestExtraDataZone.abi,
        client: { public: publicClient },
      })
    })

    it("restricted ERC721 <=> ETH listing that would otherwise take the basic route", async () => {
      const { seaport, publicClient, testErc721 } = fixture
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      const { executeAllActions } = await seaport.createOrder({
        startTime: 0n,
        zone: zone.address,
        restrictedByZone: true,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId,
          },
        ],
        consideration: [
          {
            amount: parseEther("1"),
            recipient: offerer,
          },
        ],
      })
      const order = await executeAllActions()

      const { executeAllActions: fulfill } = await seaport.fulfillOrder({
        order,
        extraData,
        account: fulfiller,
      })
      await publicClient.waitForTransactionReceipt({ hash: await fulfill() })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
      expect(await zone.read.lastExtraData()).to.eq(extraData)
    })

    it("restricted ERC721 bundle <=> ETH listing that would otherwise take fulfillOrder", async () => {
      const { seaport, publicClient, testErc721 } = fixture
      await testErc721.write.mint([offerer, 1n])
      await testErc721.write.mint([offerer, 2n])

      const { executeAllActions } = await seaport.createOrder({
        startTime: 0n,
        zone: zone.address,
        restrictedByZone: true,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 1n,
          },
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 2n,
          },
        ],
        consideration: [
          {
            amount: parseEther("2"),
            recipient: offerer,
          },
        ],
      })
      const order = await executeAllActions()

      const { executeAllActions: fulfill } = await seaport.fulfillOrder({
        order,
        extraData,
        account: fulfiller,
      })
      await publicClient.waitForTransactionReceipt({ hash: await fulfill() })

      expect(await testErc721.read.ownerOf([1n])).to.eq(fulfiller)
      expect(await testErc721.read.ownerOf([2n])).to.eq(fulfiller)
      expect(await zone.read.lastExtraData()).to.eq(extraData)
    })
  },
)
