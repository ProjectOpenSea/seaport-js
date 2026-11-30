// Loads the built package through its own `exports` map, as a consumer would,
// in both module systems. Run after `npm run build`.
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"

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
  [`${pkg.name}/abi`]: ["seaportAbi", "domainRegistryAbi", "erc20Abi"],
}

for (const [specifier, names] of Object.entries(expected)) {
  const esm = await import(specifier)
  const cjs = require(specifier)
  for (const name of names) {
    if (!(name in esm)) failures.push(`ESM ${specifier} lacks ${name}`)
    if (!(name in cjs)) failures.push(`CJS ${specifier} lacks ${name}`)
  }
}

if (failures.length) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log("package exports load in ESM and CJS")
