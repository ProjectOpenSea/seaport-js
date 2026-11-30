import { AbiCoder, TypedDataEncoder } from "ethers"
import { concat, type Hex, keccak256, toHex } from "viem"
import type { EIP712TypeDefinitions } from "./defaults"
import { DefaultGetter } from "./defaults"
import { chunk, fillArray } from "./utils"

type BulkOrderElements<T> =
  | [T, T]
  | [BulkOrderElements<T>, BulkOrderElements<T>]

const encodeProof = (
  key: number,
  proof: Hex[],
  signature: Hex = `0x${"ff".repeat(64)}`,
): Hex =>
  concat([
    signature,
    toHex(key, { size: 3 }),
    AbiCoder.defaultAbiCoder().encode(
      [`uint256[${proof.length}]`],
      [proof],
    ) as Hex,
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
  private leafHasher: (value: any) => Hex
  defaultNode: BaseType
  defaultLeaf: Hex
  encoder: TypedDataEncoder

  get completedSize() {
    return 2 ** this.depth
  }

  /** Returns the array of elements in the tree, padded to the complete size with empty items. */
  getCompleteElements() {
    const elements = this.elements
    return fillArray([...elements], this.completedSize, this.defaultNode)
  }

  /** Returns the array of leaf nodes in the tree, padded to the complete size with default hashes. */
  getCompleteLeaves() {
    const leaves = this.elements.map(this.leafHasher)
    return fillArray([...leaves], this.completedSize, this.defaultLeaf)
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

  getEncodedProofAndSignature(i: number, signature: string) {
    const { proof } = this.getProof(i)
    return encodeProof(i, proof, signature as Hex)
  }

  getDataToSign(): BulkOrderElements<BaseType> {
    let layer = this.getCompleteElements() as any
    while (layer.length > 2) {
      layer = chunk(layer, 2)
    }
    return layer
  }

  constructor(
    public types: EIP712TypeDefinitions,
    public rootType: string,
    public leafType: string,
    public elements: BaseType[],
    public depth: number,
  ) {
    const encoder = TypedDataEncoder.from(types)
    this.encoder = encoder
    this.leafHasher = (leaf: BaseType) =>
      encoder.hashStruct(leafType, leaf) as Hex
    this.defaultNode = DefaultGetter.from(types, leafType)
    this.defaultLeaf = this.leafHasher(this.defaultNode)
    this.layers = buildLayers(this.getCompleteLeaves())
  }
}
