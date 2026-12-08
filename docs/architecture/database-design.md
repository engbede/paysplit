# Database Design — PaySplit

> **Engine:** PostgreSQL 15+  
> **Monetary Unit:** NGN Kobo (`BIGINT`, 100 kobo = ₦1.00)  
> **Percentages:** Basis Points (`INTEGER`, 10000 bps = 100.00%)

---

## 1. Core Data Integrity Rules

1. **No Floating-Point Money:** All monetary values use `BIGINT` (`CHECK` constraints enforce positive amounts on postings/rules and `CHECK (user_id IS NULL OR balance_kobo >= 0)` on wallets, allowing system clearing/control accounts with `user_id IS NULL` while strictly forbidding negative user balances).
2. **Append-Only Double-Entry Ledger:** `ledger_journals`, `ledger_entries`, and `audit_logs` are protected against mutation by PostgreSQL `BEFORE UPDATE OR DELETE` triggers. Ledger integrity is enforced at the database layer via `DEFERRABLE INITIALLY DEFERRED` constraint triggers on **both** `ledger_journals` (`AFTER INSERT`) and `ledger_entries` (`AFTER INSERT OR UPDATE OR DELETE`), verifying at `COMMIT` that every journal has at least 2 entries (`COUNT(*) >= 2`) and balances ($\sum \text{CREDIT} - \sum \text{DEBIT} = 0$). Because the application DB role lacks superuser/trigger-bypass privileges, ordinary application operations cannot commit empty or unbalanced journals, and any trigger failure rolls back both ledger rows and associated business-state updates atomically. Reversals and refunds post new compensating journals without modifying historical rows.
3. **Automatic vs. Manual Split Execution Integrity:**
   - Partial unique index guarantees **at most one `AUTOMATIC` execution per eligible `salary_payment_id`**.
   - `MANUAL` (`Run Now`) executions use a unique `idempotency_key` and draw exclusively from `unallocated_available_kobo` via `split_execution_funding_sources`, preventing reuse of allocated or pending-committed funds.
4. **Historical Record Preservation:** Soft-archiving (`deleted_at`) on `wallets`, `beneficiaries`, and `allocation_rules` preserves complete referential history for past executions, transfers, receipts, and statements.

---

## 2. Entity Relationship Overview

```mermaid
erDiagram
    users ||--o{ kyc_verifications : "has"
    users ||--o{ password_reset_tokens : "requests"
    users ||--o{ virtual_accounts : "owns"
    users ||--o{ wallets : "owns"
    users ||--o{ beneficiaries : "defines"
    users ||--o{ allocation_rules : "configures"
    users ||--o{ salary_payments : "receives"
    users ||--o{ split_executions : "runs"
    users ||--o{ notifications : "receives"
    users ||--o{ audit_logs : "triggers"

    virtual_accounts ||--o{ salary_payments : "collects"
    salary_payments ||--o{ split_execution_funding_sources : "funds"
    split_executions ||--o{ split_execution_funding_sources : "funded_by"
    split_executions ||--o{ split_execution_items : "contains"
    allocation_rules ||--o{ split_execution_items : "evaluated_in"

    split_execution_items ||--o| payout_transfers : "initiates"
    beneficiaries ||--o{ payout_transfers : "receives"

    ledger_journals ||--o{ ledger_entries : "contains"
    wallets ||--o{ ledger_entries : "records"
```

---

## 3. Entities, Key Columns & Constraints

### 3.1 Identity, Password Reset & Compliance
1. **`users`**
   - `id` (UUID PK)
   - `email` (VARCHAR UNIQUE NOT NULL)
   - `password_hash` (TEXT NOT NULL — Argon2id)
   - `full_name` (VARCHAR NOT NULL)
   - `country_code` (CHAR(2) NOT NULL DEFAULT `'NG'`)
   - `phone` (VARCHAR NOT NULL)
   - `role` (ENUM `'USER' | 'ADMIN'`, default `'USER'`)
   - `email_verified` (BOOLEAN NOT NULL DEFAULT FALSE)
   - `kyc_status` (ENUM `'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'REJECTED'`, default `'UNVERIFIED'`)
   - `onboarding_step` (ENUM `'EMAIL_VERIFICATION' | 'PROFILE' | 'KYC' | 'VIRTUAL_ACCOUNT' | 'COMPLETED'`)
   - `expected_salary_day` (SMALLINT NULL, `CHECK (expected_salary_day BETWEEN 1 AND 31)`) *(informational only; never triggers splits)*
   - `is_active` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `created_at`, `updated_at` (TIMESTAMPTZ)

