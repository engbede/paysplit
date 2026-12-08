# Database Design — PaySplit

> **Engine:** PostgreSQL 15+  
> **Monetary Unit:** NGN Kobo (`BIGINT`, 100 kobo = ₦1.00)  
> **Percentages:** Basis Points (`INTEGER`, 10000 bps = 100.00%)

---

## 1. Core Data Integrity Rules

1. **No Floating-Point Money:** All amounts use `BIGINT` (`amount_kobo > 0` enforced by `CHECK` constraints on ledger lines and rules).
2. **Append-Only Ledger:** `ledger_journals` and `ledger_entries` are never `UPDATE`d or `DELETE`d. Corrections use compensating reversal journals.
3. **Balanced Journals:** Every journal must satisfy $\sum \text{DEBIT} = \sum \text{CREDIT}$ before commit (enforced in the ledger service and verifiable by database audit query / constraint trigger).
4. **Idempotency at DB Layer:** Unique constraints prevent duplicate salary ingestion, duplicate split runs, duplicate transfers, and duplicate webhook processing even under concurrent requests.

---

## 2. Entity Relationship Overview

```mermaid
erDiagram
    users ||--o{ kyc_verifications : "has"
    users ||--o{ virtual_accounts : "owns"
    users ||--o{ wallets : "owns"
    users ||--o{ beneficiaries : "defines"
    users ||--o{ allocation_rules : "configures"
    users ||--o{ salary_payments : "receives"
    users ||--o{ audit_logs : "triggers"

    virtual_accounts ||--o{ salary_payments : "collects"
    salary_payments ||--|| split_executions : "triggers_once"
    split_executions ||--o{ split_execution_items : "contains"
    allocation_rules ||--o{ split_execution_items : "evaluated_in"

    split_execution_items ||--o| payout_transfers : "initiates"
    beneficiaries ||--o{ payout_transfers : "receives"

    ledger_journals ||--o{ ledger_entries : "contains"
    wallets ||--o{ ledger_entries : "records"
```

---

## 3. Entities, Key Columns & Constraints

### 3.1 Identity & Compliance
1. **`users`**
   - `id` (UUID PK)
   - `email` (CITEXT/VARCHAR UNIQUE NOT NULL)
   - `password_hash` (TEXT NOT NULL — Argon2id)
   - `full_name` (VARCHAR NOT NULL)
   - `phone` (VARCHAR NOT NULL)
   - `role` (ENUM `'USER' | 'ADMIN'`, default `'USER'`)
   - `email_verified` (BOOLEAN NOT NULL DEFAULT FALSE)
   - `kyc_status` (ENUM `'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'REJECTED'`, default `'UNVERIFIED'`)
   - `is_active` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `created_at`, `updated_at` (TIMESTAMPTZ)

2. **`email_verification_tokens`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `token_hash` (TEXT UNIQUE NOT NULL), `expires_at` (TIMESTAMPTZ), `used_at` (TIMESTAMPTZ NULL), `created_at`

3. **`refresh_sessions`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `token_hash` (TEXT UNIQUE NOT NULL), `expires_at` (TIMESTAMPTZ), `revoked_at` (TIMESTAMPTZ NULL), `created_at`

4. **`kyc_verifications`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `provider` (VARCHAR — e.g. `'dojah'`)
   - `id_type` (ENUM `'BVN' | 'NIN'`)
   - `id_number_hash` (TEXT NOT NULL — SHA-256 HMAC hash for dedup without storing raw BVN/NIN)
   - `id_number_masked` (VARCHAR — e.g. `'***8901'`)
   - `liveness_passed` (BOOLEAN NOT NULL DEFAULT FALSE)
   - `status` (ENUM `'PENDING' | 'VERIFIED' | 'REJECTED'`)
   - `provider_reference` (VARCHAR UNIQUE NULL)
   - `rejection_reason` (TEXT NULL)
   - `verified_at` (TIMESTAMPTZ NULL), `created_at`

