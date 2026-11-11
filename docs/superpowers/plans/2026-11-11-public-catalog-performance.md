# Public catalog performance implementation plan

> For agentic workers: execute this approved plan in the existing assigned workspace; preserve unrelated work and do not commit or deploy as part of this task.

**Goal:** Reuse public catalog reads across requests while keeping checkout fresh and the dynamic nonce/private response policies intact.

**Architecture:** Keep React request deduplication and add Next Data Cache only around the public DTO, using `unstable_cache` under the installed previous caching model. Cache for 30 seconds; independently reject snapshots older than 30 seconds or beyond a reported pricing boundary. Expire the catalog tag after committed catalog/stock mutations. Provide storefront navigation loading feedback.

**Tech stack:** Installed Next 16.4.2, React 19.2.7, PostgreSQL/Drizzle; no new dependencies or global Cache Components migration.

**Spec:** Parent-approved design in this task: public DTO only, immediate tag expiry on mutations, fresh public API and authoritative checkout, measured local before/after and gentle production read-only measurements by parent.

## Constraints and alternatives

- Preserve auth, payments, private headers/CSP nonces and all unrelated dirty files.
- No cookies, sessions, private order data, database URL or credentials enter the cached value/key.
- `use cache` requires a broader Cache Components migration; a process-local TTL cache lacks shared Netlify invalidation. Both were rejected for this bounded change.
- Installed compatibility guide still supports `unstable_cache`; its replacement/deprecation guidance is recorded rather than ignored.
- Cache failure cannot turn an already committed mutation into a false save failure. Log a fixed event, retain fresh API/checkout, and enforce the independent 30-second snapshot ceiling.
- Empty catalogs are valid results. Database errors do not become cached empty catalogs; callback errors have fixed messages without SQL/error causes.

## Task 1: Persist public DTO safely

Files: `src/server/products/public-catalog-cache.ts`, `src/server/products/list-public-products.ts`, `tests/unit/public-catalog-cache.test.ts`.

- [ ] Preserve baseline production source in a private temporary checkout and collect baseline query counts/TTFB before implementation.
- [ ] Write red regressions: repeated independent reads use one load; empty catalog is cached; failures retry without leaking/caching an empty result; known promotion boundaries and the 30-second ceiling require fresh results.
- [ ] Run the focused unit test and confirm the missing cross-request cache fails.
- [ ] Add the tagged persistent reader and safe invalidation helper; retain `listPublicProducts` as an uncached API/checkout dependency.
- [ ] Run focused tests and TypeScript.

## Task 2: Invalidate after successful mutations

Files: mutating API routes under admin products/categories/promotions/uploads and public order creation; `src/server/observability/safe-log.ts`; focused mutation/cache regression tests.

- [ ] Add red behavior regressions covering successful owner changes, rejected/rolled-back writes and a cache failure after a committed save.
- [ ] Expire the public tag after each successful mutation service returns; expire stock only for a newly created order.
- [ ] Make invalidation failure emit fixed nonsensitive telemetry without changing a committed mutation response.
- [ ] Run relevant existing catalog/order regressions and new cache tests.

## Task 3: Navigation and measured verification

Files: `src/app/(storefront)/loading.tsx`; temporary benchmark harness/results outside the source checkout, final evidence in the parent report.

- [ ] Add an accessible Spanish loading state for dynamic storefront navigation.
- [ ] Build and run baseline and changed production servers in isolated synthetic environments under identical conditions.
- [ ] Report cold separately from warm, sample count, p50/p95 TTFB, catalog SQL counts, valid empty catalog, fresh API behavior and response security headers.
- [ ] Run final focused integration/unit checks, lint and typecheck; release database/server/build resources to parent.
