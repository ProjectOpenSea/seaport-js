// Builds the contracts the test suite deploys and writes TypeChain bindings
// for them, bytecode included, to test/typechain-types (gitignored).
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CONTRACTS = [
  "Seaport",
  "Conduit",
  "ConduitController",
  "DomainRegistry",
  "TestERC20",
  "TestERC20USDC",
  "TestERC721",
  "TestERC1155",
  "TestERC1271Wallet",
  "TestERC1271TwoOwnerWallet",
  "TestERC1271WrappedWallet",
  "TestExtraDataZone",
]

const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" })

run("forge", ["build", "--quiet"])

const dir = mkdtempSync(join(tmpdir(), "seaport-js-test-abi-"))
try {
  for (const name of CONTRACTS) {
    const artifact = JSON.parse(
      readFileSync(join("out", `${name}.sol`, `${name}.json`), "utf8"),
    )
    writeFileSync(
      join(dir, `${name}.json`),
      JSON.stringify({
        contractName: name,
        abi: artifact.abi,
        bytecode: artifact.bytecode.object,
      }),
    )
  }
  rmSync("test/typechain-types", { recursive: true, force: true })
  run("npx", [
    "typechain",
    "--target",
    "ethers-v6",
    "--out-dir",
    "test/typechain-types",
    join(dir, "*.json"),
  ])
  // Share the library's TypeChain helper types. Two copies of
  // `TypedContractMethod` are distinct to the compiler, which stops
  // getTransactionMethods from inferring arguments for test contracts.
  writeFileSync(
    "test/typechain-types/common.ts",
    'export * from "../../src/typechain-types/common"\n',
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
