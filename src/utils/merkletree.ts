import { bytesToHex, type Hex, keccak256, numberToBytes, zeroHash } from "viem"

/**
 * Merkle tree over token identifiers, for criteria-based items.
 *
 * Leaves are `keccak256` of each identifier as a 32 byte word, sorted
 * ascending. Each layer pairs neighbours and hashes them in sorted order; a
 * node left without a neighbour moves up unchanged. These are the rules Seaport
 * verifies against, and the ones the merkletreejs tree that 5.x used followed
 * with `sort: true`, so roots and proofs match it.
 *
 * Every layer lives in one flat byte array (leaves first, root last), hashed
 * with viem's `keccak256` on subarrays, and leaves are sorted by their first
 * 32-bit word with a native typed array sort. A proof finds its leaf through a
 * map from identifier to leaf position, so it hashes nothing, and each node's
 * hex string is made on first use.
 */
export class MerkleTree {
  // Every layer, 32 bytes per node: sorted leaves first, root last.
  private readonly nodes: Uint8Array
  // Node index at which each layer starts, and its node count.
  private readonly starts: number[] = []
  private readonly counts: number[] = []
  // Identifier -> position of its (last) leaf in sorted order.
  private readonly positions = new Map<bigint, number>()
  // Hex string per node, filled in on first use.
  private hex: (Hex | undefined)[] | undefined

  constructor(identifiers: readonly bigint[]) {
    const n = identifiers.length
    let total = 0
    for (let c = n; c > 0; c = c === 1 ? 0 : (c + 1) >>> 1) {
      this.starts.push(total)
      this.counts.push(c)
      total += c
    }
    const nodes = new Uint8Array(total * 32)
    this.nodes = nodes
    if (n === 0) return

    const leaves = new Uint8Array(n * 32)
    for (let i = 0; i < n; i++) {
      leaves.set(
        keccak256(numberToBytes(identifiers[i], { size: 32 }), "bytes"),
        i * 32,
      )
    }
    const order = sortedOrder(leaves, n)
    gather(leaves, order, nodes)
    // Equal identifiers have equal leaves, so the last write is the last copy,
    // the one merkletreejs proved.
    for (let k = 0; k < n; k++) this.positions.set(identifiers[order[k]], k)

    const pair = new Uint8Array(64)
    for (let l = 0; l + 1 < this.counts.length; l++) {
      const count = this.counts[l]
      const from = this.starts[l] * 32
      let to = this.starts[l + 1] * 32
      for (let a = from; a + 32 < from + count * 32; a += 64, to += 32) {
        const b = a + 32
        let input: Uint8Array
        // Seaport's criteria proof check hashes each pair in ascending order.
        if (compare32(nodes, a, nodes, b) <= 0) {
          input = nodes.subarray(a, a + 64)
        } else {
          pair.set(nodes.subarray(b, b + 32), 0)
          pair.set(nodes.subarray(a, a + 32), 32)
          input = pair
        }
        nodes.set(keccak256(input, "bytes"), to)
      }
      if (count & 1) {
        const last = from + (count - 1) * 32
        nodes.copyWithin(to, last, last + 32)
      }
    }
  }

  private node(index: number): Hex {
    this.hex ??= new Array(this.nodes.length >>> 5)
    this.hex[index] ??= bytesToHex(
      this.nodes.subarray(index * 32, index * 32 + 32),
    )
    return this.hex[index]
  }

  getProof(identifier: bigint): Hex[] {
    let index = this.positions.get(identifier)
    if (index === undefined) {
      // Throws, as hashing it would, on an identifier that is not a uint256.
      numberToBytes(identifier, { size: 32 })
      return []
    }

    const proof: Hex[] = []
    for (let l = 0; l + 1 < this.counts.length; l++) {
      const sibling = index ^ 1
      if (sibling < this.counts[l]) {
        proof.push(this.node(this.starts[l] + sibling))
      }
      index >>>= 1
    }
    return proof
  }

  /**
   * The root to use as an item's criteria. An empty tree has the zero root,
   * which Seaport reads as "any token in the collection".
   */
  getRoot(): Hex {
    const top = this.counts.length - 1
    return top < 0 ? zeroHash : this.node(this.starts[top])
  }
}

/** Lexicographic comparison of the 32-byte values at a[ao..] and b[bo..]. */
const compare32 = (a: Uint8Array, ao: number, b: Uint8Array, bo: number) => {
  for (let i = 0; i < 32; i++) {
    const d = a[ao + i] - b[bo + i]
    if (d !== 0) return d
  }
  return 0
}

const INDEX_RANGE = 2 ** 21

/**
 * Returns the indices of the n 32-byte values in `values`, in ascending order.
 * Up to 2**21 values, sorts the doubles `firstWord * 2**21 + index` (exact
 * below 2**53) with the native typed array sort, then orders runs sharing a
 * first word (duplicates, rare collisions) by full value.
 */
const sortedOrder = (values: Uint8Array, n: number): Uint32Array => {
  const order = new Uint32Array(n)
  const byValue = (x: number, y: number) =>
    compare32(values, x * 32, values, y * 32)
  if (n > INDEX_RANGE) {
    for (let i = 0; i < n; i++) order[i] = i
    return order.sort(byValue)
  }
  const keys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const o = i * 32
    const word =
      ((values[o] << 24) |
        (values[o + 1] << 16) |
        (values[o + 2] << 8) |
        values[o + 3]) >>>
      0
    keys[i] = word * INDEX_RANGE + i
  }
  keys.sort()
  let runStart = 0
  let runWord = -1
  for (let k = 0; k <= n; k++) {
    const word = k < n ? Math.floor(keys[k] / INDEX_RANGE) : -2
    if (k < n) order[k] = keys[k] - word * INDEX_RANGE
    if (word !== runWord) {
      if (k - runStart > 1) order.subarray(runStart, k).sort(byValue)
      runStart = k
      runWord = word
    }
  }
  return order
}

/** Copies 32-byte value `order[k]` of `src` to slot k of `dst`. */
const gather = (src: Uint8Array, order: Uint32Array, dst: Uint8Array) => {
  // Both arrays are freshly allocated, so their offsets are 4-byte aligned.
  const s = new Int32Array(src.buffer, src.byteOffset, src.length >>> 2)
  const d = new Int32Array(dst.buffer, dst.byteOffset, dst.length >>> 2)
  for (let k = 0; k < order.length; k++) {
    const from = order[k] * 8
    const to = k * 8
    for (let w = 0; w < 8; w++) d[to + w] = s[from + w]
  }
}
