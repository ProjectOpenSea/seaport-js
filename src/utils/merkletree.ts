import { concat, type Hex, keccak256, numberToHex, zeroHash } from "viem"

// Left-pads the identifier to a full 32 byte word before hashing, which is the
// preimage Seaport verifies criteria proofs against.
const hashIdentifier = (identifier: bigint): Hex =>
  keccak256(numberToHex(identifier, { size: 32 }))

// Seaport's criteria proof check hashes each pair in ascending order, so the
// tree does too.
const hashSortedPair = (a: Hex, b: Hex): Hex =>
  keccak256(BigInt(a) <= BigInt(b) ? concat([a, b]) : concat([b, a]))

/**
 * Whether a proof shows that an identifier is part of a non-zero criteria root,
 * checked the way Seaport does.
 */
export const isProofForRoot = (
  identifier: bigint,
  proof: readonly Hex[],
  root: bigint,
): boolean =>
  BigInt(proof.reduce(hashSortedPair, hashIdentifier(identifier))) === root

/**
 * Merkle tree over token identifiers, for criteria-based items.
 *
 * Leaves are `keccak256` of each identifier as a 32 byte word, sorted
 * ascending. Each layer pairs neighbours and hashes them in sorted order; a
 * node left without a neighbour moves up unchanged. These are the rules Seaport
 * verifies against, and the ones the merkletreejs tree that 5.x used followed
 * with `sort: true`, so roots and proofs match it.
 */
export class MerkleTree {
  private readonly layers: Hex[][]

  constructor(identifiers: readonly bigint[]) {
    const leaves = identifiers
      .map(hashIdentifier)
      .sort((a, b) =>
        BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
      )

    this.layers = [leaves]
    while (this.layers[this.layers.length - 1].length > 1) {
      const layer = this.layers[this.layers.length - 1]
      const next: Hex[] = []
      for (let i = 0; i < layer.length; i += 2) {
        next.push(
          i + 1 < layer.length
            ? hashSortedPair(layer[i], layer[i + 1])
            : layer[i],
        )
      }
      this.layers.push(next)
    }
  }

  /**
   * The proof for an identifier. An identifier that is not in the tree also
   * gives an empty array, which is the valid proof for a tree of one.
   */
  getProof(identifier: bigint): Hex[] {
    // With a duplicate identifier, prove the last copy, as merkletreejs did.
    // Any copy verifies onchain, but this keeps proofs byte-identical to 5.x.
    let index = this.layers[0].lastIndexOf(hashIdentifier(identifier))
    if (index === -1) {
      return []
    }

    const proof: Hex[] = []
    for (const layer of this.layers.slice(0, -1)) {
      const sibling = index % 2 === 0 ? index + 1 : index - 1
      if (sibling < layer.length) {
        proof.push(layer[sibling])
      }
      index = Math.floor(index / 2)
    }
    return proof
  }

  /**
   * The root to use as an item's criteria. An empty tree has the zero root,
   * which Seaport reads as "any token in the collection".
   */
  getRoot(): Hex {
    const top = this.layers[this.layers.length - 1]
    return top.length ? top[0] : zeroHash
  }
}
