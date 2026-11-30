import {
  type Abi,
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  type Hex,
} from "viem"
import {
  conduitControllerAbi,
  domainRegistryAbi,
  seaportAbi,
} from "../../src/abi"
import * as artifacts from "./artifacts"
import { getTestChain } from "./chain"

/**
 * `revertedWithCustomError(name)`: passes when the promise (a call, or a
 * transaction hash that is then waited on) rejects with a revert that decodes
 * to the custom error `name` on Seaport, the conduit controller, the domain
 * registry or a test contract.
 */

declare global {
  namespace Chai {
    interface Assertion {
      revertedWithCustomError(name: string): Promise<void>
    }
    // bigintPlugin below lets the numeric comparisons take bigints and
    // numeric strings.
    interface NumberComparer {
      // biome-ignore lint/style/useShorthandFunctionType: must stay an interface to merge with chai's
      (value: bigint | string, message?: string): Assertion
    }
  }
}

const knownErrors = [
  ...seaportAbi,
  ...conduitControllerAbi,
  ...domainRegistryAbi,
  ...Object.values(artifacts).flatMap(({ abi }) => abi as Abi),
].filter(item => item.type === "error") as Abi

/** Finds the first hex revert payload anywhere on an error. */
const findRevertData = (
  error: unknown,
  seen = new Set<unknown>(),
): Hex | "" => {
  if (!error || typeof error !== "object" || seen.has(error)) return ""
  seen.add(error)
  const { data } = error as { data?: unknown }
  if (typeof data === "string" && /^0x[0-9a-fA-F]{8}/.test(data)) {
    return data as Hex
  }
  for (const value of Object.values(error)) {
    const found = findRevertData(value, seen)
    if (found) return found
  }
  return ""
}

const decodeErrorName = (error: unknown): string | undefined => {
  if (error instanceof BaseError) {
    const reverted = error.walk(e => e instanceof ContractFunctionRevertedError)
    if (
      reverted instanceof ContractFunctionRevertedError &&
      reverted.data?.errorName
    ) {
      return reverted.data.errorName
    }
  }
  const data = findRevertData(error)
  if (!data) return undefined
  try {
    return decodeErrorResult({ abi: knownErrors, data }).errorName
  } catch {
    return `unknown revert data ${data}`
  }
}

export const customErrorPlugin: Chai.ChaiPlugin = (chai, utils) => {
  chai.Assertion.addMethod(
    "revertedWithCustomError",
    function (this: Chai.AssertionStatic, name: string) {
      if (utils.flag(this, "negate")) {
        throw new Error("revertedWithCustomError does not support .not")
      }
      if (
        !knownErrors.some(item => item.type === "error" && item.name === name)
      ) {
        throw new Error(`no known contract defines an error named ${name}`)
      }
      const subject = utils.flag(this, "object") as unknown

      return (async () => {
        let result: unknown
        try {
          result = await subject
        } catch (error) {
          const actual = decodeErrorName(error)
          if (actual === name) return
          throw new chai.AssertionError(
            `Expected a revert with custom error ${name}, got ${actual ?? String(error)}`,
          )
        }
        if (typeof result === "string" && /^0x[0-9a-fA-F]{64}$/.test(result)) {
          const { publicClient } = await getTestChain()
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: result as Hex,
          })
          if (receipt.status === "reverted") {
            throw new chai.AssertionError(
              `Expected a revert with custom error ${name}; the transaction was mined and reverted, so its error cannot be decoded`,
            )
          }
        }
        throw new chai.AssertionError(
          `Expected a revert with custom error ${name}, but it did not revert`,
        )
      })()
    },
  )
}

/**
 * Numeric comparisons across bigint, number and decimal strings, which the
 * Hardhat chai matchers used to provide: `expect(3n).to.equal("3")` passes.
 * Only applies when one side is a bigint and the other converts cleanly, and
 * never under `.deep`, so ordinary chai semantics hold everywhere else.
 */
const toBigInt = (value: unknown): bigint | undefined => {
  if (typeof value === "bigint") return value
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value)
  }
  if (typeof value === "string" && /^-?(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) {
    return BigInt(value)
  }
  return undefined
}

export const bigintPlugin: Chai.ChaiPlugin = (chai, utils) => {
  const compare = (
    name: string,
    test: (actual: bigint, expected: bigint) => boolean,
    phrase: string,
  ) => {
    chai.Assertion.overwriteMethod(
      name,
      _super =>
        function (
          this: Chai.AssertionStatic,
          expected: unknown,
          ...rest: unknown[]
        ) {
          const actual = utils.flag(this, "object") as unknown
          const bothNumeric =
            !utils.flag(this, "deep") &&
            (typeof actual === "bigint" || typeof expected === "bigint")
          const a = bothNumeric ? toBigInt(actual) : undefined
          const e = bothNumeric ? toBigInt(expected) : undefined
          if (a === undefined || e === undefined) {
            return _super.call(this, expected, ...rest)
          }
          this.assert(
            test(a, e),
            `expected #{act} to ${phrase} #{exp}`,
            `expected #{act} not to ${phrase} #{exp}`,
            e,
            a,
          )
        },
    )
  }

  for (const name of ["equal", "equals", "eq"]) {
    compare(name, (a, e) => a === e, "equal")
  }
  for (const name of ["above", "gt", "greaterThan"]) {
    compare(name, (a, e) => a > e, "be above")
  }
  for (const name of ["least", "gte", "greaterThanOrEqual"]) {
    compare(name, (a, e) => a >= e, "be at least")
  }
  for (const name of ["below", "lt", "lessThan"]) {
    compare(name, (a, e) => a < e, "be below")
  }
  for (const name of ["most", "lte", "lessThanOrEqual"]) {
    compare(name, (a, e) => a <= e, "be at most")
  }
}
