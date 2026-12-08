import { describe, expect, test } from "vitest";
import { cents, formatRand, parseRand } from "../src/lib/money";

describe("parseRand", () => {
  test.each([["12", 1200], ["12.5", 1250], ["12.50", 1250], ["0.05", 5], [" 7.00 ", 700], ["-3.10", -310], ["0", 0], ["-0", 0]])(
    "%s parses to %i cents", (input, expected) => {
      expect(parseRand(input)).toEqual({ ok: true, cents: expected });
    });
  test.each([["", "not_a_number"], ["abc", "not_a_number"], ["1,50", "not_a_number"], ["1e3", "not_a_number"], [".5", "not_a_number"], ["5.", "not_a_number"],
    ["1.005", "too_many_decimals"], ["100000000.00", "out_of_range"]])("%s is refused as %s", (input, fault) => {
    expect(parseRand(input)).toEqual({ ok: false, fault });
  });
  test("0.1 + 0.2 style inputs stay exact", () => {
    const a = parseRand("0.10"), b = parseRand("0.20");
    expect(a.ok && b.ok && a.cents + b.cents).toBe(30);
  });
});

describe("cents and formatRand", () => {
  test("cents refuses a fraction", () => { expect(() => cents(1.5)).toThrow(RangeError); });
  test("formats with grouping and two decimals", () => {
    expect(formatRand(cents(123450))).toBe("R1 234.50");
    expect(formatRand(cents(5))).toBe("R0.05");
    expect(formatRand(cents(-310))).toBe("-R3.10");
  });
});
