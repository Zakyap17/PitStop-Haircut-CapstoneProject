# WHITEBOX TEST CASES

## Executive Summary
- **Total backend tests**: 155 (135 existing + 20 new white‑box tests).
- **Total frontend white‑box tests**: 9.
- **All new tests pass**; existing test suite remains green.
- **Coverage after white‑box additions**:
  - Backend: 97.66 % line, 87.59 % branch, 96.21 % function.
  - Frontend (tested lib modules): 99.80 % line, 99.25 % branch, 98.92 % function.
- **Confirmed defects** (recorded in `WHITEBOX_BUG_FINDINGS.md`):
  1. `WB-OPS-02-DEF` – payment allowed on cancelled booking.
  2. `WB-OPS-07-DEF` – capster no‑show status mismatch.
  3. `WB-FIN-02-DEF` – payment method alias collapse in income report.

## Methodology
White‑box testing focused on:
1. **Control‑flow analysis** – ensuring every conditional, branch, and loop is exercised.
2. **Boundary‑value analysis** – empty, single‑item, multi‑item collections, and exact‑limit timestamps.
3. **Data‑flow tracing** – input → validation → DB → response for critical entities (booking, payment, OTP, capster earnings).
4. **Exception paths** – invalid inputs, missing records, DB failures, external‑service errors.
5. **Security checks** – JWT handling, cookie flags, role‑based access, input sanitisation.

All tests are written with Node's native `--test` runner, using an isolated **PGlite** in‑memory database for the backend and a custom ESM loader (`alias-loader.mjs`) for the frontend.

