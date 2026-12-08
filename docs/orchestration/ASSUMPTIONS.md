# Assumptions

Choices made without asking Mike. Newest at the bottom. Each has a date, the choice, the reason and the Lightspeed evidence.

| Date | Choice | Reason and evidence |
|---|---|---|
| 2026-12-07 | Target is Lightspeed Retail (X-Series), store gonzosbar | Base URL in docs/reference/lightspeed-api.md |
| 2026-12-07 | Sales can stay open as tabs before payment | Sales carry created_at (tab opened) and sale_date (paid), up to 8 hours apart |
| 2026-12-07 | Specials are promotions on existing products, never new products | Mike's standing rule for Lightspeed |
| 2026-12-07 | Draught beer is one stock product in litres; serving sizes are composites that deduct litres | Mike's standing rule for Lightspeed |
| 2026-12-07 | VAT is 15 percent standard rate | Confirmed 2026-12-08: default tax "Standard Tax Rate" is 0.15 |
| 2026-12-08 | Prices are stored excluding VAT and tax is computed per line | Live survey: price_excluding_tax populated, price_including_tax null |
| 2026-12-08 | The Lightspeed tax "Standard Rate" with rate -0.15 is not reproduced | Negative rate looks like a setup error; logged as differs when the taxes row is built |
| 2026-12-08 | Next.js is added with the first screen slice, not in the scaffold | Keeps the foundation small and fast to test |
| 2026-12-08 | Vitest pinned to 4.1.12 with legacy-peer-deps | Earlier versions carry open advisories; npm 10.9 fails to resolve the tree otherwise |