2. **`email_verification_tokens`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `token_hash` (TEXT UNIQUE NOT NULL), `expires_at` (TIMESTAMPTZ), `used_at` (TIMESTAMPTZ NULL), `created_at`

3. **`password_reset_tokens`** *(supports both user and admin password reset)*
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `token_hash` (TEXT UNIQUE NOT NULL), `expires_at` (TIMESTAMPTZ), `used_at` (TIMESTAMPTZ NULL), `created_at`

4. **`refresh_sessions`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `token_hash` (TEXT UNIQUE NOT NULL), `expires_at` (TIMESTAMPTZ), `revoked_at` (TIMESTAMPTZ NULL), `created_at`

5. **`kyc_verifications`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `country_code` (CHAR(2) NOT NULL DEFAULT `'NG'`)
   - `provider` (VARCHAR NOT NULL — e.g. `'dojah'`)
   - `id_type` (ENUM `'BVN' | 'NIN' | 'PASSPORT' | 'NATIONAL_ID'`)
   - `id_number_hash` (TEXT NOT NULL — keyed HMAC-SHA256 hash; never raw BVN/NIN)
   - `id_number_masked` (VARCHAR NOT NULL — e.g. `'***8901'`)
   - `international_fields_json` (JSONB NULL) *(supports international verification metadata where supported)*
   - `liveness_required` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `liveness_passed` (BOOLEAN NOT NULL DEFAULT FALSE)
   - `status` (ENUM `'PENDING' | 'VERIFIED' | 'REJECTED'`)
   - `provider_reference` (VARCHAR UNIQUE NULL)
   - `rejection_reason` (TEXT NULL)
   - `verified_at` (TIMESTAMPTZ NULL), `created_at`

### 3.2 Virtual Accounts, Wallets, Beneficiaries & Rules
6. **`virtual_accounts`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `provider` (VARCHAR NOT NULL — `'paystack'`)
   - `provider_customer_code` (VARCHAR NOT NULL)
   - `provider_account_id` (VARCHAR UNIQUE NOT NULL)
   - `account_number` (VARCHAR NOT NULL), `bank_name` (VARCHAR NOT NULL), `bank_slug` (VARCHAR NOT NULL)
   - `status` (ENUM `'ACTIVE' | 'INACTIVE'`), `created_at`

7. **`wallets`**
   - `id` (UUID PK), `user_id` (UUID NULL FK -> `users.id` — `NULL` for system control accounts)
   - `wallet_type` (ENUM `'SALARY_CLEARING' | 'USER_SAVINGS' | 'PAYOUT_IN_TRANSIT' | 'COLLECTION_CLEARING' | 'EXTERNAL_SETTLEMENT_CONTROL' | 'PLATFORM_FEE' | 'RECONCILIATION_SUSPENSE' | 'PROVIDER_RECEIVABLE' | 'PLATFORM_LOSS_WRITEOFF'`)
   - `category` (ENUM `'SYSTEM' | 'SAVINGS' | 'EMERGENCY' | 'RENT' | 'BILLS' | 'INVESTMENT' | 'TAX' | 'CUSTOM'`)
   - `name` (VARCHAR NOT NULL)
   - `target_amount_kobo` (BIGINT NULL, `CHECK (target_amount_kobo IS NULL OR target_amount_kobo > 0)`) *(optional savings target)*
   - `currency` (CHAR(3) NOT NULL DEFAULT `'NGN'`)
   - `balance_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (user_id IS NULL OR balance_kobo >= 0)`)
   - `deleted_at` (TIMESTAMPTZ NULL) *(delete/archive requires locked check: `balance_kobo = 0` and zero non-deleted `allocation_rules`)*
   - `created_at`, `updated_at`
   - Partial Unique Indexes:
     - `UNIQUE (wallet_type) WHERE user_id IS NULL` *(singleton system control & reconciliation accounts)*
     - `UNIQUE (user_id, wallet_type) WHERE wallet_type IN ('SALARY_CLEARING', 'PAYOUT_IN_TRANSIT') AND deleted_at IS NULL`
     - `UNIQUE (user_id, name) WHERE wallet_type = 'USER_SAVINGS' AND deleted_at IS NULL`

