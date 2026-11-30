import { expect } from "chai"
import {
  type Address,
  concat,
  createWalletClient,
  custom,
  encodeAbiParameters,
  getContract,
  type Hex,
  keccak256,
  parseAbiParameters,
  parseEther,
  size,
  zeroAddress,
  zeroHash,
} from "viem"
import {
  generatePrivateKey,
  privateKeyToAccount,
  privateKeyToAddress,
  sign,
} from "viem/accounts"
import { ItemType, MAX_INT, NO_CONDUIT, OrderType } from "../src/constants"
import { Seaport } from "../src/seaport"
import type {
  ConsiderationItem,
  CreateOrderInput,
  OfferItem,
  OrderComponents,
} from "../src/types"
import { generateRandomSalt } from "../src/utils/order"
import { TestERC1271TwoOwnerWallet } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"
import { wrappedDigestAccount } from "./utils/wrapped-digest-signer"

describeWithFixture("As a user I want to sign an order", fixture => {
  it("should be a valid order", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture
    const [offerer, zone, randomSigner] = accounts

    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()
    const nftId = 0n

    const offer: OfferItem[] = [
      {
        itemType: ItemType.ERC721,
        token: testErc721.address,
        identifierOrCriteria: nftId,
        startAmount: 1n,
        endAmount: 1n,
      },
    ]

    const considerationData: ConsiderationItem[] = [
      {
        itemType: ItemType.NATIVE,
        token: zeroAddress,
        startAmount: parseEther("10"),
        endAmount: parseEther("10"),
        recipient: offerer,
        identifierOrCriteria: 0n,
      },
      {
        itemType: ItemType.NATIVE,
        token: zeroAddress,
        startAmount: parseEther("1"),
        endAmount: parseEther("1"),
        recipient: zone,
        identifierOrCriteria: 0n,
      },
    ]

    const counter = await seaportContract.read.getCounter([offerer])

    const orderComponents: OrderComponents = {
      offerer,
      zone: zeroAddress,
      offer,
      consideration: considerationData,
      orderType: OrderType.FULL_OPEN,
      totalOriginalConsiderationItems: BigInt(considerationData.length),
      salt,
      startTime,
      endTime,
      zoneHash: zeroHash,
      conduitKey: NO_CONDUIT,
      counter,
    }

    const signature = await seaport.signOrder(orderComponents)

    const order = {
      parameters: {
        ...orderComponents,
        totalOriginalConsiderationItems: BigInt(
          orderComponents.consideration.length,
        ),
      },
      signature,
    }

    // Use a random address to verify that the signature is valid
    const { result: isValid } = await seaportContract.simulate.validate(
      [[order]],
      { account: randomSigner },
    )

    expect(isValid).to.be.true
  })
})

