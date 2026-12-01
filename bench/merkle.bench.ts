/**
 * Criteria merkle tree: 5.0.0 (merkletreejs on ethers), 6.0.1 and this
 * branch, each with its own published tree.
 *
 *   cd bench && npm run bench:merkle
 */

import { MerkleTree as MerkleTree501 } from "seaport-js-5.0.0/lib/utils/merkletree.js"
import { MerkleTree as MerkleTree601 } from "seaport-js-6.0.1"
import { keccak256 } from "viem"
import { MerkleTree } from "../src/utils/merkletree"

type Tree = { getRoot(): string; getProof(id: any): string[] }
type Impl = { name: string; make: (ids: any[]) => Tree; id: (n: number) => any }

const impls: Impl[] = [
  { name: "5.0.0", make: ids => new MerkleTree501(ids), id: String },
  { name: "6.0.1", make: ids => new MerkleTree601(ids), id: BigInt },
  { name: "this branch", make: ids => new MerkleTree(ids), id: BigInt },
]

const gc = (globalThis as { gc?: () => void }).gc
const heap = () => {
  gc?.()
  const m = process.memoryUsage()
  return m.heapUsed + m.arrayBuffers
}
const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1]

const measure = ({ make, id }: Impl, n: number) => {
  const ids = Array.from({ length: n }, (_, i) => id(i * 7 + 1))
  // Warm up the JIT on a small tree first.
  make(ids.slice(0, 1000)).getProof(ids[0])
  const builds: number[] = []
  let tree: Tree | undefined
  let bytes = 0
  for (let r = 0; r < (n >= 100_000 ? 3 : 7); r++) {
    tree = undefined
    const before = heap()
    const start = performance.now()
    tree = make(ids)
    tree.getRoot()
    builds.push(performance.now() - start)
    bytes = heap() - before
  }
  const built = tree as Tree
  // Proofs for a strided sample of up to 1,000 identifiers.
  const k = Math.min(n, 1000)
  const start = performance.now()
  for (let i = 0; i < k; i++) built.getProof(ids[Math.floor((i * n) / k)])
  const proof = (performance.now() - start) / k
  return { build: median(builds), proof, bytes, root: built.getRoot() }
}

const ms = (x: number) =>
  x >= 100 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(4)
const vs = (base: number, x: number) =>
  `${ms(x)} (**${(base / x).toFixed(base / x < 10 ? 1 : 0)}x**)`

const header = `| ids | ${impls.map(i => i.name).join(" | ")} |\n|---|${impls.map(() => "---").join("|")}|`
const tables = { build: [header], proof: [header], heap: [header] }
for (const n of [100, 1000, 10_000, 100_000]) {
  const results = impls.map(impl => measure(impl, n))
  if (new Set(results.map(r => r.root)).size !== 1) {
    throw new Error(`the roots differ for ${n} ids`)
  }
  const [base] = results
  const row = (pick: (r: (typeof results)[number]) => number, show = ms) =>
    `| ${n.toLocaleString("en")} | ${results.map((r, i) => (i ? vs(pick(base), pick(r)) : show(pick(r)))).join(" | ")} |`
  tables.build.push(row(r => r.build))
  tables.proof.push(row(r => r.proof))
  tables.heap.push(
    row(
      r => r.bytes / 2 ** 20,
      x => x.toFixed(2),
    ),
  )
  process.stderr.write(`${n} ids done\n`)
}

// The hash cost for context: building a tree takes about 2n hashes.
const input = new Uint8Array(64).fill(7)
for (let i = 0; i < 50_000; i++) keccak256(input, "bytes")
const start = performance.now()
for (let i = 0; i < 50_000; i++) keccak256(input, "bytes")
const hashNs = ((performance.now() - start) * 1e6) / 50_000

console.log(`#### Build and root, ms

${tables.build.join("\n")}

#### One proof, ms

${tables.proof.join("\n")}

#### Heap held by the tree, MB${gc ? "" : " (needs --expose-gc)"}

${tables.heap.join("\n")}

viem keccak256 of 64 bytes: ${hashNs.toFixed(0)} ns.`)
