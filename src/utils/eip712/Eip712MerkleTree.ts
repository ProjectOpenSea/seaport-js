import {
  concat,
  encodeAbiParameters,
  type Hex,
  hashStruct,
  keccak256,
  toHex,
} from "viem"
import { type EIP712TypeDefinitions, getDefaultValue } from "./defaults"
import { chunk, fillArray } from "./utils"

type BulkOrderElements<T> =
  | [T, T]
  | [BulkOrderElements<T>, BulkOrderElements<T>]

/**
 * A bulk order signature as Seaport reads it: the 64 or 65 byte signature, the
 * order's three byte index in the tree, then the proof as a fixed uint256 array.
 */
const encodeProof = (
  key: number,
  proof: Hex[],
  signature: Hex = `0x${"ff".repeat(64)}`,
): Hex =>
  concat([
    signature,
    toHex(key, { size: 3 }),
    encodeAbiParameters(
      [{ type: `uint256[${proof.length}]` }],
      [proof.map(node => BigInt(node))],
    ),
  ])

/**
 * The layers of a complete binary tree over `leaves`, bottom up. Bulk order
 * leaves are padded to a power of two before this runs, and pairs are hashed in
 * position order (not sorted), which is how Seaport rebuilds the root from a
 * bulk order signature.
 */
const buildLayers = (leaves: Hex[]): Hex[][] => {
  const layers = [leaves]
  while (layers[layers.length - 1].length > 1) {
    layers.push(
      chunk(layers[layers.length - 1], 2).map(([left, right]) =>
        keccak256(concat([left, right])),
      ),
    )
  }
  return layers
}

export class Eip712MerkleTree<BaseType extends Record<string, any> = any> {
  private readonly layers: Hex[][]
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
  getCompleteLeaves() {
    const leaves = this.elements.map(element => this.hashLeaf(element))
    return fillArray(leaves, this.completedSize, this.defaultLeaf)
  }

  get root(): Hex {
    return this.layers[this.layers.length - 1][0]
  }

  getProof(i: number) {
    const leaf = this.layers[0][i]
    const proof: Hex[] = []
    let index = i
    for (const layer of this.layers.slice(0, -1)) {
      proof.push(layer[index ^ 1])
      index >>= 1
    }
    return { leaf, proof, root: this.root }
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

  private hashLeaf(element: BaseType): Hex {
    return hashStruct({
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
    this.defaultNode = getDefaultValue(types, leafType)
    this.defaultLeaf = this.hashLeaf(this.defaultNode)
    this.layers = buildLayers(this.getCompleteLeaves())
  }
}
