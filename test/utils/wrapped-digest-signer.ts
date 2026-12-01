import { type Hex, hashTypedData, type LocalAccount } from "viem"
import { privateKeyToAccount, sign, toAccount } from "viem/accounts"

export type WrappedDigestAccount = LocalAccount & {
  /** The last signature returned, after `transform`. */
  readonly lastSignature?: Hex
}

/**
 * An account standing in for a contract wallet's owner key.
 *
 * A contract wallet does not sign the EIP-712 digest itself. Its owner signs a
 * hash the wallet derives from that digest, and the result is still a plain
 * 65 byte r, s, v signature, so it looks like an EOA signature by length alone
 * even though it does not recover to the offerer. `transform` lets a test
 * produce the other shapes such a wallet can return, like a Safe eth_sign
 * signature whose v is 31 or 32, or a second owner's signature over the same
 * wrapped digest appended to it.
 *
 * Pass it as the `account` of a Seaport call (or of the wallet client); viem
 * signs typed data with a local account's own `signTypedData`.
 */
export const wrappedDigestAccount = (
  privateKey: Hex,
  wrapDigest: (digest: Hex) => Hex,
  transform: (signature: Hex, wrappedDigest: Hex) => Hex = signature =>
    signature,
): WrappedDigestAccount => {
  const owner = privateKeyToAccount(privateKey)
  const state: { lastSignature?: Hex } = {}

  const account = toAccount({
    address: owner.address,
    signMessage: owner.signMessage,
    signTransaction: owner.signTransaction,
    signTypedData: async typedData => {
      const wrappedDigest = wrapDigest(hashTypedData(typedData as any))
      const signature = await sign({
        hash: wrappedDigest,
        privateKey,
        to: "hex",
      })
      state.lastSignature = transform(signature, wrappedDigest)
      return state.lastSignature
    },
  })

  return Object.defineProperty(account, "lastSignature", {
    get: () => state.lastSignature,
  }) as WrappedDigestAccount
}
