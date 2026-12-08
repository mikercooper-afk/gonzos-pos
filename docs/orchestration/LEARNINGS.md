# Learnings

Dated entries, newest at the bottom.

## 2026-12-08

- Reading `/api/2.0` through the signed-in browser works for reference when no token is set. Fetch in the page, write a compact text summary, then read the page text. Returning JSON straight from the script is cut off at about 1,000 characters.
- `npm install` of Vitest 3 reports critical advisories in tinypool; Vitest 4.1.12 is clean. npm 10.9 fails to resolve it without legacy-peer-deps, so `.npmrc` sets it.
- The Lightspeed `products` list never includes `composite_bom`; read each composite by id.
