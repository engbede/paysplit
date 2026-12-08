# System Architecture — PaySplit

> **Status:** Proposed Architecture (Awaiting Approval)  
> **Mode:** Sandbox / Test Mode Only

---

## 1. High-Level Architecture

PaySplit is structured as a **Modular Monolith** in Python + FastAPI backed by PostgreSQL, paired with a React + JavaScript SPA frontend. All external financial, identity, and email providers sit behind typed adapter interfaces.

```mermaid
flowchart LR
    UI["React + JS SPA (Vercel Hobby)"] -->|HTTPS + JWT| API["FastAPI API Layer (Render Free Web Service)"]
    
    subgraph Monolith["PaySplit Modular Monolith (Python / FastAPI)"]
        API --> Auth["Auth & Email Verification"]
        API --> KYC["KYC & Eligibility Gate"]
        API --> Rules["Allocation Rules Engine"]
        API --> Payouts["Payout & Webhook Handler"]
        
        Rules --> Ledger["Double-Entry Ledger Core"]
        Payouts --> Ledger
        Reconcile["Pending Reconciliation Job"] --> Payouts
        Reconcile --> Ledger
        
        Auth --> Audit["Immutable Audit Logger"]
        KYC --> Audit
        Rules --> Audit
        Payouts --> Audit
    end

    Ledger -->|ACID + SELECT FOR UPDATE| DB[("PostgreSQL (Neon Free Tier)")]
    Audit --> DB
    Auth --> DB
    KYC --> DB
    Rules --> DB
    Payouts --> DB

    KYC -->|HTTPS| Dojah["Dojah Sandbox (BVN/NIN + Liveness)"]
    Payouts -->|HTTPS| Paystack["Paystack Test Mode (DVA + Transfers)"]
    Paystack -->|Signed Webhooks HMAC-SHA512| API
    Auth -->|HTTPS| Email["Brevo / Resend Sandbox"]
```

---

## 2. Internal Module Boundaries

Keeping these domains strictly separated inside `backend/app/domain/` ensures maintainability and makes any future extraction (e.g., moving `ledger` to Go post-MVP) straightforward:

| Module | Responsibility |
| :--- | :--- |
| `identity` | Registration, Argon2id password hashing, JWT + refresh token rotation, email verification tokens |
| `kyc` | BVN/NIN + liveness submission to sandbox provider, eligibility status transitions, backend KYC guard |
| `collections` | Provisioning Dedicated Virtual Accounts (DVA), receiving salary inflow webhooks, creating `salary_payments` |
| `wallets` | Internal user/system wallet accounts (`SALARY_CLEARING`, `USER_SAVINGS`, `PAYOUT_IN_TRANSIT`, `EXTERNAL_SETTLEMENT_CONTROL`) |
| `rules` | CRUD and validation for fixed (`kobo`) and percentage (`basis points`) allocation rules |
| `allocation` | Deterministic rule evaluation, priority & tie-breaking, insufficient-funds skipping, split execution records |
| `ledger` | Append-only double-entry journal & entry posting, balance invariant verification, compensating reversals |
| `payouts` | Paystack transfer recipient creation, idempotent transfer initiation, OTP/pending handling, transfer webhook state machine |
| `reconciliation` | Polling/verifying stuck `INITIATED` / `OTP_REQUIRED` / `PENDING` transfers against provider status |
| `audit` | Append-only security & financial audit trail |

---

## 3. Core End-to-End Flows

### 3.1 Onboarding, Email Verification & KYC Eligibility
1. User registers -> `users` created with `email_verified = false`, `kyc_status = 'UNVERIFIED'`.
2. Verification token (hashed in DB) is emailed via Brevo/Resend sandbox.
3. User verifies email -> `email_verified = true`.
4. User submits KYC payload (NIN/BVN + selfie/liveness reference) -> Backend calls Dojah Sandbox -> Stores masked reference and status (`VERIFIED` or `REJECTED`) in `kyc_verifications` and updates `users.kyc_status`.
5. **Backend Gate:** Every endpoint for DVA creation, activating rules, or initiating payouts runs `require_verified_kyc` server-side.

