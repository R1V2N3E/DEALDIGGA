/**
 * Approximate FX rates to EUR, mid-2026 magnitudes. Used only to make
 * cross-country profit/revenue filters comparable; every converted figure in
 * the UI is marked as approximate. Refresh manually when materially stale.
 */
export const EUR_RATES: Record<string, number> = {
  EUR: 1,
  NOK: 0.085,
  SEK: 0.088,
  DKK: 0.134,
  CHF: 1.05,
  USD: 0.92,
  GBP: 1.17,
  PLN: 0.23,
  CZK: 0.04,
};

export function toEur(amount: number, currency: string): number | undefined {
  const rate = EUR_RATES[currency.toUpperCase()];
  if (rate === undefined) return undefined;
  return amount * rate;
}

export function knownCurrency(currency: string): boolean {
  return EUR_RATES[currency.toUpperCase()] !== undefined;
}
