// logic: money is integer cents. Nothing here reads a clock, a file or a database.

export type Cents = number & { readonly __brand: "Cents" };

export type MoneyFault = "not_a_number" | "too_many_decimals" | "out_of_range";
export type MoneyResult = { ok: true; cents: Cents } | { ok: false; fault: MoneyFault };

const MAX_CENTS = 99_999_999_99; // R99,999,999.99

export function cents(n: number): Cents {
  if (!Number.isSafeInteger(n)) throw new RangeError("cents must be a safe integer");
  return n as Cents;
}

/** Parses a rand amount typed by a person ("12", "12.5", "12.50"). Refuses anything else. */
export function parseRand(input: string): MoneyResult {
  const text = input.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { ok: false, fault: "not_a_number" };
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = text.replace("-", "").split(".");
  if (fraction.length > 2) return { ok: false, fault: "too_many_decimals" };
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(value) || value > MAX_CENTS) return { ok: false, fault: "out_of_range" };
  return { ok: true, cents: cents(negative && value !== 0 ? -value : value) };
}

/** "R1 234.50" style display, en-ZA grouping, always two decimals. */
export function formatRand(amount: Cents): string {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}R${whole}.${(abs % 100).toString().padStart(2, "0")}`;
}