8. **`beneficiaries`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `label` (VARCHAR NOT NULL)
   - `bank_code` (VARCHAR NOT NULL), `bank_name` (VARCHAR NOT NULL)
   - `account_number_hash` (TEXT NOT NULL) *(keyed HMAC-SHA256 hash for dedup)*
   - `account_number_masked` (VARCHAR(16) NOT NULL) *(e.g. `'******7890'` returned in all API responses)*
   - `account_name` (VARCHAR NOT NULL)
   - `provider` (VARCHAR NOT NULL DEFAULT `'paystack'`)
   - `provider_recipient_code` (VARCHAR NOT NULL) *(used for Paystack `POST /transfer`; raw NUBAN need not be stored plaintext)*
   - `is_active` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `deleted_at` (TIMESTAMPTZ NULL) *(preserves historical executions & transfers)*
   - `created_at`, `updated_at`
   - Partial Unique Index: `UNIQUE (user_id, bank_code, account_number_hash) WHERE deleted_at IS NULL`

9. **`allocation_rules`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `name` (VARCHAR NOT NULL)
   - `target_type` (ENUM `'WALLET' | 'BENEFICIARY'`)
   - `target_wallet_id` (UUID NULL FK -> `wallets.id`)
   - `target_beneficiary_id` (UUID NULL FK -> `beneficiaries.id`)
   - `allocation_type` (ENUM `'FIXED' | 'PERCENTAGE'`)
   - `fixed_amount_kobo` (BIGINT NULL, `CHECK (fixed_amount_kobo IS NULL OR fixed_amount_kobo > 0)`)
   - `percentage_bps` (INTEGER NULL, `CHECK (percentage_bps IS NULL OR (percentage_bps >= 1 AND percentage_bps <= 10000))`)
   - `priority` (SMALLINT NOT NULL, `CHECK (priority >= 1 AND priority <= 10)`)
   - `status` (ENUM `'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'`) *(requires explicit review/confirmation to transition `DRAFT -> ACTIVE`)*
   - `confirmed_at` (TIMESTAMPTZ NULL)
   - `deleted_at` (TIMESTAMPTZ NULL)
   - `created_at`, `updated_at`
   - Constraints:
     - Exclusive target check (`WALLET` xor `BENEFICIARY`)
     - Exclusive amount check (`FIXED` xor `PERCENTAGE`)
     - Partial Unique Indexes enforcing **one rule per destination**:
       - `UNIQUE (user_id, target_wallet_id) WHERE target_wallet_id IS NOT NULL AND deleted_at IS NULL`
       - `UNIQUE (user_id, target_beneficiary_id) WHERE target_beneficiary_id IS NOT NULL AND deleted_at IS NULL`

### 3.3 Salary Payments, Split Executions & Double-Entry Ledger
10. **`salary_payments`**
    - `id` (UUID PK), `user_id` (FK -> `users.id`), `virtual_account_id` (FK -> `virtual_accounts.id`)
    - `provider` (VARCHAR NOT NULL), `provider_reference` (VARCHAR NOT NULL)
    - `gross_amount_kobo` (BIGINT NOT NULL, `CHECK (gross_amount_kobo > 0)`)
    - `provider_fee_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (provider_fee_kobo >= 0)`)
    - `net_amount_kobo` (BIGINT NOT NULL, `CHECK (net_amount_kobo > 0)`)
    - `unallocated_available_kobo` (BIGINT NOT NULL, `CHECK (unallocated_available_kobo >= 0 AND unallocated_available_kobo <= net_amount_kobo)`)
    - `classification` (ENUM `'PENDING_CLASSIFICATION' | 'CONFIRMED_SALARY' | 'NON_SALARY_CREDIT'`)
    - `status` (ENUM `'PENDING_PROVIDER' | 'CONFIRMED' | 'REVERSED' | 'REJECTED'`)
    - `is_admin_test_payin` (BOOLEAN NOT NULL DEFAULT FALSE)
    - `initiated_by_admin_id` (UUID NULL FK -> `users.id`)
    - `confirmed_at` (TIMESTAMPTZ NULL), `created_at`
    - Constraint: `UNIQUE (provider, provider_reference)`

