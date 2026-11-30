import type { Interface } from "ethers"

/**
 * `revertedWithCustomError`, replacing the Hardhat chai matcher of the same
 * name: the assertion passes when the promise (a call, or a transaction that
 * is then waited on) rejects with revert data that decodes to `name` on
 * `contract`'s interface.
 */

type HasInterface = { interface: Interface }

declare global {
  namespace Chai {
    interface Assertion {
      revertedWithCustomError(
        contract: HasInterface,
        name: string,
      ): Promise<void>
    }
    // bigintPlugin below lets the numeric comparisons take bigints and
    // numeric strings.
    interface NumberComparer {
      // biome-ignore lint/style/useShorthandFunctionType: must stay an interface to merge with chai's
      (value: bigint | string, message?: string): Assertion
    }
  }
}

/** Finds the first hex revert payload anywhere on an ethers / RPC error. */
const findRevertData = (error: unknown, seen = new Set<unknown>()): string => {
  if (!error || typeof error !== "object" || seen.has(error)) return ""
  seen.add(error)
  const { data } = error as { data?: unknown }
  if (typeof data === "string" && /^0x[0-9a-fA-F]{8}/.test(data)) return data
  for (const value of Object.values(error)) {
    const found = findRevertData(value, seen)
    if (found) return found
  }
  return ""
}

export const customErrorPlugin: Chai.ChaiPlugin = (chai, utils) => {
  chai.Assertion.addMethod(
    "revertedWithCustomError",
    function (this: Chai.AssertionStatic, contract: HasInterface, name) {
      if (utils.flag(this, "negate")) {
        throw new Error("revertedWithCustomError does not support .not")
      }
      if (!contract.interface.getError(name)) {
        throw new Error(`the contract's interface has no error named ${name}`)
      }
      const subject = utils.flag(this, "object") as unknown

      return (async () => {
        try {
          const result = await subject
          const wait = (result as { wait?: () => Promise<unknown> })?.wait
          if (typeof wait === "function") await wait.call(result)
        } catch (error) {
          const data = findRevertData(error)
          const actual = data
            ? contract.interface.parseError(data)?.name
            : undefined
          if (actual === name) return
          throw new chai.AssertionError(
            `Expected a revert with custom error ${name}, got ${
              actual ?? (data ? `unknown revert data ${data}` : String(error))
            }`,
          )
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
