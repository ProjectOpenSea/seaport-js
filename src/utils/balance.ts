import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  isAddressEqual,
} from "viem"
import { erc20Abi, erc721Abi, erc1155Abi } from "../abi/erc"
import { ItemType } from "../constants"
import type { InputCriteria, Item } from "../types"
import { isErc20Item, isErc721Item, isErc1155Item } from "./item"
import type { Reader } from "./reads"

export const balanceOf = async (
  owner: Address,
  item: Item,
  reader: Reader,
  criteria?: InputCriteria,
): Promise<bigint> => {
  const ownsToken = async (tokenId: bigint) => {
    // ownerOf reverts for a token that was never minted or was burned. Nobody
    // owns it, so the owner's balance of it is zero rather than an error. Any
    // other failure (the node, a token address with no contract) still throws.
    const ownerOf = await reader
      .readContract({
        address: item.token,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [tokenId],
      })
      .catch((error: unknown) => {
        if (
          error instanceof BaseError &&
          error.walk(e => e instanceof ContractFunctionRevertedError)
        ) {
          return undefined
        }
        throw error
      })
    return ownerOf && isAddressEqual(ownerOf, owner) ? 1n : 0n
  }

  if (isErc721Item(item.itemType)) {
    if (item.itemType === ItemType.ERC721_WITH_CRITERIA) {
      return criteria
        ? ownsToken(criteria.identifier)
        : reader.readContract({
            address: item.token,
            abi: erc721Abi,
            functionName: "balanceOf",
            args: [owner],
          })
    }

    return ownsToken(item.identifierOrCriteria)
  }

  if (isErc1155Item(item.itemType)) {
    if (item.itemType === ItemType.ERC1155_WITH_CRITERIA && !criteria) {
      // We don't have a good way to determine the balance of an erc1155 criteria item unless explicit
      // identifiers are provided, so just assume the offerer has sufficient balance
      // biome-ignore lint/complexity/useMathMinMax: Math.max does not take bigint
      return item.startAmount > item.endAmount
        ? item.startAmount
        : item.endAmount
    }

    return reader.readContract({
      address: item.token,
      abi: erc1155Abi,
      functionName: "balanceOf",
      args: [owner, criteria?.identifier ?? item.identifierOrCriteria],
    })
  }

  if (isErc20Item(item.itemType)) {
    return reader.readContract({
      address: item.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    })
  }

  return reader.getBalance({ address: owner })
}
