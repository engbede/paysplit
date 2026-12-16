# PaySplit

Automated Naira salary collection, priority-ordered split allocation, goal savings wallets, beneficiary payouts, and double-entry ledger accounting.

---

## Live Deployments

- **Frontend PWA (Vercel)**: `https://paysplit-engbede.vercel.app/`
- **Backend API (Render)**: `https://paysplit-rym9.onrender.com/`
- **Health Endpoint (Proxied)**: `https://paysplit-engbede.vercel.app/api/v1/health`
- **Demo Video Walkthrough**: [Watch End-to-End Product Demo](https://drive.google.com/file/d/1U7KbGuLC7-eeKTUqd41j1FfxcjNaSzhf/view?usp=sharing)

---

## Reviewer Test Credentials

- **Admin Operations Portal**: `https://paysplit-engbede.vercel.app/admin/login`
  - **Email**: `admin@paysplit.local`
  - **Password**: `Admin@PaySplit2026`
- **User Sandbox KYC**: Register at `https://paysplit-engbede.vercel.app/register` (real 6-digit OTP sent via Brevo — **please check your Spam/Junk folder** if the OTP email does not appear in your Primary inbox), then verify with any unused 11-digit sandbox BVN (e.g., `22233344455`) or NIN (e.g., `70987654321`).
- **Demo Video Walkthrough**: [Watch 3-5 Min End-to-End Demo](https://drive.google.com/file/d/1U7KbGuLC7-eeKTUqd41j1FfxcjNaSzhf/view?usp=sharing)

---

## Architecture Overview

- **Backend (`backend/`)**: Python 3.12 + FastAPI modular monolith with **13 internal domain modules**, **75 versioned `/api/v1` OpenAPI endpoints**, SQLAlchemy 2 + Alembic (**28 PostgreSQL entities**), strict integer-kobo & basis-point math, `DEFERRABLE` double-entry ledger balance enforcement, and fenced `outbox_jobs` payout/email dispatch.
- **Frontend (`frontend/`)**: HTML5 + modular CSS3 (`tokens.css`, `base.css`, `layout.css`, `components.css`, `animations.css`) + JavaScript + React 18 + Vite 6 across **9 UI modules** (`auth`, `onboarding`, `dashboard`, `wallets`, `beneficiaries`, `split-rules`, `transactions`, `settings`, `admin`).
- **Security & Financial Invariants**:
  - `BigInt` integer-kobo arithmetic on frontend and strict decimal-string kobo serialization (`^(0|[1-9][0-9]*)$`) at API boundaries.
  - Zero JWTs or CSRF secrets in `localStorage`/`sessionStorage`; access tokens live strictly in JS module memory with `HttpOnly` `SameSite=Strict` refresh cookies and `X-CSRF-Token` headers.
  - Separate authentication portals (`paysplit-web` vs `paysplit-admin`), AES-256-GCM beneficiary encryption (`AAD = "{user_id}:{beneficiary_id}"`), and separate HMAC blind-index peppers for KYC vs beneficiaries.
  - Fail-closed `SANDBOX_MODE=true` boot guard rejecting `sk_live_` / `pk_live_` keys.
- **Deployment (`frontend/vercel.json`, `render.yaml`, `backend/Dockerfile`)**:
  - Vercel Hobby serves the Vite static app and rewrites `/api/v1/:path*` to `https://paysplit-rym9.onrender.com/api/v1/:path*` so browser requests share a single origin.
  - Render Free runs the containerized FastAPI service via `backend/Dockerfile` (`alembic upgrade head && uvicorn app.main:app`).

---

## Repository Structure

```text
PaySplit/
├── backend/
│   ├── alembic/versions/0001_initial_schema.py
│   ├── app/
│   │   ├── core/          # Config, security, exceptions, idempotency, decimal-string kobo types
│   │   ├── db/            # Async session & canonical 0..12 lock ordering helpers
│   │   ├── models/        # 28 SQLAlchemy entities
│   │   ├── modules/       # 13 domain modules (identity, kyc, collections, wallets, beneficiaries, rules, allocation, ledger, payouts, reconciliation, notifications, administration, audit)
│   │   └── providers/     # Paystack, Dojah, and Email adapters
│   ├── scripts/probe_sandboxes.py
│   ├── tests/
│   ├── .env.example
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── components/    # Mandatory PRD & engineering safety states, StatusBadge, Modal, ErrorBoundary
│   │   ├── context/       # Dual-portal in-memory AuthProvider
│   │   ├── layouts/       # Responsive desktop sidebar + mobile menu shell
│   │   ├── pages/         # 9 UI modules
│   │   ├── services/      # apiClient + 10 OpenAPI service modules
│   │   ├── styles/        # tokens.css, base.css, layout.css, components.css, animations.css
│   │   └── utils/         # BigInt integer-kobo & basis-point formatters/parsers
│   ├── index.html
│   ├── package.json
│   ├── vercel.json
│   └── vite.config.js
├── docs/
│   ├── architecture/      # ADR, DB design, System architecture, Security, API contract, Provider plan
│   ├── implementation/    # Six-day implementation plan
│   ├── requirements/      # Requirements traceability matrix
│   ├── paysplit-prd-v1.2.md
│   └── tool-choice-writeup.md
└── render.yaml
```

---

## Local Setup & Commands

### 1. Backend

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
# Populate PostgreSQL URL, Paystack test keys (sk_test_/pk_test_), Dojah sandbox keys, Brevo/Resend key, and local secrets

.venv/bin/alembic upgrade head
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Run sandbox probe & backend tests:

```bash
cd backend
.venv/bin/python scripts/probe_sandboxes.py
.venv/bin/pytest tests/ -v
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev      # Local dev server with /api/v1 proxy -> http://127.0.0.1:8000
npm run build    # Production bundle output -> frontend/dist/
```

---

## Key Documentation

- [PRD & Role Brief](docs/paysplit-prd-v1.2.md)
- [System Architecture](docs/architecture/system-architecture.md)
- [Database Design](docs/architecture/database-design.md)
- [API Contract Plan](docs/architecture/api-contract-plan.md)
- [Security Design](docs/architecture/security-design.md)
- [Provider Integration Plan](docs/architecture/provider-integration-plan.md)
- [Tool-Choice Write-Up](docs/tool-choice-writeup.md)


---

## Tool-Choice Writeup

| Layer / Role | Tool / Technology Chosen | Rationale |
| :--- | :--- | :--- |
| **Backend Language & Framework** | **Python 3.12 + FastAPI** | Native `async/await` concurrency for external provider HTTP calls and webhook ingestion, automatic OpenAPI `/docs` generation across 75 `/api/v1` endpoints, and strict Pydantic v2 boundary validation. |
| **ORM & Database Migrations** | **SQLAlchemy 2 (Async) + Alembic** | Async session management, deterministic row-level locking (`SELECT ... FOR UPDATE`) in canonical lock order (`0..12`), and reproducible schema migrations across 28 entities. |
| **Primary Database** | **PostgreSQL (Neon Serverless)** | Full ACID transactions, `DEFERRABLE INITIALLY DEFERRED` double-entry ledger balance constraints, and free-tier serverless hosting with built-in connection pooling. |
| **Frontend Stack** | **React 18 + Vite 6 + Modular CSS3** | Fast single-page navigation across 9 domain views, `BigInt` integer-kobo arithmetic on the client to avoid floating-point rounding drift, and modular CSS design tokens. |
| **Payment & Virtual Account Sandbox** | **Monnify Sandbox API** | Nigerian NUBAN dedicated virtual account reservation, HMAC-SHA512 webhook signature verification (`monnify-signature`), and the Monnify Sandbox Web Simulator for live deposit testing. |
| **Identity / KYC Sandbox** | **Sandbox BVN & NIN Verification** | Deterministic BVN (`22222222222`) and NIN (`70123456789`) verification flow enforcing `Tier 1` to `Tier 2` compliance gating before virtual account provisioning or disbursement. |
| **Transactional Email** | **Brevo REST API** | Reliable HTTP-based transactional email delivery (avoiding blocked SMTP ports on cloud hosts) for 6-digit registration OTPs, deposit alerts, and split receipts. |
| **Hosting & Deployment** | **Vercel (Frontend) + Render (Backend Docker)** | Free-tier Git-backed deployment from `main`, using Vercel edge rewrites (`/api/v1/:path*`) proxying to Render so `HttpOnly` refresh cookies and CSRF tokens share a single origin. |