### 3.2 Accounts, Wallets, Beneficiaries & Rules
5. **`virtual_accounts`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `provider` (VARCHAR — `'paystack'`)
   - `provider_customer_code` (VARCHAR NOT NULL)
   - `provider_account_id` (VARCHAR UNIQUE NOT NULL)
   - `account_number` (VARCHAR NOT NULL), `bank_name` (VARCHAR NOT NULL), `bank_slug` (VARCHAR NOT NULL)
   - `status` (ENUM `'ACTIVE' | 'INACTIVE'`)
   - `created_at`

6. **`wallets`**
   - `id` (UUID PK)
   - `user_id` (UUID NULL FK -> `users.id` — `NULL` for system control accounts)
   - `wallet_type` (ENUM `'SALARY_CLEARING' | 'USER_SAVINGS' | 'PAYOUT_IN_TRANSIT' | 'COLLECTION_CLEARING' | 'EXTERNAL_SETTLEMENT_CONTROL' | 'PLATFORM_FEE'`)
   - `name` (VARCHAR NOT NULL)
   - `currency` (CHAR(3) NOT NULL DEFAULT `'NGN'`)
   - `balance_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (balance_kobo >= 0)` for user asset/liability wallets)
   - `created_at`
   - Constraint: `UNIQUE (user_id, wallet_type, name)` (with partial unique index for system accounts).

7. **`beneficiaries`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `label` (VARCHAR NOT NULL)
   - `bank_code` (VARCHAR NOT NULL), `bank_name` (VARCHAR NOT NULL)
   - `account_number` (VARCHAR(10) NOT NULL), `account_name` (VARCHAR NOT NULL)
   - `provider` (VARCHAR DEFAULT `'paystack'`)
   - `provider_recipient_code` (VARCHAR NOT NULL)
   - `is_active` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `created_at`
   - Constraint: `UNIQUE (user_id, bank_code, account_number)`

