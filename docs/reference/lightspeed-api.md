# Lightspeed /api/2.0 — what Gonzo's login can read

Surveyed 2026-09-22 with `python -m tools.api_probe` (read-only; figures
masked, personal data as field names only). Re-run it before building on any
endpoint — Lightspeed can change this without notice.

## How access works

**Since 2026-11-06** (plan upgraded, ADR-001) the feed is read with a personal
token: `Authorization: Bearer <LS_PERSONAL_TOKEN>`, in
`src/services/lightspeed_api.py`. Every endpoint below answered the same with
the token as with the web login (survey re-run 2026-11-06: same 200s, same two
404s). Before that, the reads went through a signed-in browser session, because
personal tokens needed a higher plan (checked 2026-09-19).

- Base: `https://gonzosbar.retail.lightspeed.app/api/2.0/<endpoint>`
- Lists page by version: `?page_size=200&after=<version>`; each response gives
  `version.max`, the `after` for the next page. An empty page is the end.
- Single records: `/api/2.0/<endpoint>/<id>`.
- Timestamps are ISO 8601 with offset, mostly UTC. The store's time zone is
  `Africa/Johannesburg` (from `retailer`) — convert before assigning a bar day.
- **Risk:** Lightspeed's newest published API is the dated version (2026-10);
  `/api/2.0` may be retired some day. If it is, or the token is revoked, every
  read fails (non-200). The code must refuse loudly in that case, never report
  zero. Moving to the dated version is ADR-001's Option B.

## What is there

| Endpoint | Holds | Used | Notes |
|---|---|---|---|
| `consignments` | Purchase orders (`SUPPLIER`), stock counts (`STOCKTAKE`) | **Yes** — received POs, completed counts | 891 records: 154 received POs; counts: 682 `STOCKTAKE_COMPLETE`, 35 `STOCKTAKE_IN_PROGRESS_PROCESSED`, 10 `CANCELLED` (2026-09-22). A count's `received_at` is when it was completed |
| `consignments/<id>/products` | Lines of a PO or count: product id, count, received, cost, status | **Yes** — PO and count lines | `product_sku` is **blank on every line** — look SKUs up from `products`. On a count, `count` = expected, `received` = counted (blank = not counted) |
| `products` | SKU, name, supply price, active, `is_composite`, `has_inventory`, category, brand, tags | **Yes** — SKU lookup | 350 products, 44 combos. `packaging` is empty on all; a combo's recipe is `composite_bom` ({bottle id: quantity}), **only on the single-product read** `products/<id>` |
| `suppliers` | Name, contact block (mostly empty) | **Yes** — names | 14 suppliers |
| `search?type=sales&date_from=&date_to=` | Sales by `sale_date` (UTC), with line items and payments | **Yes** — sold stock | Pages by `offset` (cursor ignored); gives `total_count`. `sale_date` = paid and closed; `created_at` = tab opened (up to 8 h earlier). Statuses seen: `CLOSED`, `VOIDED`; line statuses `CONFIRMED`, `VOIDED`. Negative quantities = returns and corrections |
| `sales` | Every sale, paged by version: status, time, register, staff `user_id`, customer, line items, payments | No | Voids, refunds, discounts per staff member and shift; could feed the monthly journal |
| `inventory` | Live stock level and average cost per product per outlet | **Yes** — snapshots | **Now only**: a `date` parameter is ignored. 342 records, 1 outlet. Combos have a level too (how many could be made), not shelf stock |
| `registers` | Open/closed, open time, receipt settings | No | Shows a register left open |
| `promotions` | Rules, dates, discount type | No | Explains happy-hour pricing |
| `payment_types`, `taxes`, `product_types`, `brands`, `tags`, `price_books`, `customer_groups`, `outlets` | Reference lists | No | Names and mappings |
| `users` | Staff: name, email, roles, permissions, targets | No | **Personal data** — needed only to name staff in void/refund reports |
| `customers` | Names, contacts, date of birth, balances | No | **Personal data** — no current use |
| `gift_cards`, `store_credits`, `fulfillments` | — | No | Empty at Gonzo's |
| `register_closures`, `audit_events` | — | No | **404** with this login. Closures still come from `lightspeed-closures` |

## Candidate next extractions

1. ~~Stock counts~~ — built 2026-09-22, in the nightly stock period.
2. **Voids and refunds** — from `sales` status and line items, by staff member
   and hour. Needs a decision about showing staff names (`users`).
3. ~~Composite products~~ — built 2026-09-22: combo sales are broken into
   bottles by `composite_bom`.
