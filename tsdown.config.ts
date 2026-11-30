import { defineConfig } from "tsdown"

export default defineConfig({
  entry: { index: "src/index.ts", abi: "src/abi/index.ts" },
  format: ["esm", "cjs"],
  dts: { sourcemap: true },
  sourcemap: false,
  clean: true,
  target: "node20",
  outDir: "lib",
  fixedExtension: false,
  // The Seaport, ConduitController and Conduit ABIs come from seaport-core,
  // which is a dev dependency. Bundling them (and their types) keeps viem the
  // only thing a consumer installs.
  deps: {
    alwaysBundle: ["seaport-core"],
    dts: { alwaysBundle: ["seaport-core"] },
  },
})
