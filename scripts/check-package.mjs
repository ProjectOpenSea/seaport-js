// Loads the built package through its own `exports` map, as a consumer would,
// in both module systems. Run after `npm run build`.
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))
const require = createRequire(import.meta.url)
const failures = []

for (const [subpath, target] of Object.entries(pkg.exports)) {
  if (typeof target === "string") continue
  for (const condition of ["import", "require"]) {
    for (const file of Object.values(target[condition])) {
      if (!existsSync(file)) failures.push(`${subpath} ${condition}: ${file} is missing`)
    }
  }
}

const expected = {
  [pkg.name]: ["Seaport", "ItemType", "getOrderHash", "orderToJson"],
  [`${pkg.name}/abi`]: [
    "conduitAbi",
    "conduitControllerAbi",
    "domainRegistryAbi",
    "erc1155Abi",
    "erc20Abi",
    "erc721Abi",
    "seaportAbi",
  ],
}

for (const [specifier, names] of Object.entries(expected)) {
  const esm = await import(specifier)
  const cjs = require(specifier)
  // Require the known exports in both builds and catch any export that is
  // present in only one module system.
  const allNames = new Set([...names, ...Object.keys(esm), ...Object.keys(cjs)])
  for (const name of allNames) {
    if (!Object.hasOwn(esm, name)) failures.push(`ESM ${specifier} lacks ${name}`)
    if (!Object.hasOwn(cjs, name)) failures.push(`CJS ${specifier} lacks ${name}`)
  }
}

// seaport-core is a dev dependency, so it resolves here even if the build
// stopped bundling it. Check the built files themselves instead.
for (const entry of readdirSync("lib", {
  withFileTypes: true,
  recursive: true,
})) {
  if (!entry.isFile()) continue
  const file = `${entry.parentPath}/${entry.name}`.replace(/^lib\//, "")
  const imports =
    /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']seaport-core/
  if (imports.test(readFileSync(`lib/${file}`, "utf8"))) {
    failures.push(`lib/${file} still imports seaport-core`)
  }
}

// Type-check consumer code against the built declarations, once as ESM and
// once as CommonJS, through the package's own exports map.
const smoke = "scripts/package-smoke"
copyFileSync(`${smoke}/consumer.ts`, `${smoke}/consumer.mts`)
copyFileSync(`${smoke}/consumer.ts`, `${smoke}/consumer.cts`)
// Run tsc's own entry point with this node rather than through npx: on Windows
// npx is npx.cmd, which execFileSync cannot start without a shell, so the check
// failed there before type-checking anything.
const typescriptPkg = require.resolve("typescript/package.json")
const tsc = join(
  dirname(typescriptPkg),
  JSON.parse(readFileSync(typescriptPkg, "utf8")).bin.tsc,
)
try {
  execFileSync(process.execPath, [tsc, "-p", smoke], { stdio: "pipe" })
} catch (error) {
  failures.push(
    `the built declarations do not type-check for a consumer:\n${error.stdout ?? error.message}`,
  )
} finally {
  rmSync(`${smoke}/consumer.mts`)
  rmSync(`${smoke}/consumer.cts`)
}

if (failures.length) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log("package exports load in ESM and CJS")
