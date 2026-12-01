import { type Address, isAddressEqual } from "viem"
import { erc20Abi, erc721Abi } from "../abi/erc"
import { ItemType, MAX_INT } from "../constants"
import type {
  AccountOption,
  ApprovalAction,
  InputCriteria,
  Item,
} from "../types"
import type { InsufficientApprovals } from "./balanceAndApprovalCheck"
import { isErc721Item, isErc1155Item } from "./item"
import type { Reader } from "./reads"
import { type Clients, getTransactionMethods } from "./usecase"

export const approvedItemAmount = async (
  owner: Address,
  item: Item,
  operator: Address,
  reader: Reader,
  criteria?: InputCriteria,
) => {
  if (isErc721Item(item.itemType) || isErc1155Item(item.itemType)) {
    // exactApproval approves an ERC721 one token at a time, so the token can be
    // approved for the operator while the collection is not.
    const identifier =
      item.itemType === ItemType.ERC721_WITH_CRITERIA
        ? criteria?.identifier
        : item.identifierOrCriteria
    // When reads are batched, started with isApprovedForAll so both go out in
    // the same Multicall3 call. Unbatched, that would be an extra request for
    // every collection already approved for all, so it waits (see below).
    // Its result, or its failure, only matters when the collection is not
    // approved.
    const readApproved = () =>
      isErc721Item(item.itemType) && identifier !== undefined
        ? reader
            .readContract({
              address: item.token,
              abi: erc721Abi,
              functionName: "getApproved",
              args: [identifier],
            })
            .then(
              address => ({ address }),
              (error: unknown) => ({ error }),
            )
        : undefined
    const earlyApproved = reader.batched ? readApproved() : undefined
    // isApprovedForAll is the same for both ERC721 and ERC1155
    const isApprovedForAll = await reader.readContract({
      address: item.token,
      abi: erc721Abi,
      functionName: "isApprovedForAll",
      args: [owner, operator],
    })
    // Setting to the max int to consolidate types and simplify
    if (isApprovedForAll) {
      return MAX_INT
    }
    const approved = earlyApproved ?? readApproved()
    if (!approved) {
      return 0n
    }

    const result = await approved
    if ("error" in result) {
      throw result.error
    }
    return isAddressEqual(result.address, operator) ? 1n : 0n
  }

  if (item.itemType === ItemType.ERC20) {
    return reader.readContract({
      address: item.token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, operator],
    })
  }

  // We don't need to check approvals for native tokens
  return MAX_INT
}

export const getApprovalDedupKey = (
  approval: {
    token: Address
    operator: Address
    itemType: ItemType
    identifierOrCriteria: bigint
  },
  exactApproval: boolean,
): string => {
  const token = approval.token.toLowerCase()
  const operator = approval.operator.toLowerCase()

  if (
    exactApproval &&
    isErc721Item(approval.itemType) &&
    !isErc1155Item(approval.itemType)
  ) {
    return `${token}:${operator}:${approval.identifierOrCriteria}`
  }

  return `${token}:${operator}`
}

/**
 * Get approval actions given a list of insufficient approvals.
 */
export function getApprovalActions(
  insufficientApprovals: InsufficientApprovals,
  exactApproval: boolean,
  clients: Clients,
  account?: AccountOption,
): ApprovalAction[] {
  const seenApprovalKeys = new Set<string>()

  return [...insufficientApprovals]
    .reverse()
    .filter(approval => {
      const key = getApprovalDedupKey(approval, exactApproval)

      if (seenApprovalKeys.has(key)) {
        return false
      }

      seenApprovalKeys.add(key)
      return true
    })
    .reverse()
    .map(
      ({
        token,
        operator,
        itemType,
        identifierOrCriteria,
        requiredApprovedAmount,
      }): ApprovalAction => {
        const isErc1155 = isErc1155Item(itemType)
        const transactionMethods =
          isErc721Item(itemType) || isErc1155
            ? exactApproval && !isErc1155
              ? getTransactionMethods({
                  clients,
                  account,
                  address: token,
                  abi: erc721Abi,
                  functionName: "approve",
                  args: [operator, identifierOrCriteria],
                })
              : // setApprovalForAll is the same for both ERC721 and ERC1155
                getTransactionMethods({
                  clients,
                  account,
                  address: token,
                  abi: erc721Abi,
                  functionName: "setApprovalForAll",
                  args: [operator, true],
                })
            : getTransactionMethods({
                clients,
                account,
                address: token,
                abi: erc20Abi,
                functionName: "approve",
                args: [
                  operator,
                  exactApproval ? requiredApprovedAmount : MAX_INT,
                ],
              })

        return {
          type: "approval",
          token,
          identifierOrCriteria,
          itemType,
          operator,
          transactionMethods:
            transactionMethods as ApprovalAction["transactionMethods"],
        }
      },
    )
}