### 3.2 Virtual Account Provisioning & Salary Inflow
1. Verified user requests a salary collection account -> Backend calls Paystack DVA (`preferred_bank="test-bank"`) and stores the assigned virtual account in `virtual_accounts`.
2. External sender (simulated via Paystack Demo Bank / test utility) transfers NGN into the DVA.
3. Paystack sends `charge.success` webhook to `POST /api/v1/webhooks/paystack`:
   - Raw request body verified with `HMAC-SHA512` (`x-paystack-signature`).
   - Event recorded in `webhook_events` (`UNIQUE (provider, provider_event_key)`). Duplicate events exit safely with `200 OK`.
   - Inside a single DB transaction (`SELECT ... FOR UPDATE` on user's `SALARY_CLEARING` wallet):
     - Insert `salary_payments` (`UNIQUE (provider, provider_reference)`).
     - Post double-entry journal crediting user `SALARY_CLEARING` wallet from `COLLECTION_CLEARING` (and fee entry if applicable).
     - Trigger **Deterministic Split Execution**.

### 3.3 Deterministic Salary Split Execution
Within the locked DB transaction (and guarded by `split_executions.salary_payment_id UNIQUE`):
1. Confirm `salary_payment` is eligible (`CONFIRMED`) and has no existing `split_executions` record.
2. Fetch all active `allocation_rules` for the user ordered deterministically by:
   `priority ASC, created_at ASC, id ASC`.
3. Set `original_salary_kobo = salary_payment.net_amount_kobo` and `remaining_kobo = original_salary_kobo`.
4. For each rule in order:
   - If `FIXED`: `target_kobo = rule.fixed_amount_kobo`.
   - If `PERCENTAGE`: `target_kobo = (original_salary_kobo * rule.percentage_bps) // 10000` (calculated against **original confirmed salary**, never the diminishing balance).
   - **Insufficient-Funds Rule (No Partial Allocation):**
     - If `target_kobo <= 0` or `target_kobo > remaining_kobo`: record `split_execution_items` with status `SKIPPED_INSUFFICIENT_FUNDS`, do **not** deduct anything, and continue to the next rule (a smaller lower-priority rule may still fit!).
     - Otherwise: deduct `remaining_kobo -= target_kobo`, record `split_execution_items` as `APPLIED`, and post double-entry ledger entries:
       - If target is `WALLET`: `DEBIT` user `SALARY_CLEARING`, `CREDIT` target internal `USER_SAVINGS` wallet.
       - If target is `BENEFICIARY`: `DEBIT` user `SALARY_CLEARING`, `CREDIT` user `PAYOUT_IN_TRANSIT` wallet, and create a `payout_transfers` row in `INITIATED` state with a deterministic `idempotency_reference`.
5. Commit transaction. Any unallocated `remaining_kobo` stays safely in the user's `SALARY_CLEARING` wallet.

### 3.4 Outbound Payouts, Webhooks & Reconciliation
1. After commit, the payout dispatcher sends each `INITIATED` `payout_transfers` row to Paystack `POST /transfer` using `reference = payout_transfers.idempotency_reference`.
2. Paystack responds with `otp`, `pending`, or `success`:
   - If `otp` (sandbox test OTP flow), transition to `OTP_REQUIRED` / finalize in sandbox or await completion.
   - Update `payout_transfers` state monotonically.
3. Webhook (`transfer.success`, `transfer.failed`, `transfer.reversed`) arrives:
   - Verified via HMAC-SHA512 and deduplicated in `webhook_events`.
   - Locked via `SELECT ... FOR UPDATE` on `payout_transfers`:
     - `transfer.success` -> `SUCCESS`; ledger posts `DEBIT PAYOUT_IN_TRANSIT` / `CREDIT EXTERNAL_SETTLEMENT_CONTROL`.
     - `transfer.failed` or `transfer.reversed` -> `FAILED` / `REVERSED`; ledger posts **compensating reversal journal**: `DEBIT PAYOUT_IN_TRANSIT` / `CREDIT user SALARY_CLEARING` (returning funds atomically to user).
   - Out-of-order protection: terminal states (`SUCCESS`, `REVERSED`, `FAILED`) do not regress to `PENDING` or `INITIATED`, and reversal cannot execute twice for the same `payout_transfer_id`.
4. **Pending Reconciliation:** Periodic/manual reconciler queries transfers stuck in `INITIATED`, `OTP_REQUIRED`, or `PENDING` older than N minutes via Paystack `GET /transfer/verify/{reference}` and applies the exact same state machine & ledger handler.

---

## 4. Mapping the 14 Financial Engineering Requirements

| # | Requirement | Architectural Mechanism |
| :--- | :--- | :--- |
| 1 | Double-entry ledger | `ledger_journals` + `ledger_entries` (`DEBIT`/`CREDIT`), balanced sum assertion per journal |
| 2 | Integer monetary values in NGN kobo | `BIGINT` in PostgreSQL, `int` in Python, `percentage_bps` integer basis points |
| 3 | Fixed and percentage allocations | `allocation_type` enum (`FIXED`, `PERCENTAGE`) with DB `CHECK` constraints |
| 4 | Percentage on original confirmed salary | `(salary_payment.net_amount_kobo * percentage_bps) // 10000` |
| 5 | Rule priority & deterministic tie-breaking | `ORDER BY priority ASC, created_at ASC, id ASC` |
| 6 | Insufficient-funds skipping (no partial) | `if target_kobo > remaining_kobo: mark SKIPPED_INSUFFICIENT_FUNDS` |
| 7 | Idempotent salary processing | `UNIQUE (provider, provider_reference)` on `salary_payments` + `webhook_events` dedup |
| 8 | Unique split execution per salary payment | `UNIQUE (salary_payment_id)` on `split_executions` + `SELECT ... FOR UPDATE` |
| 9 | Transfer idempotency | `UNIQUE (idempotency_reference)` on `payout_transfers`, passed as Paystack `reference` |
| 10 | Pending transaction reconciliation | Reconciliation worker/endpoint polling `GET /transfer/verify/{reference}` |
| 11 | Duplicate & out-of-order webhooks | `webhook_events` unique dedup + monotonic transfer state machine |
| 12 | Reversals & compensating ledger entries | Append-only reversal journal (`DEBIT PAYOUT_IN_TRANSIT` -> `CREDIT SALARY_CLEARING`) |
| 13 | Backend-enforced KYC & eligibility | FastAPI `require_verified_kyc` dependency checking DB `users.kyc_status` |
| 14 | Audit trails & authorization | Immutable `audit_logs` + strict `user_id` ownership scoping & RBAC |
