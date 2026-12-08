# Parity matrix: Lightspeed Retail (X-Series) at Gonzo's

Status: not started, built, verified, differs. Verified means the same inputs gave the same result in both systems, checked by an agent that did not build it. Add rows as Lightspeed functions are discovered.

| # | Lightspeed function | Lightspeed source | Status | Evidence |
|---|---|---|---|---|
| 1 | Outlet and registers (open, closed, receipt settings) | outlets, registers | not started | |
| 2 | Users, roles and permissions | users | not started | |
| 3 | Products: SKU, name, supply price, active, brand, type, tags | products, brands, product_types, tags | not started | Only this so far: an inactive product cannot be sold (database rule, run 15; Lightspeed help page, docs/reference/2026-12-08-inactive-products.md) |
| 4 | Composite products with a bill of materials | products/<id> composite_bom | not started | |
| 5 | Taxes | taxes | built | Table and per-line rate; import from Lightspeed pending |
| 6 | Price books | price_books | not started | |
| 7 | Promotions (happy hour, weekday specials) | promotions | not started | |
| 8 | Sale: open tab, lines, discounts, close | sales | built in part | Close with lines and unit discounts built and tested; open tabs not built |
| 8a | Sale arithmetic: ex-VAT price, line tax, totals, amount due | sales, line_items | built | 20 live figures reproduced in tests/parity/sale_arithmetic.test.ts; independently verified 2026-12-08: 3,029 sales against a separate reference, 0 mismatches |
| 9 | Payment types and split payment | payment_types, sale payments | built | tests/sale_record.db.test.ts; import from Lightspeed pending |
| 9a | Settling: split tender, change as negative Cash, refunds | sale payments | built | Live multi-payment figures reproduced; settling independently checked 2026-12-08 (review 4): 6,000 random sales and returns against a separate reference, 0 mismatches. Not verified against Lightspeed by an independent agent |
| 10 | Voids, returns and corrections (negative quantities) | sales statuses | built in part | Returns built with limits against the original sale; voids not built (the database audits a void and refuses totals on it since run 15); a retired product can still be returned; Lightspeed's own return limit to be confirmed |
| 11 | Receipts and reprints | registers receipt settings | not started | |
| 12 | Register closure and cash up | register closures (back office) | not started | |
| 13 | Cash movements and payouts from the float | back office | not started | |
| 14 | Inventory level and average cost per product | inventory | not started | |
| 15 | Suppliers | suppliers | not started | |
| 16 | Purchase orders and receiving | consignments type SUPPLIER | not started | |
| 17 | Stock counts | consignments type STOCKTAKE | not started | |
| 18 | Stock valuation report | back office reports | not started | |
| 19 | Sales reports by product, type, day and month | back office reports | not started | |
| 20 | Customers and customer groups | customers, customer_groups | not started | |
| 21 | Sales search by date | search?type=sales | not started | |
| 22 | Store Credit tender | payment_types type 121 | not started | |
| 23 | Parked sales (status SAVED) and retrieval | sales status | not started | |
| 24 | Register settings: note on save, receipt options, invoice sequence, quick keys | registers | not started | |
| 25 | Quick key button layout | registers button_layout_id | not started | |
| 26 | Product codes (barcodes) and packaging (made_from, breaks_into) | products | not started | |
| 27 | Reorder point and reorder amount | inventory | not started | |
