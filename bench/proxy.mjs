// A JSON-RPC proxy that counts traffic and adds latency, run as its own
// process so its work never lands on the benchmarked process's CPU.
//
//   node bench/proxy.mjs <listen port> <upstream url> <latency ms>
//
// Every HTTP request waits <latency ms> before it is forwarded, standing in
// for the round trip to a hosted RPC provider. GET /__stats returns the
// counters, POST /__reset zeroes them.
import { createServer } from "node:http"

const [port, upstream, latency] = process.argv.slice(2)
const delay = Number(latency)

let stats
const reset = () => {
  stats = { httpRequests: 0, rpcCalls: 0, bytesSent: 0, bytesReceived: 0, methods: {} }
}
reset()

createServer(async (req, res) => {
  if (req.url === "/__stats") {
    res.end(JSON.stringify(stats))
    return
  }
  if (req.url === "/__reset") {
    reset()
    res.end("{}")
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)

  stats.httpRequests++
  stats.bytesSent += body.length
  const payload = JSON.parse(body.toString())
  for (const { method } of Array.isArray(payload) ? payload : [payload]) {
    stats.rpcCalls++
    stats.methods[method] = (stats.methods[method] ?? 0) + 1
  }

  if (delay > 0) await new Promise(r => setTimeout(r, delay))
  const response = await fetch(upstream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  })
  const text = Buffer.from(await response.arrayBuffer())
  stats.bytesReceived += text.length
  res.writeHead(response.status, { "content-type": "application/json" })
  res.end(text)
}).listen(Number(port), "127.0.0.1", () => process.send?.("ready"))
