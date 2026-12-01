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
import { type Reads, unwrap } from "./reads"
import { type Clients, getTransactionMethods } from "./usecase"

/**
 * Queues the reads of how much of `item` `operator` may move for `owner` on
 * `reads`, synchronously, so they go out with the rest of the batch on the
 * next `reads.flush()`. An ERC721's `getApproved` is read alongside
 * `isApprovedForAll` rather than after it, so the check needs no second round
 * trip; its result is ignored (and a revert, such as for a burned token, never
 * surfaces) when the collection is approved.
 */
export const queueApprovedItemAmount = (
  owner: Address,
  item: Item,
  operator: Address,
  reads: Reads,
  criteria?: InputCriteria,
): Promise<bigint> => {
  if (isErc721Item(item.itemType) || isErc1155Item(item.itemType)) {
    // isApprovedForAll is the same for both ERC721 and ERC1155
    const isApprovedForAll = reads.contract({
      address: item.token,
      abi: erc721Abi,
      functionName: "isApprovedForAll",
      args: [owner, operator],
    })

    // exactApproval approves an ERC721 one token at a time, so the token can be
    // approved for the operator while the collection is not.
    const identifier =
      item.itemType === ItemType.ERC721_WITH_CRITERIA
        ? criteria?.identifier
        : item.identifierOrCriteria
    const approved =
      isErc721Item(item.itemType) && identifier !== undefined
        ? reads.contract({
            address: item.token,
            abi: erc721Abi,
            functionName: "getApproved",
            args: [identifier],
          })
        : undefined

    return Promise.all([isApprovedForAll, approved]).then(
      ([isApprovedForAll, approved]) => {
        // Setting to the max int to consolidate types and simplify
        if (unwrap(isApprovedForAll)) {
          return MAX_INT
        }
        if (!approved) {
          return 0n
        }
        return isAddressEqual(unwrap(approved), operator) ? 1n : 0n
      },
    )
  }

  if (item.itemType === ItemType.ERC20) {
    return reads
      .contract({
        address: item.token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [owner, operator],
      })
      .then(unwrap)
  }

  // We don't need to check approvals for native tokens
  return Promise.resolve(MAX_INT)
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
