# Six-Day MVP Implementation Plan — PaySplit

> **Timeline:** 6 Days from Implementation Start (after PRD placement & architecture approval)  
> **Architecture:** Python + FastAPI Modular Monolith (13 Modules) + PostgreSQL + HTML5/CSS3/React/Vite SPA

---

## Day 1 — Backend Foundation, Schema Migrations, Identity, KYC Gate & Audit
- **Goal:** Running FastAPI service connected to PostgreSQL with Alembic migrations, Auth/Password Reset, Email Verification, KYC Gate, and Audit Trails.
- **Tasks:**
  1. Initialize `backend/` (`pyproject.toml`/venv, Pydantic settings with `sk_live_` fail-closed startup guard, SQLAlchemy async engine, Alembic).
  2. Create initial migration for all 19 entities, PostgreSQL enums, `BIGINT` kobo columns, partial unique indexes (`AUTOMATIC` split per salary, 1 active rule per destination), and `CHECK` constraints.
  3. Implement `identity` & `notifications` modules: user registration (`country_code`, `phone`), Argon2id hashing, JWT access + rotated hashed refresh tokens, email verification, and user/admin password reset via Brevo/Resend sandbox adapter.
  4. Implement `kyc` & `audit` modules: Dojah sandbox adapter (Nigerian BVN/NIN + liveness, extensible international fields), resumable onboarding state, `require_eligible_user` gate, and immutable `audit_logs`.
- **Verification Gate:** `pytest` passes for auth, password reset, KYC `403` gate, and OpenAPI schema generation (`/openapi.json`).

## Day 2 — Double-Entry Ledger, Wallets, Beneficiaries, Rules & Allocation Engine
- **Goal:** Mathematically verified double-entry ledger and deterministic automatic/manual split engine.
- **Tasks:**
  1. Implement `ledger` module: system control wallets seeding, atomic `post_journal()` verifying $\sum \text{DEBIT} == \sum \text{CREDIT}$, `SELECT ... FOR UPDATE` row locking, and `post_reversal_journal()`.
  2. Implement `wallets` module: CRUD with categories, optional savings target, delete guards (`balance_kobo == 0`, no active rules), activity history, and feature-flagged `move-to-salary` stub (`disabled` unless operating model confirmed).
  3. Implement `beneficiaries` module: Paystack bank directory + `/bank/resolve` lookup, masked account responses, soft-delete preserving history.
  4. Implement `rules` & `allocation` modules:
     - `DRAFT -> ACTIVE` confirmation workflow, priority `1..10`, `FIXED`/`PERCENTAGE` (`bps`), 1 rule per destination.
     - `AUTOMATIC` (at most 1 per confirmed salary) and `MANUAL` (`Run Now` with `Idempotency-Key` & `split_execution_funding_sources` tracking).
     - Deterministic order (`priority ASC, created_at ASC, id ASC`), percentage on original salary, insufficient-funds skip without partial allocation, and execution outcome states (`PENDING`, `SUCCESSFUL`, `PARTIALLY_COMPLETED`, `FAILED`).
- **Verification Gate:** Comprehensive `pytest` suite covering unbalanced-journal rejection, auto vs. manual `Run Now`, non-reuse of pending funds, tie-breaking, skipping, and concurrency locks.

## Day 3 — Collections (Paystack DVA), Salary Confirmation & Webhook Deduplication
- **Goal:** Verified users provision a Paystack `test-bank` DVA and confirmed salary credits trigger atomic automatic splits.
- **Tasks:**
  1. Implement `collections` module: DVA provisioning/display, informational-only `expected_salary_day`, credit classification (`CONFIRMED_SALARY` vs `NON_SALARY_CREDIT`), and `salary_payments` persistence.
  2. Implement `POST /api/v1/webhooks/paystack` with raw-body `HMAC-SHA512` verification and `webhook_events` deduplication.
  3. Wire `charge.success` -> salary confirmation -> `SALARY_CONFIRMED` ledger journal -> automatic split execution.
  4. Build CSV & PDF statement/receipt generation endpoints in `ledger` / `transactions`.
- **Verification Gate:** Replayed/duplicate webhooks produce zero duplicate credits or splits; non-salary credits do not auto-split; CSV/PDF exports validate cleanly.

## Day 4 — Payouts, Out-of-Order Webhooks, Reversals, Reconciliation & Administration
- **Goal:** End-to-end outbound payouts, pending reconciliation, and separate Admin experience.
- **Tasks:**
  1. Implement `payouts` module: Paystack `POST /transfer` with `idempotency_reference`, OTP/pending handling, `transfer.success`/`failed`/`reversed` webhook handlers with monotonic state transitions and compensating reversal journals (`reversal_journal_id UNIQUE`).
  2. Implement `reconciliation` module: verify stuck `INITIATED`/`OTP_REQUIRED`/`PENDING` transfers via `GET /transfer/verify/{reference}`.
  3. Implement `administration` module: separate Admin auth + password reset, inspection endpoints (users, KYC, salary payments, wallets, beneficiaries, rules, split executions, audit logs), and **Admin test-pay-in** awaiting authoritative provider confirmation.
- **Verification Gate:** `pytest` passes for out-of-order webhooks, duplicate reversal protection, pending transfer reconciliation, Admin RBAC isolation, and Admin test-pay-in provider confirmation flow.

## Day 5 — Semantic HTML5 + CSS3 + JavaScript + React + Vite Frontend
- **Prerequisites:** Install `node` and `npm`; review supplied **Figma screenshots** prior to detailed visual styling.
- **Goal:** Accessible, responsive, styled React SPA integrating with FastAPI OpenAPI endpoints via dedicated `src/services/*` modules.
- **Tasks:**
  1. Initialize `frontend/` with Vite + React (JavaScript), semantic HTML5 structure, and organized CSS3 (`tokens.css`, `base.css`, `layout.css`, `components.css`, `animations.css`).
  2. Implement `src/services/` API modules aligned to OpenAPI.
  3. Build UI modules: `auth` (login/register/verify/reset), `onboarding` (resumable KYC + DVA setup), `dashboard`, `wallets`, `beneficiaries`, `split-rules` (draft -> review & confirm -> pause/resume), `transactions` (filters, receipts, CSV/PDF download), `settings`, and separate `admin` portal.
- **Verification Gate:** `npm run build` succeeds cleanly; end-to-end UI walkthrough verified against local FastAPI + PostgreSQL.

## Day 6 — Live Sandbox Verification, Security Hardening & Free-Tier Deployment
- **Goal:** Full sandbox verification, security audit, and deployment on Neon + Render + Vercel.
- **Tasks:**
  1. Run live sandbox smoke tests (Dojah sandbox, Paystack Test Mode DVA & Transfers, Brevo/Resend sandbox) with real sandbox keys in `.env`.
  2. Security check: IDOR tests across users/admin, KYC bypass tests, sanitized logs (no BVN/NIN/secrets), live-key startup block test.
  3. Deploy PostgreSQL (**Neon**), FastAPI (**Render**), React SPA (**Vercel**); configure Paystack test webhook URL.
  4. Finalize runbook and verify `FR-01..FR-33` traceability against `docs/paysplit-prd-v1.2.md`.
- **Verification Gate:** Deployed sandbox environment verified end-to-end with zero fabricated test claims.
