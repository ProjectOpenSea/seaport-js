// Read npm pack --dry-run --json output after building, so a packaging change
// cannot silently omit an entry point or a generated chunk from the tarball.
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const [{ files }] = JSON.parse(readFileSync(0, "utf8"))
const packed = new Set(files.map(file => file.path))
const missing = []

for (const entry of readdirSync("lib", {
  withFileTypes: true,
  recursive: true,
})) {
  if (!entry.isFile()) continue
  const path = relative(".", join(entry.parentPath, entry.name))
    .split(sep)
    .join("/")
  if (!packed.has(path)) missing.push(path)
}

if (missing.length) {
  console.error(`Built files missing from npm pack:\n${missing.join("\n")}`)
  process.exit(1)
}
console.log("all built files are included in npm pack")
