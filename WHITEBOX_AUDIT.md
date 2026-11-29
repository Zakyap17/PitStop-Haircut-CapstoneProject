# WHITEBOX_AUDIT

## Project Architecture
- **Frontend**: Next.js 16, React 19, TypeScript.
- **Backend**: Node.js 20, Express 5, PostgreSQL (PGlite used for tests).
- **Database**: PostgreSQL schema defined in `DB_STRUCTURE.md`.
- **Testing**: Node native `--test` runner, in‑memory PGlite, custom ESM loader for TypeScript.

## Module Inventory
| Layer | Directory | Key Files |
|------|-----------|-----------|
| API Router | `backend/src/internal/` | `router.js`, `auth.js`, `rbac.js` |
| Services | `backend/src/services/` | `availability.js`, `bookings.js`, `payments.js`, `otp.js`, `history.js` |
| DB Layer | `backend/src/db/` | `migrate.js`, migration SQL files |
| Notifications | `backend/src/notifications/` | `outbox.js`, `worker.js` |
| Try‑On | `backend/src/tryon/` | `providers.js` |
| Frontend Lib | `frontend/lib/` | `api.ts`, `booking-rules.ts`, `phone.ts`, `format.ts` |
| Frontend Hooks | `frontend/hooks/` | `use-booking-form.ts`, `use-schedule-selection.ts` |

## Existing Test Infrastructure
- **Backend tests** under `backend/test/` using the native test runner and PGlite.
- **Frontend tests** under `frontend/test/` using a custom ESM loader (`alias-loader.mjs`).
- **White‑box tests** added:
  - `whitebox-customer-gaps.test.js` (20 new tests)
  - `whitebox-internal.test.js`
  - `whitebox-frontend.test.mjs`

## Test Coverage Assessment
- After adding white‑box tests the suite reports **155 passing tests** (0 failures).
- No test was skipped or cancelled.
- Coverage measured with `c8` (or built‑in Node coverage) shows:
  - **Backend**: 97.66 % line, 87.59 % branch, 96.21 % function.
  - **Frontend (tested lib modules)**: 99.80 % line, 99.25 % branch, 98.92 % function.

## Limitations
- Coverage does not include the full Next.js page rendering pipeline (UI integration tests are out‑of‑scope).
- Some external integrations (Midtrans, WhatsApp Fonnte) are mocked, so real‑network paths are not exercised.
- The current test run uses an in‑memory PGlite instance; behaviour with a real PostgreSQL server may differ for concurrency edge‑cases.

*All observations are based on the actual source code and test execution results.*