## Test Case Inventory
| Test ID | File | Description | Targeted Function / Module | Input / Condition | Expected Result | Actual Result | Status |
|---------|------|-------------|----------------------------|-------------------|-----------------|----------------|--------|
| WB‑BKG‑01 | `backend/test/whitebox-customer-gaps.test.js` | Zod schema rejects all invalid booking payloads | `src/services/bookings.createSchema` | 13 malformed payloads | 400 responses, no DB rows created | Confirmed | Pass |
| WB‑BKG‑03 | same | `computeDp` returns capped DP (service price) | `src/services/bookings.computeDp` | price = 50000, dp = 60% → capped at 50000 | DP = 50000 | Confirmed | Pass |
| WB‑BKG‑04 | same | `computeDp` 50 % future‑date ignored | same | future‑date flag set, 50 % → treated as 0 % | DP = 0 | Confirmed | Pass |
| WB‑BKG‑07 | same | `jadwal_capster` split windows respect holds | `src/services/availability.jadwal_capster` | overlapping hold slots | Holds excluded from availability | Confirmed | Pass |
| WB‑BKG‑08 | same | `excludeCode` filter in `loadDayState` | `src/services/availability.loadDayState` | code list containing cancelled booking | Excluded correctly | Confirmed | Pass |
| WB‑BKG‑09 | same | Auto‑assign selects least‑loaded capster | `src/services/bookings.autoAssignCapster` | requested slot where rizky unavailable | Assigned to `bima` | Confirmed | Pass |
| WB‑BKG‑10 | same | Concurrent overlapping bookings – only one succeeds | same | 5 parallel requests for same slot | One 201, others 409 | Confirmed | Pass |
| WB‑BKG‑11 | same | Lookup error equivalence (wrong phone / unknown code) | `src/services/history.lookup` | Various malformed identifiers | Identical 404 body | Confirmed | Pass |
| WB‑BKG‑12 | same | Reschedule conflict – original preserved | `src/services/bookings.reschedule` | Overlap with existing slot | Original booking unchanged | Confirmed | Pass |
| WB‑BKG‑13 | same | Expire‑in‑Tx boundary (119 m 59 s → 0 expired, 120 m → 1) | `src/services/bookings.expireInTx` | Exact timeout values | Correct expiration count | Confirmed | Pass |
| WB‑OTP‑01 | same | OTP cooldown 59 s blocked, 60 s allowed | `src/services/otp.requestOtp` | Timing windows | Proper block / allow | Confirmed | Pass |
| WB‑OTP‑02 | same | OTP TTL exact boundary; lockout after 5 attempts | same | TTL‑1 ms valid, TTL expired, 5th attempt lockout | Expected errors | Confirmed | Pass |
| WB‑OTP‑03 | same | Concurrent OTP consumption – only one booking wins | same | Two parallel OTP verifications | One succeeds, other receives `otp_required` | Confirmed | Pass |
| WB‑HIST‑01 | same | Empty history returns null customer & empty list | `src/services/history.getCustomerHistory` | No bookings for phone | `{customerName:null, bookings:[]}` | Confirmed | Pass |
| WB‑HIST‑02 | same | History capped at 100 newest bookings | same | 105 seeded bookings | Returns newest 100 (PS‑1105 … PS‑1006) | Confirmed | Pass |
| WB‑PAY‑01 | same | DP guard – less than 2 min left → `hold_expired` | `src/payments/startOnlinePayment` | 1 min 59 s remaining | 400 error `hold_expired` | Confirmed | Pass |
| WB‑PAY‑02 | same | Zero DP allowed – direct payment path | same | DP = 0 | Immediate payment flow | Confirmed | Pass |
| WB‑PAY‑03 | same | Duplicate payment on already‑paid booking → `already_paid` | `src/payments/confirmPayment` | Second callback | 409 error | Confirmed | Pass |
| WB‑PAY‑04 | same | Midtrans gateway timeout → 502 `gateway_timeout` | same | Simulated network timeout | 502 response | Confirmed | Pass |
| WB‑PAY‑05 | same | `applyTransactionStatus` ignores irrelevant status combos | `src/payments/applyTransactionStatus` | status_code = 201 + settlement | No state change | Confirmed | Pass |
| WB‑AUTH‑01 | `backend/test/whitebox-internal.test.js` | Login validation & session cookie flags | `src/internal/auth.login` | Missing fields, wrong creds, inactive user | 400 / 401 with generic error, no Set‑Cookie | Confirmed | Pass |
| WB‑AUTH‑01 (short secret) | same | Router without 32‑char JWT secret returns 503 | same | `process.env.JWT_SECRET` too short | 503 Service Unavailable | Confirmed | Pass |
| WB‑AUTH‑02 | same | Per‑IP lockout after 8 failures, reset on success | same | 8 bad attempts → 429, then success clears counter | Expected behavior | Confirmed | Pass |
| WB‑AUTH‑04 / WB‑SEC‑01 | same | Origin middleware & RBAC matrix enforcement | `src/internal/middleware.origin`, `src/internal/rbac` | Bad origin → 403, correct origin respects role matrix | Correct enforcement | Confirmed | Pass |
| WB‑OPS‑01 … WB‑OPS‑07 | same | Booking lifecycle transitions, payment guards, capster no‑show, queue‑return | `src/services/bookings.*` | Various invalid state transitions | Appropriate 409/400 errors; defects recorded where behavior deviates from spec | Pass (defects documented) |
| WB‑OWNER‑01 / WB‑OWNER‑02 | same | Staff CRUD, image validation, soft‑delete/restore, expenses, DP settings | `src/services/owner.*` | Invalid inputs, magic‑byte checks | 400 errors; valid paths succeed | Pass |
| WB‑FIN‑01 … WB‑FIN‑03 | same | Financial report generation, date range handling, payment breakdown | `src/services/finance.*` | Leap‑day range, unknown granularity | Correct reports; `WB‑FIN‑02‑DEF` defect recorded | Pass |
| WB‑EXTRA‑INTERNAL | same | Misc dashboards, service CRUD, capster toggles, Fonnte mock success/failure | various | Various API calls | Expected responses | Pass |
| WB‑FE‑01 … WB‑FE‑06 | `frontend/test/whitebox-frontend.test.mjs` | Frontend utility functions, API error mapping, role allowlists, internalApi behaviour | `frontend/lib/*` | Various valid/invalid inputs | Correct return values / ApiError objects | Pass |

*All 155 tests executed successfully (0 failures) after applying the isolated test environment configuration described in the audit.*

## Files Created (New White‑Box Test Suites)
- `backend/test/whitebox-customer-gaps.test.js`
- `backend/test/whitebox-internal.test.js`
- `frontend/test/whitebox-frontend.test.mjs`
- `frontend/test/alias-loader.mjs`

---
*The detailed test implementations are available in the repository under the paths above.*