11. **`split_executions`**
    - `id` (UUID PK), `user_id` (FK -> `users.id`)
    - `salary_payment_id` (UUID NULL FK -> `salary_payments.id`) *(populated for `AUTOMATIC` or single-salary `MANUAL`)*
    - `execution_mode` (ENUM `'AUTOMATIC' | 'MANUAL'`)
    - `idempotency_key` (VARCHAR UNIQUE NOT NULL)
    - `total_available_before_kobo` (BIGINT NOT NULL)
    - `total_allocated_kobo` (BIGINT NOT NULL)
    - `unallocated_remainder_kobo` (BIGINT NOT NULL)
    - `applied_count` (INTEGER NOT NULL), `skipped_count` (INTEGER NOT NULL), `failed_count` (INTEGER NOT NULL DEFAULT 0)
    - `status` (ENUM `'PENDING' | 'SUCCESSFUL' | 'PARTIALLY_COMPLETED' | 'FAILED'`)
    - `executed_at` (TIMESTAMPTZ NOT NULL), `updated_at`
    - Partial Unique Index: `UNIQUE (salary_payment_id) WHERE execution_mode = 'AUTOMATIC'` *(at most one automatic execution per salary payment; manual `Run Now` executions remain allowed)*

12. **`split_execution_funding_sources`**
    - `id` (UUID PK)
    - `split_execution_id` (FK -> `split_executions.id`)
    - `salary_payment_id` (FK -> `salary_payments.id`)
    - `amount_drawn_kobo` (BIGINT NOT NULL, `CHECK (amount_drawn_kobo > 0)`)
    - `restored_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (restored_kobo >= 0 AND restored_kobo <= amount_drawn_kobo)`) *(tracks compensating reversal restorations so `unallocated_available_kobo` never exceeds `net_amount_kobo`)*
    - `original_salary_kobo_snapshot` (BIGINT NOT NULL)
    - `created_at`

13. **`split_execution_items`**
    - `id` (UUID PK), `split_execution_id` (FK -> `split_executions.id`), `allocation_rule_id` (FK -> `allocation_rules.id`)
    - `rule_priority_snapshot` (SMALLINT NOT NULL)
    - `allocation_type_snapshot` (ENUM `'FIXED' | 'PERCENTAGE'`)
    - `computed_amount_kobo` (BIGINT NOT NULL, `CHECK (computed_amount_kobo >= 0)`)
    - `status` (ENUM `'APPLIED' | 'SKIPPED_INSUFFICIENT_FUNDS' | 'PENDING' | 'FAILED'`)
    - `skip_reason` (VARCHAR NULL), `failure_reason` (VARCHAR NULL)
    - `created_at`, `updated_at`

14. **`ledger_journals`**
    - `id` (UUID PK), `idempotency_key` (VARCHAR UNIQUE NOT NULL)
    - `event_type` (ENUM `'SALARY_CONFIRMED' | 'WALLET_ALLOCATION' | 'WALLET_TO_SALARY' | 'PAYOUT_RESERVED' | 'PAYOUT_SETTLED' | 'PAYOUT_REVERSED' | 'PROVIDER_FEE' | 'COLLECTION_REFUND' | 'RECONCILIATION_DISCREPANCY' | 'RECONCILIATION_RESOLVED'`)
    - `reference_type` (VARCHAR NOT NULL), `reference_id` (UUID NOT NULL)
    - `description` (TEXT NOT NULL), `created_at` (TIMESTAMPTZ NOT NULL)

15. **`ledger_entries`**
    - `id` (UUID PK), `journal_id` (FK -> `ledger_journals.id`), `wallet_id` (FK -> `wallets.id`)
    - `direction` (ENUM `'DEBIT' | 'CREDIT'`)
    - `amount_kobo` (BIGINT NOT NULL, `CHECK (amount_kobo > 0)`)
    - `balance_after_kobo` (BIGINT NOT NULL), `created_at` (TIMESTAMPTZ NOT NULL)

