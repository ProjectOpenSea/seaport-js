import { pad, zeroAddress } from "viem"

export type EIP712TypeDefinitions = Record<
  string,
  readonly { name: string; type: string }[]
>

/**
 * The all-zero value of an EIP-712 type: zero for integers, the zero address,
 * empty bytes, zero-filled fixed bytes, a struct of zero fields, an empty
 * dynamic array, or a fixed array of zero elements. Bulk order trees are padded
 * to a power of two with the zero `OrderComponents`.
 */
export const getDefaultValue = (
  types: EIP712TypeDefinitions,
  type: string,
): any => {
  const [, width] = type.match(/^bytes(\d+)$/) ?? []
  if (width) return pad("0x", { size: Number.parseInt(width, 10) })
  if (/^u?int\d*$/.test(type)) return 0n
  if (type === "address") return zeroAddress
  if (type === "bool") return false
  if (type === "bytes") return "0x"
  if (type === "string") return ""

  const array = type.match(/^(.*)\[(\d*)\]$/)
  if (array) {
    const length = Number.parseInt(array[2], 10)
    return length > 0
      ? Array.from({ length }, () => getDefaultValue(types, array[1]))
      : []
  }

  const fields = types[type]
  if (fields) {
    return Object.fromEntries(
      fields.map(({ name, type }) => [name, getDefaultValue(types, type)]),
    )
  }

  throw new Error(`unknown type: ${type}`)
}
