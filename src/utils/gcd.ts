import { SeaportError } from "../errors"
export const gcd = (a: bigint, b: bigint): bigint => {
  if (a === 0n) {
    return b
  }

  return gcd(b % a, a)
}

export const findGcd = (elements: readonly bigint[]) => {
  if (elements.length === 0) {
    throw new SeaportError(
      "EMPTY_ORDER",
      "Cannot size an order that has no offer or consideration items.",
    )
  }

  let result = elements[0]

  for (let i = 1; i < elements.length; i++) {
    result = gcd(elements[i], result)

    if (result === 1n) {
      return result
    }
  }

  return result
}