### 3.4 Payouts, Webhooks, Notifications & Audit
16. **`payout_transfers`**
    - `id` (UUID PK), `split_execution_item_id` (UUID UNIQUE NOT NULL FK -> `split_execution_items.id`)
    - `user_id` (FK -> `users.id`), `beneficiary_id` (FK -> `beneficiaries.id`)
    - `amount_kobo` (BIGINT NOT NULL, `CHECK (amount_kobo > 0)`)
    - `fee_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (fee_kobo >= 0)`)
    - `idempotency_reference` (VARCHAR UNIQUE NOT NULL)
    - `provider` (VARCHAR NOT NULL DEFAULT `'paystack'`), `provider_transfer_code` (VARCHAR NULL)
    - `status` (ENUM `'INITIATED' | 'OTP_REQUIRED' | 'PENDING' | 'UNCERTAIN' | 'SUCCESS' | 'FAILED' | 'REVERSED' | 'RECONCILIATION_CONFLICT'`)
    - `failure_reason` (TEXT NULL)
    - `reversal_journal_id` (UUID NULL UNIQUE FK -> `ledger_journals.id`) *(ensures at most one compensating reversal journal per transfer)*
    - `last_reconciled_at` (TIMESTAMPTZ NULL), `created_at`, `updated_at`

17. **`webhook_events`**
    - `id` (UUID PK), `provider` (VARCHAR NOT NULL), `provider_event_key` (VARCHAR NOT NULL), `event_type` (VARCHAR NOT NULL)
    - `signature_valid` (BOOLEAN NOT NULL)
    - `processing_status` (ENUM `'RECEIVED' | 'PROCESSED' | 'IGNORED_DUPLICATE' | 'REJECTED_INVALID_SIG' | 'FAILED'`)
    - `payload_json` (JSONB NOT NULL), `error_message` (TEXT NULL), `received_at`, `processed_at`
    - Constraint: `UNIQUE (provider, provider_event_key)`

18. **`reconciliation_conflicts`** *(tracks contradictory post-restoration provider outcomes without modifying historical entries)*
    - `id` (UUID PK)
    - `payout_transfer_id` (UUID UNIQUE NOT NULL FK -> `payout_transfers.id`)
    - `split_execution_id` (UUID NOT NULL FK -> `split_executions.id`) *(links to `split_execution_funding_sources` via `split_execution_id`)*
    - `restoration_journal_id` (UUID NOT NULL FK -> `ledger_journals.id`) *(original `PAYOUT_REVERSED` journal)*
    - `suspense_journal_id` (UUID NOT NULL UNIQUE FK -> `ledger_journals.id`) *(immediate `RECONCILIATION_DISCREPANCY` posting)*
    - `resolution_journal_id` (UUID NULL UNIQUE FK -> `ledger_journals.id`) *(Admin resolution compensating journal)*
    - `contradictory_webhook_event_id` (UUID NULL FK -> `webhook_events.id`)
    - `provider_evidence_json` (JSONB NOT NULL) *(verify API / webhook payload proving provider settlement)*
    - `discrepancy_amount_kobo` (BIGINT NOT NULL, `CHECK (discrepancy_amount_kobo > 0)`)
    - `status` (ENUM `'OPEN' | 'UNDER_INVESTIGATION' | 'RESOLVED_PROVIDER_REFUND' | 'RESOLVED_USER_RECOVERY' | 'RESOLVED_PLATFORM_WRITEOFF'`)
    - `resolution_notes` (TEXT NULL)
    - `resolved_by_admin_id` (UUID NULL FK -> `users.id`)
    - `detected_at` (TIMESTAMPTZ NOT NULL), `resolved_at` (TIMESTAMPTZ NULL)

19. **`notifications`**
    - `id` (UUID PK), `user_id` (FK -> `users.id`), `channel` (ENUM `'EMAIL' | 'IN_APP'`), `event_type` (VARCHAR NOT NULL)
    - `title` (VARCHAR NOT NULL), `body` (TEXT NOT NULL), `delivery_status` (ENUM `'PENDING' | 'SENT' | 'FAILED'`), `read_at` (TIMESTAMPTZ NULL), `created_at`

