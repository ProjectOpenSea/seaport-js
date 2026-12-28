// Choose one of these functions to cancel a known order or invalidate the
// orders signed under an offerer's previous counter. Neither runs on import.
import type { OrderWithCounter, Seaport } from "@opensea/seaport-js"
import type { Address } from "viem"

// The wallet must be able to send from the offerer's account.
export async function cancelOrder(seaport: Seaport, order: OrderWithCounter) {
  const hash = await seaport
    .cancelOrders([order.parameters], { account: order.parameters.offerer })
    .transact()
  const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error("Cancellation reverted")

  // The cancellation is recorded against this particular order hash.
  return seaport.getOrderStatus(seaport.getOrderHash(order.parameters))
}

// This changes the counter for the account, not just one listing.
export async function cancelAllOrders(seaport: Seaport, offerer: Address) {
  const previousCounter = await seaport.getCounter(offerer)
  const hash = await seaport.bulkCancelOrders({ account: offerer }).transact()
  const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error("Cancellation reverted")

  // A counter change does not set isCancelled on every previous order hash.
  // Read the new counter instead of looking for that flag on old hashes.
  const currentCounter = await seaport.getCounter(offerer)
  return { previousCounter, currentCounter }
}
