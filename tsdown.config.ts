import { defineConfig } from "tsdown"

export default defineConfig({
  entry: { index: "src/index.ts", abi: "src/abi/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  // Runs in browsers and edge runtimes as well as Node, so build for neither
  // in particular: no Node built-ins or shims, and the tsconfig's ES target.
  platform: "neutral",
  target: "es2022",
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