20. **`audit_logs`**
    - `id` (UUID PK), `actor_user_id` (UUID NULL FK -> `users.id`), `actor_type` (ENUM `'USER' | 'ADMIN' | 'SYSTEM' | 'WEBHOOK'`)
    - `action` (VARCHAR NOT NULL), `resource_type` (VARCHAR NOT NULL), `resource_id` (VARCHAR NOT NULL)
    - `ip_address` (INET NULL), `request_id` (VARCHAR NULL), `details_json` (JSONB NOT NULL DEFAULT `'{}'`), `created_at`

---

## 4. Double-Entry Ledger Posting Model

| Event | Debit Wallet | Credit Wallet | Effect on User Balances |
| :--- | :--- | :--- | :--- |
| Salary Confirmed | `SYSTEM:COLLECTION_CLEARING` | `USER:SALARY_CLEARING` | `+net_amount_kobo` available in Salary Clearing |
| Wallet Rule Applied | `USER:SALARY_CLEARING` | `USER:USER_SAVINGS` | Moves funds from Clearing to Savings Wallet |
| Beneficiary Rule Applied (Tx 1) | `USER:SALARY_CLEARING` | `USER:PAYOUT_IN_TRANSIT` | Reserves funds from Clearing while payout processes |
| Authoritative `transfer.success` | `USER:PAYOUT_IN_TRANSIT` | `SYSTEM:EXTERNAL_SETTLEMENT_CONTROL` | Settles reserved funds out of PaySplit |
| Pre-settlement `FAILED` / `REVERSED` | `USER:PAYOUT_IN_TRANSIT` | `USER:SALARY_CLEARING` | Compensating reversal returns reserved funds to Salary Clearing & increments `restored_kobo` |
| Post-settlement `SUCCESS -> REVERSED` | `SYSTEM:EXTERNAL_SETTLEMENT_CONTROL` | `USER:SALARY_CLEARING` | Compensating reversal returns settled funds to Salary Clearing & increments `restored_kobo` |
| Contradictory `SUCCESS` after restoration | `SYSTEM:RECONCILIATION_SUSPENSE` | `SYSTEM:EXTERNAL_SETTLEMENT_CONTROL` | Quantifies external settlement exposure immediately without mutating historical entries or silently debiting user |
| Admin Resolution: Provider Refund | `SYSTEM:PROVIDER_RECEIVABLE` (or `COLLECTION_CLEARING`) | `SYSTEM:RECONCILIATION_SUSPENSE` | Clears suspense when provider refunds/credits platform float |
| Admin Resolution: Authorized User Recovery | `USER:SALARY_CLEARING` (only if `balance_kobo >= amount`) | `SYSTEM:RECONCILIATION_SUSPENSE` | Clears suspense via explicit authorized recovery preserving `balance_kobo >= 0` |
| Admin Resolution: Platform Write-Off | `SYSTEM:PLATFORM_LOSS_WRITEOFF` | `SYSTEM:RECONCILIATION_SUSPENSE` | Absorbs unrecoverable discrepancy cleanly on platform expense account |

---

## 5. Payout Transfer State Machine & Restoration Invariants

```text
INITIATED ──┬──> OTP_REQUIRED ──> PENDING ──┬──> UNCERTAIN ──> (reconciles to PENDING | SUCCESS | FAILED | REVERSED)
            │                               ├──> SUCCESS   ──> REVERSED (post-settlement reversal -> CREDIT SALARY_CLEARING)
            │                               ├──> FAILED    ──> RECONCILIATION_CONFLICT (contradictory SUCCESS -> open suspense)
            │                               └──> REVERSED  ──> RECONCILIATION_CONFLICT (contradictory SUCCESS -> open suspense)
            ├──> PENDING ───────────────────┘
            └──> UNCERTAIN (HTTP timeout / 5xx on submission -> funds remain locked in PAYOUT_IN_TRANSIT)
```