describeWithFixture(
  "As a contract wallet I want my signature kept as my wallet produced it",
  fixture => {
    const orderComponentsFor = async (
      offerer: Address,
    ): Promise<OrderComponents> => {
      const { seaportContract, testErc721 } = fixture

      return {
        offerer,
        zone: zeroAddress,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifierOrCriteria: 0n,
            startAmount: 1n,
            endAmount: 1n,
          },
        ],
        consideration: [
          {
            itemType: ItemType.NATIVE,
            token: zeroAddress,
            identifierOrCriteria: 0n,
            startAmount: parseEther("10"),
            endAmount: parseEther("10"),
            recipient: offerer,
          },
        ],
        orderType: OrderType.FULL_OPEN,
        totalOriginalConsiderationItems: 1n,
        salt: generateRandomSalt(),
        startTime: 0n,
        endTime: MAX_INT,
        zoneHash: zeroHash,
        conduitKey: NO_CONDUIT,
        counter: await seaportContract.read.getCounter([offerer]),
      }
    }

    // The wrapped digest account is passed as each call's `account`, so the
    // instance itself only needs to point at the test Seaport.
    const seaportForSigning = () =>
      new Seaport({
        publicClient: fixture.publicClient,
        walletClient: fixture.walletClient,
        seaportAddress: fixture.seaportContract.address,
      })

    // Any wallet-specific hash will do: what matters is that the owner did not
    // sign the order digest itself, so the signature does not recover to the
    // offerer.
    const wrapDigest = (digest: Hex) => keccak256(digest)

    it("leaves a 65 byte signature that is not the offerer's ECDSA signature untouched", async () => {
      const offerer = privateKeyToAddress(generatePrivateKey())
      const signer = wrappedDigestAccount(generatePrivateKey(), wrapDigest)

      const signature = await seaportForSigning().signOrder(
        await orderComponentsFor(offerer),
        { account: signer },
      )

      expect(size(signature)).to.eq(65)
      expect(signature).to.eq(signer.lastSignature)
    })

    it("returns a signature whose v the ECDSA path does not use instead of throwing", async () => {
      const offerer = privateKeyToAddress(generatePrivateKey())
      // A Safe eth_sign owner signature carries v + 4, so 31 or 32.
      const signer = wrappedDigestAccount(
        generatePrivateKey(),
        wrapDigest,
        signature => `${signature.slice(0, -2)}1f` as Hex,
      )

      const signature = await seaportForSigning().signOrder(
        await orderComponentsFor(offerer),
        { account: signer },
      )

      expect(signature).to.eq(signer.lastSignature)
      expect(signature.slice(-2)).to.eq("1f")
    })

    it("leaves a signature longer than 65 bytes untouched, as before", async () => {
      const offerer = privateKeyToAddress(generatePrivateKey())
      // A multi-owner Safe concatenates one 65 byte signature per owner (#323).
      const signer = wrappedDigestAccount(
        generatePrivateKey(),
        wrapDigest,
        signature => concat([signature, signature]),
      )

      const signature = await seaportForSigning().signOrder(
        await orderComponentsFor(offerer),
        { account: signer },
      )

      expect(size(signature)).to.eq(130)
      expect(signature).to.eq(signer.lastSignature)
    })

    it("leaves a contract wallet's bulk signature untouched", async () => {
      const offerer = privateKeyToAddress(generatePrivateKey())
      const signer = wrappedDigestAccount(generatePrivateKey(), wrapDigest)

      const orders = await seaportForSigning().signBulkOrder(
        [await orderComponentsFor(offerer), await orderComponentsFor(offerer)],
        { account: signer },
      )

      // Two orders make a tree of height 1: signature, 3 byte key, one proof
      // element. 65 + 3 + 32 when the signature is kept as produced.
      for (const order of orders) {
        expect(size(order.signature)).to.eq(100)
        expect(order.signature.startsWith(signer.lastSignature ?? "")).to.be
          .true
      }
    })

    it("still compacts the offerer's own ECDSA signature", async () => {
      const ownerKey = generatePrivateKey()
      const owner = privateKeyToAddress(ownerKey)
      // Signs the order digest directly, as an EOA does.
      const signer = wrappedDigestAccount(ownerKey, digest => digest)

      const seaport = seaportForSigning()
      const signature = await seaport.signOrder(
        await orderComponentsFor(owner),
        { account: signer },
      )
      const [bulkOrder] = await seaport.signBulkOrder(
        [await orderComponentsFor(owner), await orderComponentsFor(owner)],
        { account: signer },
      )

      expect(size(signature)).to.eq(64)
      // 64 + 3 + 32: the compact signature, the key, one proof element.
      expect(size(bulkOrder.signature)).to.eq(99)
    })

    it("rejects a bulk signature longer than 65 bytes instead of returning orders Seaport cannot verify", async () => {
      const offerer = privateKeyToAddress(generatePrivateKey())
      // A multi-owner Safe concatenates one 65 byte signature per owner (#323).
      const signer = wrappedDigestAccount(
        generatePrivateKey(),
        wrapDigest,
        signature => concat([signature, signature]),
      )

      await expect(
        seaportForSigning().signBulkOrder(
          [
            await orderComponentsFor(offerer),
            await orderComponentsFor(offerer),
          ],
          { account: signer },
        ),
      ).to.be.rejectedWith(
        "Seaport only reads a 64 or 65 byte signature as a bulk order signature, but the signer returned 130 bytes",
      )
    })

    it("rejects the same signature when the bulk orders come from createBulkOrders", async () => {
      const { publicClient, walletClient, seaportContract, testErc721 } =
        fixture
      const signer = wrappedDigestAccount(
        generatePrivateKey(),
        wrapDigest,
        signature => concat([signature, signature]),
      )
      const seaport = new Seaport({
        publicClient,
        walletClient,
        seaportAddress: seaportContract.address,
        balanceAndApprovalChecksOnOrderCreation: false,
      })
      const input: CreateOrderInput = {
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: parseEther("1"), recipient: signer.address }],
      }

      const { executeAllActions } = await seaport.createBulkOrders(
        [input, input],
        { account: signer },
      )

      await expect(executeAllActions()).to.be.rejectedWith(
        "Seaport only reads a 64 or 65 byte signature as a bulk order signature, but the signer returned 130 bytes",
      )
    })

    it("fills a two owner wallet's 130 byte signature as a single order and rejects it as a bulk order", async () => {
      const {
        seaport,
        seaportContract,
        testErc20,
        testErc721,
        accounts,
        deploy,
        publicClient,
        walletClient,
      } = fixture
      const [, , nftOwner] = accounts

      const firstOwnerKey = generatePrivateKey()
      const secondOwnerKey = generatePrivateKey()
      const walletAddress = await deploy(TestERC1271TwoOwnerWallet, [
        privateKeyToAddress(firstOwnerKey),
        privateKeyToAddress(secondOwnerKey),
      ])
      const wallet = getContract({
        address: walletAddress,
        abi: TestERC1271TwoOwnerWallet.abi,
        client: { public: publicClient, wallet: walletClient },
      })

      // Both owners sign the wallet's own hash of the digest, as the owners of
      // a 2-of-2 Safe do, so the wallet's signature is 130 bytes.
      const wrapForWallet = (digest: Hex) =>
        keccak256(
          encodeAbiParameters(parseAbiParameters("address, bytes32"), [
            walletAddress,
            digest,
          ]),
        )

      // An account signs synchronously inside `transform`, but viem's `sign`
      // is async, so the second owner's signature over each wrapped digest is
      // worked out up front and looked up here.
      const secondOwnerSignatures = new Map<Hex, Hex>()
      const [, domainSeparator] = await seaportContract.read.information()
      const addSecondOwnerSignature = async (parameters: OrderComponents) => {
        const digest = keccak256(
          concat(["0x1901", domainSeparator, seaport.getOrderHash(parameters)]),
        )
        const wrappedDigest = wrapForWallet(digest)
        secondOwnerSignatures.set(
          wrappedDigest,
          await sign({
            hash: wrappedDigest,
            privateKey: secondOwnerKey,
            to: "hex",
          }),
        )
      }

      const signer = wrappedDigestAccount(
        firstOwnerKey,
        wrapForWallet,
        (signature, wrappedDigest) =>
          // A bulk order's digest is over the tree, not one order, so it has
          // no precomputed entry. Any second 65 bytes give the wallet the
          // 130 byte signature that the bulk path has to reject.
          concat([
            signature,
            secondOwnerSignatures.get(wrappedDigest) ?? signature,
          ]),
      )
      const walletSeaport = seaportForSigning()

      await testErc20.write.mint([walletAddress, parseEther("10")])
      await wallet.write.approveToken([
        testErc20.address,
        seaportContract.address,
        parseEther("10"),
      ])

      // The wallet bids 10 ERC20 for an NFT.
      const bidFor = async (nftId: bigint): Promise<OrderComponents> => ({
        offerer: walletAddress,
        zone: zeroAddress,
        offer: [
          {
            itemType: ItemType.ERC20,
            token: testErc20.address,
            identifierOrCriteria: 0n,
            startAmount: parseEther("10"),
            endAmount: parseEther("10"),
          },
        ],
        consideration: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifierOrCriteria: nftId,
            startAmount: 1n,
            endAmount: 1n,
            recipient: walletAddress,
          },
        ],
        orderType: OrderType.FULL_OPEN,
        totalOriginalConsiderationItems: 1n,
        salt: generateRandomSalt(),
        startTime: 0n,
        endTime: MAX_INT,
        zoneHash: zeroHash,
        conduitKey: NO_CONDUIT,
        counter: await seaportContract.read.getCounter([walletAddress]),
      })

      const nftId = 1n
      await testErc721.write.mint([nftOwner, nftId])
      const parameters = await bidFor(nftId)
      await addSecondOwnerSignature(parameters)
      const signature = await walletSeaport.signOrder(parameters, {
        account: signer,
      })
      expect(size(signature)).to.eq(130)

      const { executeAllActions } = await seaport.fulfillOrder({
        order: { parameters, signature },
        account: nftOwner,
      })
      await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(await testErc721.read.ownerOf([nftId])).to.equal(walletAddress)

      await expect(
        walletSeaport.signBulkOrder([await bidFor(2n), await bidFor(3n)], {
          account: signer,
        }),
      ).to.be.rejectedWith(
        "Seaport only reads a 64 or 65 byte signature as a bulk order signature, but the signer returned 130 bytes",
      )
    })
    describe("with a private key wallet client", () => {
      const localSeaport = (privateKey: Hex) => {
        const { publicClient, chain, seaportContract, domainRegistry } = fixture
        const account = privateKeyToAccount(privateKey)
        // Refuses node-side signing, as a hosted RPC endpoint does, so a
        // signature can only come from the local key.
        const transport = custom({
          request: ({ method, params }) => {
            if (method.startsWith("eth_sign")) {
              throw new Error(`the node cannot sign (${method})`)
            }
            return publicClient.request({ method, params } as never)
          },
        })
        return new Seaport({
          publicClient,
          walletClient: createWalletClient({ chain, transport, account }),
          seaportAddress: seaportContract.address,
          domainRegistryAddress: domainRegistry.address,
        })
      }

      const listingInput = (): CreateOrderInput => ({
        startTime: 0n,
        offer: [{ amount: parseEther("1") }],
        consideration: [
          {
            itemType: ItemType.ERC721,
            token: fixture.testErc721.address,
            identifier: 1n,
          },
        ],
      })

      it("signs locally when the account is passed as the wallet's own address", async () => {
        const privateKey = generatePrivateKey()
        const address = privateKeyToAddress(privateKey)
        await fixture.testClient.setBalance({
          address,
          value: parseEther("10"),
        })
        const seaport = localSeaport(privateKey)

        const { executeAllActions } = await seaport.createOrder(
          listingInput(),
          {
            account: address,
          },
        )
        const order = await executeAllActions()

        expect(order.parameters.offerer).to.eq(address)
        expect(size(order.signature)).to.eq(64)
        expect(
          await seaport.signOrder(order.parameters, { account: address }),
        ).to.eq(order.signature)
      })

      it("sends the wallet only the fields the EIP-712 type declares", async () => {
        const privateKey = generatePrivateKey()
        const address = privateKeyToAddress(privateKey)
        await fixture.testClient.setBalance({
          address,
          value: parseEther("10"),
        })
        const seaport = localSeaport(privateKey)

        const { actions } = await seaport.createOrder(listingInput())
        const createAction = actions[actions.length - 1]
        if (createAction.type !== "create") throw new Error("no create action")

        const payload = JSON.parse(await createAction.getMessageToSign())
        expect(payload.message).to.not.have.property(
          "totalOriginalConsiderationItems",
        )
        expect(Object.keys(payload.message)).to.have.members(
          payload.types.OrderComponents.map(
            ({ name }: { name: string }) => name,
          ),
        )
        expect(Object.keys(payload.message.offer[0])).to.have.members(
          payload.types.OfferItem.map(({ name }: { name: string }) => name),
        )
        expect(payload.domain.chainId).to.eq(
          await fixture.publicClient.getChainId(),
        )
        // The order itself keeps the field.
        expect(
          createAction.orderComponents.totalOriginalConsiderationItems,
        ).to.eq(1n)
      })
    })
  },
)
