/** Why seaport-js refused a call. See `SeaportError`. */
export type SeaportErrorCode =
  | "MISSING_PUBLIC_CLIENT"
  | "MISSING_WALLET_CLIENT"
  | "MISSING_ACCOUNT"
  | "MISSING_SIGNATURE"
  | "MISSING_CRITERIA"
  | "MISSING_NATIVE_VALUE"
  | "MISSING_ZONE"
  | "UNKNOWN_CONDUIT"
  | "CHAIN_MISMATCH"
  | "INVALID_ORDER_JSON"
  | "MIXED_CURRENCIES"
  | "INVALID_FEE"
  | "INVALID_AMOUNT"
  | "INVALID_TIME"
  | "INVALID_UNITS"
  | "INEXACT_TIP"
  | "CRITERIA_TIP_UNSUPPORTED"
  | "EXACT_APPROVAL_UNAVAILABLE"
  | "SIGNER_CANNOT_APPROVE"
  | "INVALID_BULK_ORDER"
  | "INVALID_BULK_SIGNATURE"
  | "INVALID_BASIC_ORDER"
  | "EMPTY_ORDER"
  | "ORDER_FILLED"
  | "ORDER_CANCELLED"
  | "ORDER_EXPIRED"
  | "NATIVE_OFFER_UNSUPPORTED"
  | "NO_FULFILLABLE_ORDERS"
  | "OFFERER_INSUFFICIENT_BALANCE"
  | "OFFERER_INSUFFICIENT_APPROVAL"
  | "FULFILLER_INSUFFICIENT_BALANCE"
  | "BALANCE_CHECK_FAILED"
  | "APPROVAL_REVERTED"
  | "APPROVAL_REPLACED"
  | "DOMAIN_INDEX_OUT_OF_RANGE"

/**
 * A check seaport-js runs itself failed, so nothing was sent, except with
 * `APPROVAL_REVERTED` (that approval was mined and reverted) and
 * `APPROVAL_REPLACED` (another transaction took its nonce, as when the user
 * cancels it in their wallet): approvals before it may have succeeded. Branch
 * on `code` rather than the message. A revert from the Seaport contract is not
 * this: it is viem's `ContractFunctionExecutionError`, with the decoded Seaport
 * error on its `ContractFunctionRevertedError` cause.
 */
export class SeaportError extends Error {
  readonly code: SeaportErrorCode

  constructor(code: SeaportErrorCode, message: string) {
    super(message)
    this.name = "SeaportError"
    this.code = code
  }
}
