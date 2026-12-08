# Requirements Traceability Matrix — PaySplit

> **Traceability Status:** **PARTIAL / PENDING ORIGINAL PRD FILE**  
> **Missing Source Document:** `docs/paysplit-prd-v1.2.md` has **not yet been added** to this repository. Per project governance, complete `FR-01` through `FR-33` traceability cannot be claimed until `docs/paysplit-prd-v1.2.md` contains the original PRD v1.2 text.

---

## 1. Confirmed Functional Domain Traceability (Baseline Architecture)

The matrix below maps all confirmed requirements from the revised engineering specification across the **13 backend modules**, **20 PostgreSQL entities**, **OpenAPI endpoint groups**, and **HTML5/CSS3/React/Vite frontend modules**.

| Domain Area | Confirmed Requirement | Backend Module | Database Entities | Planned Endpoints | Frontend Module | Verification Method |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Identity & Verification** | Registration (`country_code`, `phone`), email verification, login, refresh rotation, user password reset | `identity`, `notifications` | `users`, `email_verification_tokens`, `password_reset_tokens`, `refresh_sessions` | `/auth/register`, `/auth/verify-email`, `/auth/login`, `/auth/refresh`, `/auth/forgot-password`, `/auth/reset-password` | `auth`, `onboarding` | `pytest` auth lifecycle, token expiry/rotation, rate-limit tests |
| **Identity & Verification** | Nigerian BVN/NIN + liveness, international verification fields, resumable onboarding, backend KYC gate | `kyc`, `audit` | `kyc_verifications`, `users` | `/kyc/status`, `/kyc/submit`, `/kyc/history` | `onboarding`, `settings` | `pytest` KYC gate `403` enforcement; Dojah sandbox integration test |
| **Salary Collection** | Dedicated virtual salary account, display/share details, informational `expected_salary_day`, salary identification & confirmation, duplicate protection | `collections`, `ledger`, `audit` | `virtual_accounts`, `salary_payments`, `webhook_events`, `ledger_journals`, `ledger_entries` | `/collections/virtual-account`, `/collections/salary-settings`, `/collections/salary-payments`, `/webhooks/paystack` | `dashboard`, `onboarding`, `transactions` | Paystack `test-bank` DVA test; `NON_SALARY_CREDIT` vs `CONFIRMED_SALARY` tests; duplicate webhook dedup tests |
| **Wallets** | Create/edit/archive (zero balance & no active rules), categories, optional savings target, activity & allocation history, gated wallet-to-salary movement, no external funding in v1 | `wallets`, `ledger`, `audit` | `wallets`, `ledger_entries` | `/wallets`, `/wallets/{id}`, `/wallets/{id}/activity`, `/wallets/{id}/move-to-salary` | `wallets`, `dashboard` | Delete restriction tests (`balance > 0` / active rule rejected); flag-gated wallet-to-salary tests |
| **Beneficiaries** | Create/manage, bank list & account lookup, masked account numbers, preserve history after removal | `beneficiaries`, `audit` | `beneficiaries` | `/beneficiaries/banks`, `/beneficiaries/resolve`, `/beneficiaries`, `/beneficiaries/{id}` | `beneficiaries` | Paystack bank resolve test; masking assertion; soft-delete history preservation test |
| **Split Rules** | Fixed (kobo) & percentage (bps), priority `1..10`, ascending + earlier-created tie-break, 1 rule per destination, draft review & confirmation, pause/resume/edit/delete | `rules`, `audit` | `allocation_rules` | `/rules`, `/rules/{id}/confirm`, `/rules/{id}/pause`, `/rules/{id}/resume` | `split-rules` | Constraint tests (1 rule/destination, priority `1..10`, draft cannot execute before confirm) |
| **Split Execution** | Auto-exec once per confirmed salary; manual `Run Now` on unallocated available funds; pending funds locked; skip insufficient (no partial); remainder in DVA wallet; `SUCCESSFUL` / `PARTIALLY_COMPLETED` / `FAILED` / `PENDING` outcomes | `allocation`, `ledger`, `payouts`, `notifications` | `split_executions`, `split_execution_funding_sources`, `split_execution_items`, `ledger_journals`, `ledger_entries` | `/allocations/run-now`, `/allocations/executions`, `/allocations/executions/{id}` | `dashboard`, `split-rules`, `transactions` | Deterministic math tests (`(orig * bps) // 10000`), concurrency lock tests, auto vs manual tests, skip-rule tests |
| **Transactions & Reporting** | Salary receipts, allocations, transfers, fees/refunds/reversals, search/filters, receipts, CSV & PDF statements | `ledger`, `collections`, `payouts` | `ledger_journals`, `ledger_entries`, `salary_payments`, `payout_transfers` | `/transactions`, `/transactions/{id}/receipt`, `/transactions/statements/export` | `transactions`, `wallets` | Filter/search tests; CSV & PDF export validation; balanced ledger invariant check |
| **Security & Controls** | Double-entry balanced atomic journals, kobo integers, webhook HMAC & out-of-order handling, pending reconciliation, compensating reversals, ownership checks, audit logs | `ledger`, `payouts`, `reconciliation`, `audit` | `webhook_events`, `payout_transfers`, `ledger_journals`, `audit_logs` | `/webhooks/paystack`, `/reconciliation/run` | `transactions`, `admin` | Unbalanced journal rejection test; out-of-order & duplicate reversal webhook tests; IDOR tests |
| **Administration** | Separate admin UI & auth + password reset, user/KYC/salary/wallet/beneficiary/rule/execution inspection, Admin test-pay-in (provider-confirmed), audit logs | `administration`, `identity`, `collections`, `audit` | `users`, `password_reset_tokens`, `salary_payments`, `audit_logs` | `/admin/auth/*`, `/admin/users`, `/admin/salary-payments`, `/admin/split-executions`, `/admin/test-payin`, `/admin/audit-logs` | `admin` | RBAC tests (`USER` blocked from `/admin/*`); Admin test-pay-in stays `PENDING_PROVIDER` until webhook confirmation |

---

## 2. Formal `FR-01` through `FR-33` Mapping Status

| FR ID Range | PRD v1.2 Requirement Text | Status |
| :--- | :--- | :--- |
| `FR-01` – `FR-33` | Exact verbatim mapping pending `docs/paysplit-prd-v1.2.md` | **PENDING (`docs/paysplit-prd-v1.2.md` missing)** |

> **Action Required:** Place the original PRD v1.2 text at `docs/paysplit-prd-v1.2.md` so each individual `FR-01` through `FR-33` clause can be mapped row-by-row and verified against acceptance criteria.
