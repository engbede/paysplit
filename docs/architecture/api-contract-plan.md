# Backend API Contract Plan — PaySplit

> **Specification Standard:** OpenAPI 3.1 (**Architecture Approved — Implementation Authorized**, FastAPI + Pydantic v2 schema contract — Ready for Day 1–6 Build)
>
> **Base Path:** `/api/v1`
>
> **Frontend Contract Usage:** All React `src/services/*` modules consume OpenAPI-defined schemas directly using integer-string/`BigInt` helpers.

---

## 1. Global API Conventions & Status Taxonomy

- **Monetary JSON Precision & Numeric Bounds (JavaScript `BigInt` Safety):**
  - PostgreSQL stores single-row monetary values in `BIGINT` (`1 <= amount_kobo <= 922,337,203,685,477` kobo for individual salaries/fixed rules) and multi-row aggregates in `NUMERIC`. Because JavaScript `Number` loses integer precision above `9,007,199,254,740,991` (`2^53 - 1`), **all monetary kobo fields across every request and response use decimal-string integer kobo** (e.g., `"amount_kobo": "5000000"` for `₦50,000.00`; regex `^(0|[1-9][0-9]*)$`).
  - Backend Pydantic schemas parse decimal strings strictly into arbitrary-precision Python `int` and reject floats, scientific notation, negatives, or out-of-range inputs; multi-row totals/KPIs/statements map PostgreSQL `NUMERIC -> int -> str` without 64-bit overflow; frontend JavaScript parses via `BigInt` and integer-string formatters only.
- **Percentages:** Integer `percentage_bps` (`1` to `10000`, where `2500` = `25.00%`).
- **Currency & Timestamps:** Currency is explicitly `"NGN"`; all timestamps are **UTC ISO-8601** (`2026-12-09T10:15:30Z`).
- **Pagination, Filtering & Sorting:** List endpoints accept `page` (`>= 1`, default `1`), `page_size` (`1..100`, default `20`), `sort_by`, `sort_dir` (`asc|desc`), plus domain filters; responses return:
  ```json
  {
    "items": [
      {
        "id": "01941234-5678-7abc-def0-1234567890ab",
        "amount_kobo": "5000000",
        "currency": "NGN",
        "account_number_masked": "******7890",
        "created_at": "2026-12-09T10:15:30Z"
      }
    ],
    "pagination": { "page": 1, "page_size": 20, "total_items": 1, "total_pages": 1 }
  }
  ```
- **Correlation & Error Envelope:** Every response echoes `X-Request-ID`. Errors return:
  ```json
  {
    "error": {
      "code": "KYC_NOT_APPROVED",
      "message": "Complete identity verification before activating a split rule.",
      "request_id": "req_01J...",
      "details": {}
    }
  }
  ```
- **Standard Error Codes & HTTP Statuses:** `400`/`422` (`VALIDATION_ERROR`), `401` (`UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_WEBHOOK_SIGNATURE`, `INVALID_WORKER_SECRET`), `403` (`EMAIL_NOT_VERIFIED`, `KYC_NOT_APPROVED`, `FORBIDDEN_PORTAL`, `FORBIDDEN_ADMIN_TIER`, `STEP_UP_REQUIRED`), `404` (`RESOURCE_NOT_FOUND`), `409` (`DUPLICATE_RESOURCE`, `IDEMPOTENCY_CONFLICT`, `REQUEST_IN_PROGRESS`, `UNCERTAIN_REQUIRES_RECONCILIATION`, `STATE_CONFLICT`), `429` (`RATE_LIMITED`), `501`/`403` (`CAPABILITY_DISABLED`), `502`/`503` (`PROVIDER_UNAVAILABLE`).

### 1.1 Lifecycle Status Taxonomy (Strict Separation)
Clients and services must never conflate aggregate split execution status with individual transfer or conflict statuses:

| Model / Domain Field | Enum Values | Semantics |
| :--- | :--- | :--- |
| **`split_executions.status`** *(Aggregate execution outcome — independent of individual transfer lifecycle)* | `PENDING \| SUCCESSFUL \| PARTIALLY_COMPLETED \| FAILED` | `PENDING` if any item is `PENDING` (even if wallet items already committed as `APPLIED`); `SUCCESSFUL` if zero `PENDING` and all items `APPLIED`; `PARTIALLY_COMPLETED` if zero `PENDING`, at least one `APPLIED`/`PARTIALLY_REVERSED`, and at least one `SKIPPED_INSUFFICIENT_FUNDS`/`FAILED`/`PARTIALLY_REVERSED`/`REVERSED`; `FAILED` if zero `PENDING` and zero items remain `APPLIED`/`PARTIALLY_REVERSED`. Never reverses unrelated `USER_SAVINGS` allocations. |
| **`split_execution_items.status`** *(Per-rule item outcome)* | `APPLIED \| SKIPPED_INSUFFICIENT_FUNDS \| PENDING \| FAILED \| PARTIALLY_REVERSED \| REVERSED` | Wallet rules settle synchronously in Tx 1 (`APPLIED` or `SKIPPED_INSUFFICIENT_FUNDS`). Beneficiary rules record `SKIPPED_INSUFFICIENT_FUNDS` if skipped, `PENDING` while `payout_transfers.status` is `INITIATED\|OTP_REQUIRED\|PENDING\|UNCERTAIN`, `APPLIED` on `SUCCESS`, or `FAILED\|PARTIALLY_REVERSED\|REVERSED` (retained on `RECONCILIATION_CONFLICT`). |
| **`payout_transfers.status`** *(Individual outbound transfer)* | `INITIATED \| OTP_REQUIRED \| PENDING \| UNCERTAIN \| SUCCESS \| PARTIALLY_REVERSED \| REVERSED \| FAILED \| RECONCILIATION_CONFLICT` | Strict monotonic state machine for Paystack external disbursement. `UNCERTAIN` is a distinct persisted transfer status (not an error or alias of `idempotency_records.status = 'UNCERTAIN_PENDING_RECONCILIATION'`) and never renders as failed. |
| **`transactions` feed display status** *(Normalized activity view)* | `HELD_UNCLASSIFIED \| NON_SALARY_CREDIT \| CONFIRMED_SALARY \| REFUNDED \| PENDING \| UNCERTAIN \| SUCCESSFUL \| PARTIALLY_COMPLETED \| FAILED \| PARTIALLY_REVERSED \| REVERSED` | Normalized user-facing display across incoming credits, allocations, payouts, fees, refunds, and reversals. |
| **`reconciliation_conflicts.status`** *(Discrepancy resolution)* | `OPEN \| UNDER_INVESTIGATION \| RESOLVED_PROVIDER_REFUND \| RESOLVED_USER_RECOVERY \| RESOLVED_PLATFORM_WRITEOFF` | Admin workflow tracking `PAYOUT_CONTRADICTION`, `SALARY_CHARGEBACK_SHORTFALL`, or `NON_SALARY_CHARGEBACK_SHORTFALL`. |

---

## 2. Idempotency Contract (`Idempotency-Key`) & Uncertain Provider Handling