### Key State & Restoration Rules
1. **No API-Submission Settlement:** HTTP `200`/`201` from `POST /transfer` transitions `INITIATED -> PENDING` (or `OTP_REQUIRED`). `SUCCESS` requires authoritative provider confirmation (`transfer.success` webhook or `GET /transfer/verify/{reference}` returning `success`).
2. **Timeout / Uncertain Transfers (`UNCERTAIN`):** Timeouts keep funds locked in `PAYOUT_IN_TRANSIT` (`restored_kobo` unchanged); manual `Run Now` cannot reuse them until reconciliation receives an authoritative `success`, `failed`, or `reversed`.
3. **Deterministic Funding Restoration (`restored_kobo`):** Inside one locked transaction (`SELECT ... FOR UPDATE` on `payout_transfers`, `split_execution_funding_sources`, `salary_payments`, and `wallets`), a compensating reversal requires `reversal_journal_id IS NULL`, distributes `payout_transfers.amount_kobo` across `split_execution_funding_sources` (`restored_kobo += min(rem, amount_drawn_kobo - restored_kobo)`), and restores `salary_payments.unallocated_available_kobo` (`<= net_amount_kobo`). Duplicate webhooks hit `webhook_events` dedup + `reversal_journal_id IS NOT NULL` + `ledger_journals.idempotency_key UNIQUE` and exit safely as no-ops.
4. **Contradictory Provider Events (`RECONCILIATION_CONFLICT`):** When authoritative `SUCCESS` contradicts an already-restored `FAILED`/`REVERSED` transfer (even if the user already spent the restored funds), the system transitions `payout_transfers.status -> RECONCILIATION_CONFLICT`, posts `RECONCILIATION_DISCREPANCY` (`DEBIT SYSTEM:RECONCILIATION_SUSPENSE -> CREDIT SYSTEM:EXTERNAL_SETTLEMENT_CONTROL`), creates a `reconciliation_conflicts` record linking the payout, funding execution, restoration journal, and provider evidence, and never silently debits user balances. Admin investigates and resolves explicitly via Provider Refund, Authorized User Recovery, or Platform Write-Off.
5. **Out-of-Order Events:** Stale backward events (e.g. delayed `pending` arriving after `SUCCESS`/`FAILED`/`REVERSED`) are ignored by the monotonic state check.

---

## 6. Aggregate Arithmetic Safety

| Aggregate / Calculation | Storage Type | Intermediate / Query Type | Overflow & Consistency Guarantee |
| :--- | :--- | :--- | :--- |
| **Total salary received** (`SUM(salary_payments.net_amount_kobo)`) | `BIGINT` per row (`<= 9.22 × 10^14` kobo) | PostgreSQL `NUMERIC` (`SUM(bigint)` returns `NUMERIC` natively) / Python `int` | Multi-year or multi-user sums never cast back to `BIGINT` (`::BIGINT` forbidden on aggregates) |
| **Wallet balances** (`wallets.balance_kobo`, `SUM(balance_kobo)`) | `BIGINT` per wallet | PostgreSQL `NUMERIC` for multi-wallet sums; Python `int` | `CHECK (user_id IS NULL OR balance_kobo >= 0)` prevents negative user balances; individual balances remain orders of magnitude below `int64` max (`9.22 × 10^18`) |
| **Ledger debit & credit totals** (trigger & trial balance) | `BIGINT` per line | PostgreSQL `NUMERIC` (`SUM(CASE ... END)`) | Deferred balance trigger evaluates in `NUMERIC` so multi-entry journals and global trial balance checks cannot overflow |
| **Funding-source totals** (`SUM(amount_drawn_kobo)`, `SUM(restored_kobo)`) | `BIGINT` per source | PostgreSQL `NUMERIC` / Python `int` | Per-salary invariant `SUM(amount_drawn_kobo - restored_kobo) == net_amount_kobo - unallocated_available_kobo` verified in Python `int` |
| **Split execution totals** (`total_available_before_kobo`, `total_allocated_kobo`, `unallocated_remainder_kobo`) | `BIGINT` per execution | Python arbitrary-precision `int` | Bounded by locked user `SALARY_CLEARING` balance (`BIGINT`); identity `before == allocated + remainder` checked before commit |
| **Platform-wide administrative totals** (all-time volume, payouts, fees, suspense) | Computed aggregate | PostgreSQL `NUMERIC` -> Python `int` | Native `SUM(bigint)` -> `NUMERIC(30, 0)` avoids 64-bit wraparound across unlimited historical records |
