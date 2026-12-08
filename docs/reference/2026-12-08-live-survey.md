# Live Lightspeed survey, 8 December 2026

Source: `https://gonzosbar.retail.lightspeed.app/api/2.0/`, read-only GET requests through Mike's signed-in browser session, first page of 200 per endpoint. Field names, counts and reference names only. No staff or customer data was read (`users` and `customers` were not requested).

## Store setup

- One outlet, "Main Outlet". One register, "Main Register".
- Register settings: ask for a note on save, print the note on the receipt, do not ask for the user on each sale, show discounts on receipts, print receipt on, email receipt on, quick keys on, no customer display. Invoice numbers come from a register sequence (52439 at survey time), no prefix or suffix. The register has an open sequence id, a close time and an is_open flag, and names a cash-managed payment type.
- One price book, "General Price Book (All Products)", for the one customer group, "All Customers".

## Payment types (5)

Cash (type 1), Credit Card (type 3), Debit Cards (type 3), yoco (type 128), Store Credit (type 121). Each has a `config.conceal_cash_totals` flag and a disabled flag.

## Taxes (3)

- "Standard Tax Rate", 0.15, the default.
- "No Tax", 0.
- "Standard Rate", recorded with rate -0.15. Treat as an anomaly: do not copy the negative rate, record the row as differs.

Products store `price_excluding_tax`; `price_including_tax` is null on the list read. Each product has a `tax_category`.

## Product types (20)

Specials, Vodka, Liqueuer, Beer, Cooldrinks, Rum, Ciders, Specials (Ciders), Whiskey, Gin, Food, Beer On Tap, Shooter, Brandy, Zero Cost Items, Mixed Drinks, Wine, Happy Hour, Pool Tables, Hookah.

Pool Tables and Hookah are sold through the POS as products.

## Products

First page of 200: 129 active, 194 with inventory tracking, 0 composite on this page, 0 variants. 125 brands, 28 tags, 14 suppliers.

Product fields that drive our schema: id, name, variant_name, handle, sku, active, has_inventory, is_composite, description, supply_price, price_excluding_tax, tax_category, product_codes[] (type, code), product_type_id, brand_id, supplier_id, tag_ids[], button_order, packaging (made_from, breaks_into), account_code, account_code_purchase, created_at, updated_at, deleted_at, version.

## Inventory

Per product per outlet: inventory_level, current_amount, average_cost, reorder_point, reorder_amount.

## Promotions (1 on the list)

"Mon Fri Dbl Klipdrift & Coke": active from 2026-11-24, no end, condition type `product_set` with a quantity and include and exclude lists, action type `basic_fixed_discount` with a value, channel Register, with a `recurring_promotion` block (occurrence type, start and end time, occurrences). Promotions also carry outlet ids, customer group ids, a promo code flag and a "combinable with coupon" flag.

## Sales

Statuses seen on the first page: CLOSED 190, VOIDED 8, SAVED 2. SAVED is a parked sale (an open tab).

Sale fields: id, outlet_id, register_id, user_id, customer_id, invoice_number, receipt_number, short_code, status, state, note, return_for, return_ids[], created_at, updated_at, sale_date, total_price, total_tax, total_price_incl, total_surcharge, total_loyalty, taxes[] (id, amount), payments[], adjustments[], version.

Line fields: id, product_id, tax_id, quantity, sequence, status, is_return, return_reason, note, price_set, unit_price, unit_tax, unit_cost, unit_discount, price, tax, cost, discount, total_price, total_tax, total_cost, total_discount, tax_components[], promotions[], surcharges[].

## What this changes in the build

- Card is recorded under three tender names (Credit Card, Debit Cards, yoco). All stay manual amount entries.
- Store Credit exists as a tender. Parity row added.
- Sales can be parked (SAVED) and returned (return_for). Parity rows 8 and 10 cover these.
- Prices are held excluding VAT and tax is computed per line. Totals must match Lightspeed's per-line rounding, to be confirmed in P2.
