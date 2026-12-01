import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  type Hex,
  hashStruct,
  hexToBytes,
  keccak256,
  toHex,
} from "viem"
import { getBulkOrderHash, getOrderHash } from "../hash"
import { type EIP712TypeDefinitions, getDefaultValue } from "./defaults"
import { chunk, fillArray } from "./utils"

type BulkOrderElements<T> =
  | [T, T]
  | [BulkOrderElements<T>, BulkOrderElements<T>]

/**
 * A bulk order signature as Seaport reads it: the 64 or 65 byte signature, the
 * order's three byte index in the tree, then the proof as a fixed uint256 array.
 */
const encodeProof = (key: number, proof: Hex[], signature: Hex): Hex =>
  concat([
    signature,
    toHex(key, { size: 3 }),
    encodeAbiParameters(
      [{ type: `uint256[${proof.length}]` }],
      [proof.map(node => BigInt(node))],
    ),
  ])

/**
 * The merkle tree of a bulk order: a complete binary tree of `2 ** depth`
 * leaves, each the EIP-712 struct hash of one element, padded with the hash of
 * the empty element. Pairs are hashed in position order (not sorted), which is
 * how Seaport rebuilds the root from a bulk order signature.
 *
 * Every node lives in one flat byte array, level by level from the leaves up,
 * so building the tree is a single pass of in-place hashing and a proof is one
 * sibling read per level.
 */
export class Eip712MerkleTree<BaseType extends Record<string, any> = any> {
  /** All levels, leaves first, 32 bytes per node. */
  private readonly nodes: Uint8Array
  readonly defaultNode: BaseType
  readonly defaultLeaf: Hex

  get completedSize() {
    return 2 ** this.depth
  }

  /** Returns the array of elements in the tree, padded to the complete size with empty items. */
  getCompleteElements() {
    return fillArray([...this.elements], this.completedSize, this.defaultNode)
  }

  /** Returns the array of leaf nodes in the tree, padded to the complete size with default hashes. */
  getCompleteLeaves(): Hex[] {
    return Array.from({ length: this.completedSize }, (_, i) => this.node(i))
  }

  get root(): Hex {
    return this.node(2 * this.completedSize - 2)
  }

  getProof(i: number) {
    const proof: Hex[] = []
    let levelStart = 0
    let index = i
    for (let width = this.completedSize; width > 1; width >>= 1) {
      proof.push(this.node(levelStart + (index ^ 1)))
      levelStart += width
      index >>= 1
    }
    return { leaf: this.node(i), proof, root: this.root }
  }

  getEncodedProofAndSignature(i: number, signature: Hex) {
    const { proof } = this.getProof(i)
    return encodeProof(i, proof, signature)
  }

  getDataToSign(): BulkOrderElements<BaseType> {
    let layer = this.getCompleteElements() as any
    while (layer.length > 2) {
      layer = chunk(layer, 2)
    }
    return layer
  }

  /** The EIP-712 struct hash of the `BulkOrder` this tree signs. */
  getBulkOrderHash(): Hex {
    return getBulkOrderHash(this.depth, this.root)
  }

  private node(index: number): Hex {
    return bytesToHex(this.nodes.subarray(index * 32, index * 32 + 32))
  }

  private hashLeaf(element: BaseType): Hex {
    return this.leafType === "OrderComponents"
      ? getOrderHash(element as any)
      : hashStruct({
          data: element,
          primaryType: this.leafType,
          types: this.types as any,
        })
  }

  constructor(
    public readonly types: EIP712TypeDefinitions,
    public readonly rootType: string,
    public readonly leafType: string,
    public readonly elements: BaseType[],
    public readonly depth: number,
  ) {
    const size = 2 ** depth
    const nodes = new Uint8Array((2 * size - 1) * 32)
    for (let i = 0; i < elements.length; i++) {
      nodes.set(hexToBytes(this.hashLeaf(elements[i])), i * 32)
    }
    // Every padding leaf is the same hash, so it is computed once and copied.
    this.defaultNode = getDefaultValue(types, leafType)
    this.defaultLeaf = this.hashLeaf(this.defaultNode)
    const defaultLeaf = hexToBytes(this.defaultLeaf)
    for (let i = elements.length; i < size; i++) {
      nodes.set(defaultLeaf, i * 32)
    }

    let levelStart = 0
    for (let width = size; width > 1; width >>= 1) {
      const next = levelStart + width
      for (let i = 0; i < width; i += 2) {
        const left = (levelStart + i) * 32
        nodes.set(
          keccak256(nodes.subarray(left, left + 64), "bytes"),
          (next + (i >> 1)) * 32,
        )
      }
      levelStart = next
    }
    this.nodes = nodes
  }
}
