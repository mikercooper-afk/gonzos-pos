# How Lightspeed calculates a sale, observed 8 December 2026

Source: `search?type=sales` on gonzosbar for 5 to 8 December 2026, read-only through Mike's signed-in browser. 199 closed sales, 320 confirmed lines. Amounts only, no staff or customer data.

## Rules that held on every sale checked

1. A product's stored price is ex-VAT. For a shelf price it is the VAT-inclusive price divided by 1.15 and rounded to two decimals: R20.00 is stored as 17.39, R30.00 as 26.09, R40.00 as 34.78. 309 of 320 lines had a two-decimal unit price.
2. Line price = unit price x quantity. Line tax = line price x 0.15, held to five decimals (17.39 x 2 gives tax 5.217). Tax is not rounded to cents per line.
3. Sale `total_price` and `total_tax` are the sums of the lines. `total_price_incl` is their sum, unrounded (39.997, 150.0175, -79.994).
4. What the customer pays is `total_price_incl` rounded to cents. Payments summed to that on 199 of 199 sales. So one R40 item is R40.00, but five R30 items are R150.02.
5. Change is a negative Cash payment on the same sale (Credit Card 65, Cash -25 on a R40 sale). Card with cash back is recorded the same way.
6. A discount or promotion lowers `unit_price` and is shown per unit in `discount` (34.78 less 6.08695 gives 28.69305). A fully discounted line has unit price 0 and discount equal to the original price. A promotion is also listed on the line with its name and a negative amount.
7. A return is a new sale with `return_for` set, negative quantities, `is_return` true and a negative payment.
8. A voided sale comes back from search with no lines and no payments.
9. Quantities can be fractional to three decimals (one line of 327.837 was seen).
10. Tenders used in the window: Cash 234 payments, Credit Card 112.

## Not settled by this evidence

- Rounding at an exact half cent. No tie was seen. We round half away from zero.
- On the one fractional-quantity line, the line's `total_tax` (213.91036) differed from its `tax_components` total (213.91364) by a third of a cent. We follow `tax_components`, which is line price x rate.
- Whether line price is rounded when unit price has five decimals and quantity is fractional.

These are recorded in ASSUMPTIONS.md and are to be tested against a longer history in backlog item P2.