Required on `POST /api/v1/allocations/run-now`, `POST /api/v1/wallets/{id}/move-to-salary`, and `POST /api/v1/admin/test-payin`:
1. **Scope & Uniqueness:** Keyed in `idempotency_records` for both authenticated (`UNIQUE (user_id, scope, idempotency_key) WHERE user_id IS NOT NULL`) and anonymous (`UNIQUE (scope, idempotency_key) WHERE user_id IS NULL`) operations with `24h` minimum retention and lifecycle statuses `'IN_PROGRESS' | 'COMPLETED' | 'UNCERTAIN_PENDING_RECONCILIATION' | 'FAILED_BEFORE_DISPATCH'`.
2. **Body Fingerprinting:** Request JSON is canonicalized and hashed (`SHA-256`). Reusing an existing `idempotency_key` with a **different request body** returns **`409 Conflict`** (`IDEMPOTENCY_CONFLICT`).
3. **Replay, Uncertainty & Concurrency Protection:**
   - Completed identical request (`status = 'COMPLETED'`) replays the stored `response_status_code` + `response_body_json` with header `Idempotency-Replayed: true`.
   - Concurrent in-flight request (`status = 'IN_PROGRESS'`) returns **`409 Conflict`** (`REQUEST_IN_PROGRESS`).
   - **`UNCERTAIN` vs. `UNCERTAIN_PENDING_RECONCILIATION` Distinction (Separate Persisted Statuses):**
     - **`idempotency_records.status = 'UNCERTAIN_PENDING_RECONCILIATION'`** is the persisted **idempotency hold status** recorded whenever Tx 1 reserves funds or an external provider call is initiated and an HTTP timeout, connection drop, or ambiguous 5xx occurs (**never** `'FAILED_BEFORE_DISPATCH'`).
     - **`payout_transfers.status = 'UNCERTAIN'`** is the separate persisted **transfer status** (also rendered as `UNCERTAIN` on the normalized `transactions` feed while `split_execution_items.status` remains `PENDING`).
     - **`UNCERTAIN_REQUIRES_RECONCILIATION`** (`409 Conflict`) is the API error code returned when a client replays that `idempotency_key` (with `linked_resource_id`) or submits a retry before verified webhook or `GET /transfer/verify/{reference}` reconciliation finishes *(note: Paystack's server-side `reference` idempotency remains unverified until `OD-01` sandbox testing)*.
   - Only an internal validation or DB failure occurring strictly **before** Tx 1 commit and **before** any provider call records `'FAILED_BEFORE_DISPATCH'`, permitting safe retry.

---

## 3. Canonical Endpoint Inventory & Authorization Matrix

Access levels: `Public`, `Authenticated`, `Email-Verified`, `KYC-Approved`, `Standard-Admin`, `Finance-Admin`, `Webhook-Signed`, `Worker-Signed`. Customer and Admin accounts share `users` storage (`role = 'USER' | 'ADMIN'`) with strictly separated auth/portal routes and JWT `aud` (`paysplit-web` vs `paysplit-admin`). All customer routes enforce `user_id == current_user.id` and reject admin tokens where customer-only.

### 3.1 `identity` (`/api/v1/auth`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `POST /api/v1/auth/register` | `Public` | Req: `{ first_name, last_name, email, password, confirm_password }` -> `201` `{ user_id, email_verified: false }` |
| `POST /api/v1/auth/verify-email` | `Public` | Req: `{ token }` -> `200` `{ email_verified: true }` |
| `POST /api/v1/auth/resend-verification` | `Public` | Req: `{ email }` (rate-limited) -> `202` |
| `POST /api/v1/auth/login` | `Public` (`role='USER'` only) | Req: `{ email, password }` -> `200` `{ access_token, token_type: "bearer", expires_in }` + `HttpOnly` refresh cookie + CSRF token |
| `POST /api/v1/auth/refresh` | `Public` (Refresh Cookie + CSRF) | `200` rotated `{ access_token }` + rotated refresh cookie |
| `POST /api/v1/auth/logout` | `Authenticated` (+ CSRF) | Revokes refresh session -> `204` |
| `POST /api/v1/auth/forgot-password` | `Public` | Req: `{ email }` -> `202` |
| `POST /api/v1/auth/reset-password` | `Public` | Req: `{ token, new_password, confirm_password }` (revokes all sessions) -> `200` |
| `GET /api/v1/auth/me` | `Authenticated` | `{ id, first_name, last_name, email, country_code, phone, email_verified, kyc_status, onboarding_step, expected_salary_day }` |
| `PATCH /api/v1/auth/profile` | `Email-Verified` | Req: `{ first_name?, last_name?, country_code?, phone? }` -> `200` |
| `POST /api/v1/auth/change-password` | `Authenticated` | Req: `{ current_password, new_password, confirm_password }` (revokes sessions) -> `200` |
| `POST /api/v1/auth/close-account` | `Email-Verified` (+ Step-Up Password) | Req: `{ current_password }` (`FR-25`) -> `204` (soft-closes account & revokes sessions; **`409 STATE_CONFLICT`** if any balance `> 0` or any `payout_transfers.status IN ('INITIATED', 'OTP_REQUIRED', 'PENDING', 'UNCERTAIN')`) |

### 3.2 `kyc` (`/api/v1/kyc`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/kyc/status` | `Email-Verified` | `{ kyc_status, onboarding_step, liveness_required, challenge_code_required, next_step, eligible_for_financial_actions }` |
| `POST /api/v1/kyc/submit` | `Email-Verified` | Req: `{ id_type: "BVN"|"NIN"|"PASSPORT"|"NATIONAL_ID", id_number, country_code, consent_accepted: true, international_fields? }` -> `202` *(`NG` BVN/NIN + Liveness primary; lightweight `GH`/`GB`/`US` metadata + liveness accepted `OD-07`; Dojah OTP/liveness verified at `STAGE_1_PROBE_GATE` `OD-06`)* |
| `POST /api/v1/kyc/verify-code` | `Email-Verified` | Req: `{ verification_id, code }` -> `200` *(`STAGE_1_PROBE_GATE` `OD-06`)* |
| `POST /api/v1/kyc/liveness` | `Email-Verified` | Req: `{ verification_id, session_payload }` -> `200` *(`STAGE_1_PROBE_GATE` `OD-06`)* |
| `GET /api/v1/kyc/history` | `Email-Verified` | List `{ id, id_type, id_number_masked, status, liveness_passed, rejection_reason, created_at }` |

### 3.3 `dashboard` & `collections` (`/api/v1/dashboard`, `/api/v1/collections`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/dashboard/summary` | `Email-Verified` | `?period_start=&period_end=` -> `{ virtual_account, salary_clearing_balance_kobo, salary_received_kobo, total_allocated_kobo, total_goal_wallets_balance_kobo, remaining_salary_kobo, next_expected_salary_date, next_expected_split_date, salary_status_label, has_eligible_unallocated_funds, recent_splits, wallets, recent_transactions, onboarding_prompts }` *(all `*_kobo` as decimal strings)* |
| `POST /api/v1/collections/virtual-account` | `KYC-Approved` | Provisions Paystack DVA (`test-bank`) -> `201` `{ id, account_number, account_name, bank_name, status }` *(untested `OD-01`)* |
| `GET /api/v1/collections/virtual-account` | `KYC-Approved` | Returns provisioned DVA details or pending/failed status |
| `GET /api/v1/collections/salary-settings` | `Email-Verified` | `{ expected_salary_day, next_expected_salary_date, next_expected_split_date }` *(month-end clamped, informational only)* |
| `PATCH /api/v1/collections/salary-settings` | `Email-Verified` | Req: `{ expected_salary_day: 1..31 }` -> `200` |
| `GET /api/v1/collections/salary-payments` | `Email-Verified` | Filters: `classification` (`PENDING_CLASSIFICATION\|CONFIRMED_SALARY\|NON_SALARY_CREDIT`), `status`, `from_date`, `to_date` -> paginated list (`*_kobo` strings) |
| `GET /api/v1/collections/salary-payments/{id}` | `Email-Verified` | `{ id, gross_amount_kobo, provider_fee_kobo, net_amount_kobo, unallocated_available_kobo, classification, status, confirmed_at, executions }` |
| `POST /api/v1/collections/salary-payments/{id}/classify` | `KYC-Approved` / `Finance-Admin` *(manual audit/override)* | Req: `{ classification, reason? }` -> `200` *(under `OD-02` `ACCEPTED`, settled DVA inflows auto-promote from `NON_SALARY_HOLD` to `CONFIRMED_SALARY` in same tx; endpoint retained for manual audit/override)* |

### 3.4 `wallets` (`/api/v1/wallets`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/wallets` | `Email-Verified` | Goal wallets only (`wallet_type = 'USER_SAVINGS' AND deleted_at IS NULL`) -> list `{ id, name, category, description, target_amount_kobo, balance_kobo, progress_bps }` |
| `POST /api/v1/wallets` | `Email-Verified` | Req: `{ name, category, target_amount_kobo?, description? }` -> `201` |
| `GET /api/v1/wallets/{id}` | `Email-Verified` | `{ id, name, category, description, available_balance_kobo, target_amount_kobo, progress_bps, total_allocated_kobo, total_moved_back_kobo, pending_unavailable_kobo, linked_rule }` *(embeds **full `linked_rule` object** or `null`)* |
| `PATCH /api/v1/wallets/{id}` | `Email-Verified` | Req: `{ name?, category?, target_amount_kobo?, description? }` -> `200` |
| `DELETE /api/v1/wallets/{id}` | `Email-Verified` | Archives wallet; `409` if `balance_kobo > 0`, pending txs, or active rule exists -> `204` |
| `GET /api/v1/wallets/{id}/activity` | `Email-Verified` | Paginated ledger entries, allocations & `WALLET_TO_SALARY` movements |
| `POST /api/v1/wallets/{id}/move-to-salary` | `KYC-Approved` (`Idempotency-Key`) | Req: `{ amount_kobo }` -> `200` *(`OD-05` `ACCEPTED`: `WALLET_TO_SALARY_MOVEMENT_ENABLED=true`, creates unlinked `wallet_salary_returns` row under Policy B)* |

### 3.5 `beneficiaries` (`/api/v1/beneficiaries`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/beneficiaries/banks` | `Email-Verified` | Supported Nigerian bank codes & names *(`STAGE_1_PROBE_GATE` `OD-01`)* |
| `POST /api/v1/beneficiaries/resolve` | `Email-Verified` | Req: `{ bank_code, account_number }` -> `{ account_name, bank_name }` *(`STAGE_1_PROBE_GATE` `OD-01`)* |
| `GET /api/v1/beneficiaries` | `Email-Verified` | Paginated list `{ id, name, category, bank_name, account_number_masked, account_name, default_narration, linked_rule_id }` |
| `POST /api/v1/beneficiaries` | `Email-Verified` | Req: `{ name, category, bank_code, account_number, default_narration? }` -> `201` *(pre-generates `beneficiaries.id` UUID prior to AES-256-GCM encryption so `AAD = user_id:beneficiary_id` binds on `INSERT`; no pre-KYC Paystack sync)* |
| `GET /api/v1/beneficiaries/{id}` | `Email-Verified` | Detail `{ id, name, category, bank_name, account_number_masked, account_name, default_narration, linked_rule, recent_transfers, created_at }` *(embeds **full `linked_rule` object** or `null`)* |
| `GET /api/v1/beneficiaries/{id}/transfers` | `Email-Verified` | Canonical paginated transfer history for beneficiary (`id`, `amount_kobo`, `status`, `created_at`, `receipt_available`) |
| `PATCH /api/v1/beneficiaries/{id}` | `Email-Verified` | Revalidates bank/account if changed -> `200` |
| `DELETE /api/v1/beneficiaries/{id}` | `Email-Verified` | Soft-deletes beneficiary preserving history -> `204` |

### 3.6 `rules` & `allocation` (`/api/v1/rules`, `/api/v1/allocations`)
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/rules` | `Email-Verified` | `?status=ALL|ACTIVE|PAUSED|DRAFT` (`ORDER BY priority ASC, created_at ASC, id ASC`) -> `{ id, name, target_type, destination_id, allocation_type, fixed_amount_kobo, percentage_bps, priority, status, effective_operational_status, blocked_reason }` |
| `POST /api/v1/rules` | `Email-Verified` | Creates `DRAFT` rule (`priority` `1..10`, 1 rule per destination) -> `201` |
| `GET /api/v1/rules/{id}` | `Email-Verified` | Rule config + execution history |
| `POST /api/v1/rules/{id}/confirm` | `KYC-Approved` | Activates `DRAFT -> ACTIVE` (syncs Paystack recipient if beneficiary rule) -> `200` |
| `PATCH /api/v1/rules/{id}` | `Email-Verified` | Edit rule fields -> `200` |
| `POST /api/v1/rules/{id}/pause` | `Email-Verified` | `ACTIVE -> PAUSED` -> `200` |
| `POST /api/v1/rules/{id}/resume` | `KYC-Approved` | `PAUSED -> ACTIVE` -> `200` |
| `DELETE /api/v1/rules/{id}` | `Email-Verified` | Soft-archive preserving history -> `204` |
| `POST /api/v1/allocations/run-now/preview` | `KYC-Approved` | Req: `{ salary_payment_id?, wallet_salary_return_id? }` *(`OD-03`/`OD-04` Option A `ACCEPTED`: targets single source, defaulting to oldest unallocated `CONFIRMED_SALARY`; `%` base = source `net_amount_kobo` / `amount_kobo`)* -> Read-only preview `{ source_id, source_type, available_kobo, items: [...], remaining_kobo, disclaimer: "Preview only; revalidated on confirm" }` *(reserves 0 funds)* |
| `POST /api/v1/allocations/run-now` | `KYC-Approved` (`Idempotency-Key`) | Req: `{ salary_payment_id?, wallet_salary_return_id? }` *(`OD-03`/`OD-04` Option A `ACCEPTED`)* -> Locks applicable `1..12` subset & revalidates source balance, active rules, KYC -> `201` `SplitExecution` (`PENDING \| SUCCESSFUL \| PARTIALLY_COMPLETED \| FAILED`) + triggers immediate async outbox drain |
| `GET /api/v1/allocations/executions` | `Email-Verified` | Paginated execution history (`AUTOMATIC \| MANUAL`, totals, `status` from `split_executions.status`) |
| `GET /api/v1/allocations/executions/{id}` | `Email-Verified` | Full breakdown (snapshotted rule/destination names, `split_execution_items.status`, `split_execution_funding_sources`, linked `payout_transfers`, reversal events) |

### 3.7 `transactions`, `payouts`, `notifications` & Statements
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `GET /api/v1/transactions` | `Email-Verified` | Filters: `type`, `status` (normalized display status), `wallet_id`, `beneficiary_id`, `from_date`, `to_date`, `q` -> paginated list (masked accounts, decimal-string kobo) |
| `GET /api/v1/transactions/{id}` | `Email-Verified` | Canonical detail view (`reference`, `type`, `amount_kobo`, `fee_kobo`, `status`, `source`, `destination`, `provider_reference`, `failure_reason`, `reversal_events`, `collection_refund_events`) |
| `GET /api/v1/transactions/{id}/receipt` | `Email-Verified` | Downloadable/structured receipt for completed transactions (`409` if `PENDING`/`UNCERTAIN`/`FAILED`) |
| `GET /api/v1/transactions/statements/export` | `Email-Verified` | `?format=csv\|pdf&preset=last_30_days\|current_month\|previous_month\|custom&from_date=&to_date=&type=&status=` (max `366 days` / `10,000` rows; CSV neutralizes `=+-@\t\r` formula prefixes; PDF via pure-Python **`fpdf2`** `< 15 MB` RAM `OD-09` `ACCEPTED`; masked PII) |
| `GET /api/v1/payouts/{id}` | `Email-Verified` | Transfer status (`payout_transfers.status`), `total_reversed_kobo`, `idempotency_reference`, `reversal_events` |
| `GET /api/v1/notifications` | `Authenticated` | Paginated in-app notifications |
| `POST /api/v1/notifications/{id}/read` | `Authenticated` | Marks notification read -> `200` |
| `GET /api/v1/settings/notifications` & `PATCH /api/v1/settings/notifications` | `Authenticated` | View/update optional email/in-app preferences (mandatory security/compliance notices cannot be disabled) |

### 3.8 `webhooks`, `reconciliation`, `administration` & Worker Endpoints
| Method & Path | Access | Request / Response Contract |
| :--- | :--- | :--- |
| `POST /api/v1/webhooks/paystack` | `Webhook-Signed` | Canonical Paystack webhook route (`x-paystack-signature` HMAC-SHA512 over raw bytes) -> `200` (`IGNORED_DUPLICATE` on replay; `401` on invalid signature) |
| `POST /api/v1/reconciliation/run` | `Finance-Admin` | Reconciles `PENDING`/`UNCERTAIN` payouts older than threshold via Paystack verify -> `200` `{ checked, settled, reversed, conflicts_opened }` |
| `GET /api/v1/reconciliation/conflicts` | `Standard-Admin` | Paginated open/resolved `reconciliation_conflicts` (`PAYOUT_CONTRADICTION \| SALARY_CHARGEBACK_SHORTFALL \| NON_SALARY_CHARGEBACK_SHORTFALL`) |
| `POST /api/v1/reconciliation/conflicts/{id}/resolve` | `Finance-Admin` (+ Step-Up Password) | Req: `{ resolution_type, notes, current_password }` -> `200` `{ conflict_status, resolution_journal_id }` |
| `GET /api/v1/admin/outbox` | `Standard-Admin` | Inspect `PENDING \| PROCESSING \| DEAD_LETTER \| COMPLETED` outbox jobs, attempt counts & errors |
| `POST /api/v1/admin/outbox/{id}/replay` | `Finance-Admin` (financial/webhook) / `Standard-Admin`+ (email) | Replays `DEAD_LETTER -> PENDING`, preserves `external_idempotency_key`, writes `audit_logs` -> `200` |
| `POST /api/v1/internal/worker/drain` | `Worker-Signed` (`WORKER_CRON_SECRET`) | Internal scheduler endpoint claiming `outbox_jobs` (`FOR UPDATE SKIP LOCKED`), triggering due reconciliation/monthly summary checks (paired with immediate async in-process outbox drain on commit; **`STAGE_1_PROBE_GATE` `OD-12`**) -> `200` |
| `POST /api/v1/admin/auth/login` | `Public` (`role='ADMIN'` only) | Admin login -> JWT (`aud: "paysplit-admin"`) + `HttpOnly` refresh cookie + CSRF |
| `POST /api/v1/admin/auth/refresh`, `POST /api/v1/admin/auth/logout` | `Public` / `Standard-Admin` (+ CSRF) | Rotate/revoke admin refresh session (`role='ADMIN'` verified in DB) |
| `POST /api/v1/admin/auth/forgot-password`, `POST /api/v1/admin/auth/reset-password` | `Public` | Admin password reset (revokes all active sessions) |
| `GET /api/v1/admin/overview` | `Standard-Admin` | `{ total_users, verified_users, unverified_users, total_confirmed_salary_kobo }` *(confirmed salaries only; string kobo)* |
| `GET /api/v1/admin/users` & `GET /api/v1/admin/users/{id}` | `Standard-Admin` | Search users; view profile, KYC status, DVA, pay-in eligibility |
| `GET /api/v1/admin/users/{id}/destinations` | `Standard-Admin` | Canonical inspection of user's Wallets, masked Beneficiaries & split rules |
| `GET /api/v1/admin/salary-payments` | `Standard-Admin` | Platform-wide salary filters (`user_id`, `classification`, `status`, `from_date`, `to_date`) |
| `GET /api/v1/admin/split-executions` | `Standard-Admin` | Platform-wide split execution inspection |
| `GET /api/v1/admin/test-payins/preview/{user_id}` | `Finance-Admin` | Review verified user's DVA & active rules (`409` if not KYC `APPROVED` + active DVA) |
| `POST /api/v1/admin/test-payin` | `Finance-Admin` (`Idempotency-Key`) | Req: `{ user_id, amount_kobo }` *(`STAGE_1_PROBE_GATE` `OD-08`; never returns `CONFIRMED` without provider webhook)* |
| `GET /api/v1/admin/test-payins` & `GET /api/v1/admin/test-payins/{id}` | `Standard-Admin` | History & detail of admin-initiated test runs |
| `PATCH /api/v1/admin/settings/profile` & `POST /api/v1/admin/settings/change-password` | `Standard-Admin` | Update admin `first_name`, `last_name`, `phone`, password (writes `audit_logs`) |
| `GET /api/v1/admin/audit-logs` | `Standard-Admin` | Searchable immutable `audit_logs` |
