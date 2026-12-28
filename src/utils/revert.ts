import {
  BaseError,
  ContractFunctionRevertedError,
  InternalRpcError,
} from "viem"

/**
 * Whether a contract read failed because the contract reverted. viem reports
 * every -32603 (internal error) as a ContractFunctionRevertedError, including
 * a node that failed before running the call, so the class alone does not say.
 * Some nodes do use -32603 for a revert, and some leave out its data, so
 * without data the node's message decides. Older viem versions drop the node's
 * error, and there every ContractFunctionRevertedError counts as a revert.
 */
export const isExecutionRevert = (error: unknown): boolean => {
  if (!(error instanceof BaseError)) {
    return false
  }
  const reverted = error.walk(e => e instanceof ContractFunctionRevertedError)
  if (!(reverted instanceof ContractFunctionRevertedError)) {
    return false
  }
  if (reverted.data || (reverted.raw && reverted.raw !== "0x")) {
    return true
  }
  const internal = reverted.walk(
    e => (e as { code?: unknown }).code === InternalRpcError.code,
  )
  // viem's own message always says "reverted", so read what the node sent.
  return (
    !(internal instanceof BaseError) ||
    /revert|invalid opcode/i.test(internal.details)
  )
}
