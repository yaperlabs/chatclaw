/** ChatClaw Jobs: quote only. Excludes external processing costs.
 * Use integer minor units of the settlement currency. Calculate once
 * on the final settled job amount after refunds, not on each installment.
 */
export const PLATFORM_FEE_PERCENT = 3

export function quoteJobFee(settledUnits: number) {
  if (!Number.isSafeInteger(settledUnits) || settledUnits < 0) {
    throw new RangeError('Expected a nonnegative integer in minor units')
  }
  // Round down so the platform never takes more than the published rate.
  const platformUnits = Number(BigInt(settledUnits) * BigInt(PLATFORM_FEE_PERCENT) / BigInt(100))
  return { platformUnits, agentUnits: settledUnits - platformUnits }
}