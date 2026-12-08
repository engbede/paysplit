# Security & Financial Risk Design — PaySplit

> **Scope:** Sandbox / Test Mode MVP  
> **Note:** Not production-ready. Sandbox keys (`sk_test_*`) and test data only.

---

## 1. Authentication & Session Controls

- **Password Hashing:** `Argon2id` (via `argon2-cffi` / `pwdlib`), rejecting weak/short passwords at schema validation.
- **Token Model:**
  - Short-lived signed **JWT Access Token** (`15 min`, `HS256` with 256-bit secret in env).
  - **Opaque Refresh Token** (`7 days`) stored as a **SHA-256 hash** in `refresh_sessions` with single-use rotation and explicit revocation on logout/password reset.
- **Email Verification:** Mandatory before KYC submission and any financial setup. Tokens are cryptographically random (`secrets.token_urlsafe(32)`), stored hashed in `email_verification_tokens`, single-use, and expire after 30 minutes.
- **Rate Limiting:** Per-IP and per-account rate limits on `/auth/login`, `/auth/register`, `/auth/verify-email`, and `/kyc/submit` (in-memory/DB sliding window for MVP; Redis post-MVP).

---

## 2. Backend-Enforced KYC & Financial Eligibility Gate

- Frontend UI hiding is never treated as security.
- A dedicated FastAPI dependency (`require_eligible_user`) verifies on every sensitive route:
  1. `user.is_active == True`
  2. `user.email_verified == True`
  3. `user.kyc_status == 'VERIFIED'`
- Protected operations include:
  - Creating/viewing a Dedicated Virtual Account (DVA)
  - Adding beneficiaries
  - Creating/activating allocation rules
  - Executing or triggering salary splits and payouts
- If an unverified user receives a test inflow before verification (edge case), funds remain held/unallocated and split execution is blocked until KYC eligibility passes.

---

## 3. Authorization & IDOR Prevention

- **Strict Ownership Scoping:** Every query for `wallets`, `beneficiaries`, `allocation_rules`, `salary_payments`, `split_executions`, `payout_transfers`, and `ledger_entries` filters by `user_id == current_user.id`.
- **Cross-Reference Validation:** When creating an `allocation_rule`, backend verifies that `target_wallet_id` or `target_beneficiary_id` belongs to `current_user.id` and is active.
- **RBAC:** Administrative endpoints (e.g., manual pending reconciliation trigger, system-wide audit log inspection) require `current_user.role == 'ADMIN'` and write an entry to `audit_logs`.

---

## 4. Webhook & External Callback Integrity

- **Signature Verification:**
  - Paystack webhooks (`POST /api/v1/webhooks/paystack`) must verify `x-paystack-signature` against the **exact raw request body bytes** using `HMAC-SHA512` with `PAYSTACK_SECRET_KEY` and `hmac.compare_digest`.
  - Requests missing or failing signature verification are logged in `webhook_events` (`REJECTED_INVALID_SIG`) and rejected with HTTP `401`/`403` without mutating any financial state.
- **Sandbox Key Guardrail:** On startup, if `SANDBOX_MODE=true` and `PAYSTACK_SECRET_KEY` begins with `sk_live_`, the application **refuses to boot** (fail-closed safety guard against accidental live money execution).
- **Replay & Out-of-Order Protection:**
  - `webhook_events` deduplicates by `UNIQUE (provider, provider_event_key)`.
  - Transfer webhooks use `SELECT ... FOR UPDATE` on `payout_transfers` and enforce monotonic state transitions.

---

## 5. Concurrency & Race-Condition Protections

| Financial Risk | Attack / Failure Scenario | Mitigation |
| :--- | :--- | :--- |
| Double salary credit | Two identical `charge.success` webhooks arrive simultaneously | `webhook_events` unique constraint + `salary_payments` `UNIQUE (provider, provider_reference)` |
| Double split execution | Retry or concurrent trigger runs split twice on one salary | `split_executions.salary_payment_id UNIQUE` + `SELECT ... FOR UPDATE` on `salary_payments` |
| Negative wallet balance / double spend | Concurrent split and manual withdrawal exceed balance | `SELECT ... FOR UPDATE` on `wallets` + PostgreSQL `CHECK (balance_kobo >= 0)` |
| Duplicate external transfer | Timeout triggers retry of `POST /transfer` | `payout_transfers.idempotency_reference UNIQUE` sent as Paystack `reference` |
| Double reversal credit | Both webhook and reconciliation observe `transfer.reversed` | `payout_transfers.reversal_journal_id UNIQUE` + locked state check |

---

## 6. PII Protection, Logging & Audit Trails

- **Minimal PII Storage:** Raw BVN and NIN values are **never** logged in application logs and **never** stored in plaintext in `kyc_verifications`—only a keyed HMAC-SHA256 hash (for duplicate identity detection) and last-4 masked string (e.g., `***8901`).
- **Structured Sanitized Logging:** Request loggers strip `Authorization`, `Cookie`, `password`, `bvn`, `nin`, and provider secret headers.
- **Immutable Audit Logs (`audit_logs`):** Records actor, action, resource, request ID, IP address, and non-sensitive diff/metadata for:
  - Registration, login failures, email verification
  - KYC submission and status transitions
  - DVA assignment, beneficiary creation/deactivation
  - Allocation rule create/update/enable/disable
  - Salary confirmation, split execution (including skipped rules)
  - Payout initiation, webhook state changes, manual/auto reconciliation, and reversals
