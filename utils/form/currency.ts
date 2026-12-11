import type { Currency } from "@/dto/form/question-config";

/** Decimal places an amount may have (T2.11.1): the question's own setting, else the currency's (OMR has 3). */
export function currencyDecimals(currency?: Currency | null, decimals?: number | null): number {
  if (typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 3) return decimals;
  return currency === "OMR" ? 3 : 2;
}
