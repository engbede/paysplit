# Security & Financial Risk Design — PaySplit

> **Scope:** Sandbox / Test Mode MVP  
> **Note:** Not production-ready. Sandbox keys (`sk_test_*`) and synthetic test identity data only.

---

## 1. Authentication, Password Reset & Session Controls

- **Password Hashing:** `Argon2id` for both User and Admin accounts.
- **Token Model:**
  - Short-lived signed **JWT Access Token** (`15 min`, `HS256` with 256-bit secret) carrying `sub` and `role` (`USER` | `ADMIN`).
  - **Opaque Refresh Token** (`7 days`) stored as a **SHA-256 hash** in `refresh_sessions` with single-use rotation and explicit revocation on logout/password reset.
- **Email Verification & Password Reset:**
  - Mandatory email verification prior to KYC submission and any financial actions.
  - Both `email_verification_tokens` and `password_reset_tokens` (used by Users and Admins) store `SHA-256` hashes of cryptographically random tokens (`secrets.token_urlsafe(32)`), single-use, 30-minute TTL.
- **Rate Limiting:** Per-IP and per-account rate limits on auth, password reset, KYC submit, and manual `Run Now` split endpoints.

---

## 2. Backend-Enforced KYC & Financial Eligibility Gate

- Frontend routing/UI state is never trusted for authorization or compliance checks.
- A FastAPI dependency (`require_eligible_user`) verifies server-side on every protected endpoint:
  1. `user.is_active == True`
  2. `user.email_verified == True`
  3. `user.kyc_status == 'VERIFIED'`
- Protected routes include: DVA provisioning/viewing, Wallet creation/editing, Beneficiary creation/lookup, Allocation Rule activation, Manual `Run Now`, and Payout initiation.

---

## 3. Authorization, Ownership Scoping & Separate Admin Controls

- **Strict User Ownership Scoping:** Every query for wallets, beneficiaries, rules, salary payments, split executions, payout transfers, statements, and notifications filters explicitly by `user_id == current_user.id`.
- **Cross-Reference Validation:** Rules cannot reference another user's wallet or beneficiary.
- **Separate Admin Authorization:**
  - Admin endpoints (`/api/v1/admin/*`) enforce `current_user.role == 'ADMIN'` via dedicated dependency (`require_admin_user`).
  - Admin accounts have separate login & password-reset flows and an isolated Admin UI section.
  - Every Admin inspection, test-pay-in trigger, or reconciliation action writes an immutable record to `audit_logs`.
  - **Admin Test-Pay-In Guard:** Admin test-pay-in may only target verified users (`kyc_status == 'VERIFIED'`) with an active `virtual_accounts` row, and **must not** mark the pay-in as `CONFIRMED` until authoritative provider confirmation arrives.

---

## 4. Webhook & Provider Integrity

- **Signature Verification:** `POST /api/v1/webhooks/paystack` verifies `x-paystack-signature` against raw request bytes via `HMAC-SHA512` and `hmac.compare_digest`. Invalid signatures are logged (`REJECTED_INVALID_SIG`) and rejected (`401`/`403`) with zero state mutation.
- **Live-Key Fail-Closed Startup Guard:** If `SANDBOX_MODE=true` and `PAYSTACK_SECRET_KEY` starts with `sk_live_`, FastAPI refuses to boot.
- **Replay & Out-of-Order Protection:**
  - `webhook_events` deduplicates by `UNIQUE (provider, provider_event_key)`.
  - `salary_payments` deduplicates by `UNIQUE (provider, provider_reference)`.
  - `payout_transfers` enforces monotonic state transitions under `SELECT ... FOR UPDATE`.

---

## 5. Concurrency & Financial Control Matrix

| Financial Risk | Failure / Attack Scenario | DB & Application Control |
| :--- | :--- | :--- |
| Double automatic split | Concurrent/retried `charge.success` webhooks | `webhook_events` unique key + partial unique index `WHERE execution_mode = 'AUTOMATIC'` |
| Double manual `Run Now` | User double-clicks `Run Now` | `split_executions.idempotency_key UNIQUE` + `SELECT ... FOR UPDATE` on `SALARY_CLEARING` and `salary_payments` |
| Reusing pending/allocated funds | Manual `Run Now` tries to spend funds reserved in `PAYOUT_IN_TRANSIT` | `PAYOUT_IN_TRANSIT` debit moves funds out of `SALARY_CLEARING`; `salary_payments.unallocated_available_kobo` tracks remaining unallocated kobo |
| Non-salary credit treated as salary | Random non-salary credit hits DVA | `salary_payments.classification` separates `CONFIRMED_SALARY` from `NON_SALARY_CREDIT` before automatic split |
| Duplicate payout transfer | Network timeout retries `POST /transfer` | `payout_transfers.idempotency_reference UNIQUE` passed as Paystack `reference` |
| Double reversal credit | Both webhook and reconciliation observe `transfer.reversed` | `payout_transfers.reversal_journal_id UNIQUE` + `ledger_journals.idempotency_key UNIQUE` + `restored_kobo <= amount_drawn_kobo` + locked state check |
| Contradictory settlement vs. failure | Authoritative `SUCCESS` arrives after transfer already marked `FAILED`/`REVERSED` and user spent funds | Transition to `RECONCILIATION_CONFLICT`, post `RECONCILIATION_DISCREPANCY` (`DEBIT RECONCILIATION_SUSPENSE -> CREDIT EXTERNAL_SETTLEMENT_CONTROL`), create `reconciliation_conflicts` record, never silently debit user balance, require audited Admin resolution |
| Unbalanced or empty ledger journal | App bug omits entry or posts mismatched debit/credit | PostgreSQL `DEFERRABLE INITIALLY DEFERRED` triggers on both `ledger_journals` and `ledger_entries` reject empty/unbalanced commits atomically |

---

## 6. Sensitive Identity Data & Audit Trails

- **BVN/NIN & Beneficiary Account Masking:**
  - Raw BVN/NIN values are never logged and never stored in plaintext in `kyc_verifications` (only HMAC-SHA256 hash + masked last-4).
  - Beneficiaries store `account_number_hash` + `account_number_masked` (e.g., `******7890`) alongside `provider_recipient_code`, preventing raw account number exposure in database dumps or API responses.
- **Audit Logs & Ledger Immutability:** `ledger_journals`, `ledger_entries`, and `audit_logs` are protected against `UPDATE`/`DELETE` via PostgreSQL triggers. `audit_logs` records actor, role, action, resource, IP, request ID, and non-sensitive metadata across auth, KYC, rules, splits, payouts, reconciliation, and admin actions.