8. **`allocation_rules`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`)
   - `name` (VARCHAR NOT NULL)
   - `target_type` (ENUM `'WALLET' | 'BENEFICIARY'`)
   - `target_wallet_id` (UUID NULL FK -> `wallets.id`)
   - `target_beneficiary_id` (UUID NULL FK -> `beneficiaries.id`)
   - `allocation_type` (ENUM `'FIXED' | 'PERCENTAGE'`)
   - `fixed_amount_kobo` (BIGINT NULL, `CHECK (fixed_amount_kobo IS NULL OR fixed_amount_kobo > 0)`)
   - `percentage_bps` (INTEGER NULL, `CHECK (percentage_bps IS NULL OR (percentage_bps >= 1 AND percentage_bps <= 10000))`)
   - `priority` (INTEGER NOT NULL, `CHECK (priority >= 1)`)
   - `is_active` (BOOLEAN NOT NULL DEFAULT TRUE)
   - `created_at`, `updated_at`
   - Constraint: `CHECK` ensuring `(target_type = 'WALLET' AND target_wallet_id IS NOT NULL AND target_beneficiary_id IS NULL) OR (target_type = 'BENEFICIARY' AND target_beneficiary_id IS NOT NULL AND target_wallet_id IS NULL)`
   - Constraint: `CHECK` ensuring `(allocation_type = 'FIXED' AND fixed_amount_kobo IS NOT NULL AND percentage_bps IS NULL) OR (allocation_type = 'PERCENTAGE' AND percentage_bps IS NOT NULL AND fixed_amount_kobo IS NULL)`

### 3.3 Salary Processing, Split Executions & Double-Entry Ledger
9. **`salary_payments`**
   - `id` (UUID PK), `user_id` (FK -> `users.id`), `virtual_account_id` (FK -> `virtual_accounts.id`)
   - `provider` (VARCHAR NOT NULL), `provider_reference` (VARCHAR NOT NULL)
   - `gross_amount_kobo` (BIGINT NOT NULL, `CHECK (gross_amount_kobo > 0)`)
   - `provider_fee_kobo` (BIGINT NOT NULL DEFAULT 0, `CHECK (provider_fee_kobo >= 0)`)
   - `net_amount_kobo` (BIGINT NOT NULL, `CHECK (net_amount_kobo > 0)`)
   - `currency` (CHAR(3) NOT NULL DEFAULT `'NGN'`)
   - `status` (ENUM `'CONFIRMED' | 'SPLIT_COMPLETED' | 'REVERSED'`)
   - `confirmed_at` (TIMESTAMPTZ NOT NULL), `created_at`
   - Constraint: `UNIQUE (provider, provider_reference)`

10. **`split_executions`**
    - `id` (UUID PK)
    - `salary_payment_id` (UUID UNIQUE NOT NULL FK -> `salary_payments.id`) *(guarantees at most one split execution per salary payment)*
    - `user_id` (FK -> `users.id`)
    - `original_salary_kobo` (BIGINT NOT NULL)
    - `total_allocated_kobo` (BIGINT NOT NULL)
    - `unallocated_remainder_kobo` (BIGINT NOT NULL)
    - `applied_count` (INTEGER NOT NULL), `skipped_count` (INTEGER NOT NULL)
    - `status` (ENUM `'COMPLETED' | 'COMPLETED_WITH_SKIPS'`)
    - `executed_at` (TIMESTAMPTZ NOT NULL)

11. **`split_execution_items`**
    - `id` (UUID PK), `split_execution_id` (FK -> `split_executions.id`), `allocation_rule_id` (FK -> `allocation_rules.id`)
    - `rule_priority_snapshot` (INTEGER NOT NULL)
    - `allocation_type_snapshot` (ENUM `'FIXED' | 'PERCENTAGE'`)
    - `computed_amount_kobo` (BIGINT NOT NULL, `CHECK (computed_amount_kobo >= 0)`)
    - `status` (ENUM `'APPLIED' | 'SKIPPED_INSUFFICIENT_FUNDS'`)
    - `skip_reason` (VARCHAR NULL)
    - `created_at`

12. **`ledger_journals`**
    - `id` (UUID PK)
    - `idempotency_key` (VARCHAR UNIQUE NOT NULL)
    - `event_type` (ENUM `'SALARY_CONFIRMED' | 'WALLET_ALLOCATION' | 'PAYOUT_RESERVED' | 'PAYOUT_SETTLED' | 'PAYOUT_REVERSED'`)
    - `reference_type` (VARCHAR NOT NULL), `reference_id` (UUID NOT NULL)
    - `description` (TEXT NOT NULL)
    - `created_at` (TIMESTAMPTZ NOT NULL)

13. **`ledger_entries`**
    - `id` (UUID PK)
    - `journal_id` (FK -> `ledger_journals.id`)
    - `wallet_id` (FK -> `wallets.id`)
    - `direction` (ENUM `'DEBIT' | 'CREDIT'`)
    - `amount_kobo` (BIGINT NOT NULL, `CHECK (amount_kobo > 0)`)
    - `balance_after_kobo` (BIGINT NOT NULL)
    - `created_at` (TIMESTAMPTZ NOT NULL)

### 3.4 Payouts, Webhooks, Reconciliation & Audit
14. **`payout_transfers`**
    - `id` (UUID PK)
    - `split_execution_item_id` (UUID UNIQUE NOT NULL FK -> `split_execution_items.id`)
    - `user_id` (FK -> `users.id`), `beneficiary_id` (FK -> `beneficiaries.id`)
    - `amount_kobo` (BIGINT NOT NULL, `CHECK (amount_kobo > 0)`)
    - `idempotency_reference` (VARCHAR UNIQUE NOT NULL)
    - `provider` (VARCHAR NOT NULL DEFAULT `'paystack'`)
    - `provider_transfer_code` (VARCHAR NULL)
    - `status` (ENUM `'INITIATED' | 'OTP_REQUIRED' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'REVERSED'`)
    - `failure_reason` (TEXT NULL)
    - `reversal_journal_id` (UUID NULL UNIQUE FK -> `ledger_journals.id`) *(ensures at most one reversal posting)*
    - `last_reconciled_at` (TIMESTAMPTZ NULL)
    - `created_at`, `updated_at`

15. **`webhook_events`**
    - `id` (UUID PK)
    - `provider` (VARCHAR NOT NULL)
    - `provider_event_key` (VARCHAR NOT NULL — event ID or SHA-256 of canonical event + reference + status)
    - `event_type` (VARCHAR NOT NULL)
    - `signature_valid` (BOOLEAN NOT NULL)
    - `processing_status` (ENUM `'RECEIVED' | 'PROCESSED' | 'IGNORED_DUPLICATE' | 'REJECTED_INVALID_SIG' | 'FAILED'`)
    - `payload_json` (JSONB NOT NULL)
    - `error_message` (TEXT NULL)
    - `received_at`, `processed_at`
    - Constraint: `UNIQUE (provider, provider_event_key)`

16. **`audit_logs`**
    - `id` (UUID PK)
    - `actor_user_id` (UUID NULL FK -> `users.id`)
    - `actor_type` (ENUM `'USER' | 'ADMIN' | 'SYSTEM' | 'WEBHOOK'`)
    - `action` (VARCHAR NOT NULL — e.g. `'RULE_CREATED'`, `'SPLIT_EXECUTED'`, `'PAYOUT_REVERSED'`)
    - `resource_type` (VARCHAR NOT NULL), `resource_id` (VARCHAR NOT NULL)
    - `ip_address` (INET NULL), `request_id` (VARCHAR NULL)
    - `details_json` (JSONB NOT NULL DEFAULT `'{}'`)
    - `created_at` (TIMESTAMPTZ NOT NULL)

---

## 4. Double-Entry Ledger Posting Model

| Event | Debit Wallet | Credit Wallet | Effect on User Balances |
| :--- | :--- | :--- | :--- |
| Salary Confirmed | `SYSTEM:COLLECTION_CLEARING` | `USER:SALARY_CLEARING` | `+net_amount_kobo` available in Salary Clearing |
| Wallet Rule Applied | `USER:SALARY_CLEARING` | `USER:USER_SAVINGS` | Moves funds from Clearing to Savings Wallet |
| Beneficiary Rule Applied | `USER:SALARY_CLEARING` | `USER:PAYOUT_IN_TRANSIT` | Reserves funds from Clearing while payout processes |
| `transfer.success` | `USER:PAYOUT_IN_TRANSIT` | `SYSTEM:EXTERNAL_SETTLEMENT_CONTROL` | Settles reserved funds out of PaySplit |
| `transfer.failed` / `transfer.reversed` | `USER:PAYOUT_IN_TRANSIT` | `USER:SALARY_CLEARING` | Compensating reversal returns funds to Salary Clearing |

---

## 5. Payout Transfer State Machine

```text
INITIATED ──┬──> OTP_REQUIRED ──> PENDING ──┬──> SUCCESS  (terminal -> settle ledger)
            │                               ├──> FAILED   (terminal -> reverse ledger)
            │                               └──> REVERSED (terminal -> reverse ledger)
            ├──> PENDING ───────────────────┘
            ├──> SUCCESS  (if sandbox resolves synchronously)
            └──> FAILED   (immediate provider rejection -> reverse ledger)
```

Out-of-order rule: Once a `payout_transfers` row reaches `SUCCESS`, `FAILED`, or `REVERSED`, subsequent late `PENDING` or `INITIATED` events are ignored. `SUCCESS -> REVERSED` (post-settlement bank reversal) is supported only via an explicit compensating reversal journal guarded by `reversal_journal_id UNIQUE`.
