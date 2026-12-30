import { Side } from "../constants"
import { SeaportError } from "../errors"
import type { CriteriaResolver, InputCriteria, Item, Order } from "../types"
import { isCriteriaItem } from "./item"
import { isProofForRoot } from "./merkletree"

export const generateCriteriaResolvers = ({
  orders,
  offerCriterias = [[]],
  considerationCriterias = [[]],
}: {
  orders: Order[]
  offerCriterias?: InputCriteria[][]
  considerationCriterias?: InputCriteria[][]
}): CriteriaResolver[] => {
  const offerCriteriaItems = orders.flatMap((order, orderIndex) =>
    order.parameters.offer
      .map(
        (item, index) =>
          ({
            orderIndex,
            item,
            index,
            side: Side.OFFER,
          }) as const,
      )
      .filter(({ item }) => isCriteriaItem(item.itemType)),
  )

  const considerationCriteriaItems = orders.flatMap((order, orderIndex) =>
    order.parameters.consideration
      .map(
        (item, index) =>
          ({
            orderIndex,
            item,
            index,
            side: Side.CONSIDERATION,
          }) as const,
      )
      .filter(({ item }) => isCriteriaItem(item.itemType)),
  )

  const mapCriteriaItemsToResolver = (
    criteriaItems:
      | typeof offerCriteriaItems
      | typeof considerationCriteriaItems,
    criterias: InputCriteria[][],
  ) =>
    criteriaItems.map(({ orderIndex, item, index, side }) => {
      const items =
        side === Side.OFFER
          ? orders[orderIndex].parameters.offer
          : orders[orderIndex].parameters.consideration
      const inputCriteria = getItemToCriteriaMap(
        items,
        criterias[orderIndex] ?? [],
      ).get(item)

      if (!inputCriteria) {
        throw new SeaportError(
          "MISSING_CRITERIA",
          "You must supply the appropriate criterias for criteria based items",
        )
      }

      const { identifier, proof } = inputCriteria
      const root = item.identifierOrCriteria

      if (root !== 0n && !isProofForRoot(identifier, proof, root)) {
        throw new SeaportError(
          "INVALID_CRITERIA",
          `The proof for token ${identifier} of ${item.token} does not match the item's criteria. Either the item does not accept that token, or the proof was built from a different list of identifiers.`,
        )
      }

      return {
        orderIndex: BigInt(orderIndex),
        index: BigInt(index),
        side,
        identifier,
        // A zero root accepts any identifier and takes no proof.
        criteriaProof: root === 0n ? [] : proof,
      }
    })

  const criteriaResolvers = [
    ...mapCriteriaItemsToResolver(offerCriteriaItems, offerCriterias),
    ...mapCriteriaItemsToResolver(
      considerationCriteriaItems,
      considerationCriterias,
    ),
  ]

  return criteriaResolvers
}

export const getItemToCriteriaMap = (
  items: Item[],
  criterias: InputCriteria[],
) => {
  const criteriasCopy = [...criterias]

  return items.reduce((map, item) => {
    if (isCriteriaItem(item.itemType)) {
      map.set(item, criteriasCopy.shift() as InputCriteria)
    }
    return map
  }, new Map<Item, InputCriteria>())
}
