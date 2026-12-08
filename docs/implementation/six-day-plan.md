# Six-Day MVP Implementation Plan — PaySplit

> **Timeline:** 6 Days from Implementation Start (after Architecture Approval)  
> **Scope:** Sandbox/Test Mode MVP (FR-01 through FR-33, pending PRD v1.2 verification)

---

## Day 1 — Foundation, Database Schema, Auth & KYC Gate
- **Goal:** Runnable FastAPI backend connected to PostgreSQL with migrations, auth, email verification, KYC gate, and audit logging.
- **Tasks:**
  1. Initialize `backend/` Python virtual environment, FastAPI app, Pydantic settings (with `sk_live_` startup safety block), structured logging, and Alembic.
  2. Create initial PostgreSQL migrations for all 16 core entities (enums, `BIGINT` kobo columns, `CHECK` constraints, `UNIQUE` idempotency keys).
  3. Implement `identity` module: register, Argon2id hash, login, JWT access + hashed refresh rotation, email verification token flow, and `EmailProvider` (Brevo sandbox adapter + test double).
  4. Implement `kyc` module: Dojah sandbox adapter, masked/hashed ID storage, `require_eligible_user` dependency, and `audit_logs` helper.
- **Verification Gate:** `pytest` auth + email verification + KYC gate tests pass; OpenAPI `/docs` renders cleanly; unverified users receive `403` on protected routes.

## Day 2 — Double-Entry Ledger, Wallets, Beneficiaries & Deterministic Split Engine
- **Goal:** Core financial engine proven mathematically sound with strict unit & concurrency tests.
- **Tasks:**
  1. Implement `ledger` module: system control wallets seeding, `post_journal()` enforcing `SUM(debit) == SUM(credit)`, `SELECT ... FOR UPDATE` row locking, and `post_reversal_journal()`.
  2. Implement `wallets` & `beneficiaries` CRUD (ownership-scoped, Paystack recipient creation hook).
  3. Implement `allocation_rules` CRUD (`FIXED` kobo / `PERCENTAGE` bps, `priority`, active toggle, validation).
  4. Implement `allocation` engine:
     - Deterministic ordering (`priority ASC, created_at ASC, id ASC`)
     - Percentage on **original confirmed salary** (`(net_kobo * bps) // 10000`)
     - Skip rule without partial allocation when `target_kobo > remaining_kobo`
     - `split_executions.salary_payment_id UNIQUE` idempotency
- **Verification Gate:** Exhaustive `pytest` suite covering fixed + percentage combinations, tie-breaking, insufficient-funds skipping, remainder retention, balanced ledger assertions, and concurrent split attempts.

## Day 3 — Paystack DVA Collections & Idempotent Salary Webhook Ingestion
- **Goal:** Verified users can get a Paystack `test-bank` DVA and confirmed inflows trigger automatic atomic salary splits.
- **Tasks:**
  1. Implement Paystack HTTP client (`httpx.AsyncClient`) for Customer + DVA creation (`preferred_bank: "test-bank"`).
  2. Implement `POST /api/v1/webhooks/paystack` with raw-body `HMAC-SHA512` verification and `webhook_events` deduplication.
  3. Wire `charge.success` -> `salary_payments` creation (`UNIQUE (provider, provider_reference)`) -> Salary Confirmed ledger journal -> automatic Split Execution.
  4. Verify live sandbox DVA creation and webhook flow via `ngrok` + Paystack Test Mode (once sandbox credentials are provided).
- **Verification Gate:** Duplicate/replayed `charge.success` webhooks produce zero duplicate credits or splits; invalid signatures return `401` and leave ledger untouched.

## Day 4 — Outbound Transfers, Reversals & Pending Reconciliation
- **Goal:** External beneficiary payouts execute idempotently, handle `otp`/`pending`/`success`/`failed`/`reversed`, and reconcile stuck transactions.
- **Tasks:**
  1. Implement `payouts` dispatcher calling Paystack `POST /transfer` with `idempotency_reference` and handling `otp` (`POST /transfer/finalize_transfer` in test mode) / `pending` / `success`.
  2. Implement `transfer.success`, `transfer.failed`, and `transfer.reversed` webhook handlers with monotonic state transitions and compensating reversal journals.
  3. Implement `reconciliation` service + admin/cron endpoint querying stuck `INITIATED` / `OTP_REQUIRED` / `PENDING` transfers via `GET /transfer/verify/{reference}`.
- **Verification Gate:** Tests pass for out-of-order webhooks, duplicate reversal webhooks (single compensating credit only), and pending transfer recovery via reconciliation.

## Day 5 — React + JavaScript Frontend (Vite SPA)
- **Goal:** Clean, functional React JS UI covering all user and admin sandbox workflows.
- **Prerequisite:** Install `node` and `npm` in the development environment.
- **Tasks:**
  1. Initialize Vite + React (JavaScript) app in `frontend/`, configure API client against FastAPI OpenAPI endpoints.
  2. Build Auth & Email Verification screens + KYC/Liveness submission status view.
  3. Build Dashboard: DVA account card, internal Wallets & Ledger transaction history (formatted from kobo to ₦), Beneficiaries CRUD, Allocation Rules builder (priority, fixed/percentage).
  4. Build Salary Payments & Split Execution breakdown view (showing `APPLIED` vs `SKIPPED_INSUFFICIENT_FUNDS`, payout transfer statuses, and Admin reconciliation trigger).
- **Verification Gate:** Frontend builds cleanly (`npm run build`), manually walked through end-to-end against local FastAPI + PostgreSQL.

## Day 6 — End-to-End Sandbox Verification, Hardening & Free-Tier Deployment
- **Goal:** Full integration verification, security check, and live sandbox deployment on free-tier services.
- **Tasks:**
  1. Run full backend test suite + live sandbox smoke tests (Dojah sandbox, Paystack test DVA & transfer, Brevo/Resend sandbox).
  2. Security checklist pass: verify no raw secrets/BVN/NIN in logs, IDOR tests across two users, KYC bypass attempts return `403`, live-key startup guard verified.
  3. Deploy PostgreSQL on **Neon**, FastAPI on **Render**, and React SPA on **Vercel**; configure Paystack test webhook URL to Render endpoint.
  4. Finalize `README.md` runbook, OpenAPI docs check, and assessment walkthrough notes.
- **Verification Gate:** Live sandbox URL responds, end-to-end test flow passes on deployed sandbox stack, all test results documented honestly without mocked claims.
