import { type ChildProcess, spawn } from "node:child_process"
import { createServer } from "node:net"

/**
 * Mocha global fixtures: start one anvil node for the whole run.
 *
 * Set SEAPORT_JS_RPC_URL to point the suite at a node you started yourself.
 * Tests stay isolated through evm_snapshot / evm_revert (see setup.ts), so a
 * single node serves every file.
 */

let anvil: ChildProcess | undefined

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("could not pick a port")),
      )
    })
  })

const waitForRpc = async (
  url: string,
  stopped: () => boolean,
  timeoutMs = 15_000,
) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && !stopped()) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_chainId",
          params: [],
        }),
      })
      if (res.ok) return
    } catch {
      // not listening yet
    }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`anvil did not answer at ${url} within ${timeoutMs}ms`)
}

export async function mochaGlobalSetup() {
  if (process.env.SEAPORT_JS_RPC_URL) return

  const port = await freePort()
  const node = spawn(
    "anvil",
    [
      "--port",
      String(port),
      // Matches the old Hardhat network: chain id 1, 20 funded accounts from
      // the default test mnemonic.
      "--chain-id",
      "1",
      "--accounts",
      "20",
      "--disable-code-size-limit",
      "--silent",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  )
  anvil = node

  // Fail setup as soon as anvil cannot start or exits, rather than throwing
  // from an event handler or waiting out the RPC timeout.
  let startupFailed = false
  const failed = new Promise<never>((_, reject) => {
    node.once("error", err => {
      startupFailed = true
      reject(
        new Error(
          `could not start anvil (${err.message}). Install Foundry: https://getfoundry.sh`,
        ),
      )
    })
    node.once("exit", (code, signal) => {
      startupFailed = true
      reject(new Error(`anvil exited during startup (${signal ?? code})`))
    })
  })

  const url = `http://127.0.0.1:${port}`
  await Promise.race([waitForRpc(url, () => startupFailed), failed])
  // Started: teardown kills anvil later, which must not reject anything.
  node.removeAllListeners("error")
  node.removeAllListeners("exit")
  process.env.SEAPORT_JS_RPC_URL = url
}

export async function mochaGlobalTeardown() {
  anvil?.kill()
}
