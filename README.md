# PaySplit

> **Sandbox & Assessment Disclaimer:** PaySplit is currently in **architecture and design initialization** for a 6-day MVP assessment. All financial operations are designed exclusively for **sandbox/test mode** (`NGN` kobo). PaySplit does **not** process real money and is **not** production-ready.

PaySplit is a salary allocation platform that enables KYC-verified users to receive confirmed salary deposits into dedicated virtual collection accounts and automatically distribute funds across internal Wallets and external Beneficiaries using deterministic fixed-amount and percentage-based rules.

---

## Architecture Overview

Following [ADR-001](docs/architecture/architecture-decision-record.md), PaySplit uses a **Modular Monolith** architecture rather than a premature Python + Go microservice split:

- **Frontend:** React + JavaScript (Vite SPA) — *not yet implemented; awaiting architecture approval*
- **Backend:** Python 3.14 + FastAPI (Modular Monolith with isolated `ledger`, `allocation`, `payouts`, `reconciliation`, `kyc`, and `audit` domain boundaries)
- **Database:** PostgreSQL (`BIGINT` kobo amounts, double-entry ledger, row-level locking, ACID transactions)
- **API Docs:** Native OpenAPI 3.1 (via FastAPI)
- **Sandbox Providers:** Paystack Test Mode (DVA & Transfers), Dojah Sandbox (BVN/NIN & Liveness), Brevo/Resend Sandbox (Transactional Email)

---

## Repository Structure

```text
PaySplit/
├── .env.example
├── .gitignore
├── README.md
├── backend/                              # FastAPI modular monolith (to be implemented after approval)
├── frontend/                             # React + JavaScript SPA (to be implemented on Day 5)
└── docs/
    ├── architecture/
    │   ├── architecture-decision-record.md
    │   ├── system-architecture.md
    │   ├── database-design.md
    │   ├── security-design.md
    │   └── provider-integration-plan.md
    └── implementation/
        └── six-day-plan.md
```

---

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [Architecture Decision Record](docs/architecture/architecture-decision-record.md) | Stack evaluation (Python/FastAPI vs. Go), ledger representation, provider & hosting ADRs |
| [System Architecture](docs/architecture/system-architecture.md) | Domain modules, end-to-end flows, and mapping of all 14 financial requirements |
| [Database Design](docs/architecture/database-design.md) | Entities, relationships, constraints, double-entry postings, and state machines |
| [Security Design](docs/architecture/security-design.md) | Auth, KYC gate, IDOR prevention, HMAC webhook verification, PII & audit trails |
| [Provider Integration Plan](docs/architecture/provider-integration-plan.md) | Verified sandbox capabilities, credentials, fees, and free-tier limits |
| [Six-Day Implementation Plan](docs/implementation/six-day-plan.md) | Day-by-day MVP schedule, verification gates, and blockers |

---

## Prerequisites & Local Tooling Status

Before starting Day 1 implementation:
1. **PostgreSQL** (local PostgreSQL or Neon free-tier branch) — *Note: `psql` and `docker` are not currently installed in the local shell environment.*
2. **Node.js & npm** — *Note: `node`/`npm` are not currently installed in the local shell environment (required for Day 5 React frontend).*
3. **Python 3.14+** (installed locally) + virtual environment (`venv`).
4. **Sandbox API Credentials:** Paystack Test keys (`sk_test_...`), Dojah Sandbox keys, and Brevo/Resend API key (see `.env.example`).
5. **PaySplit PRD v1.2 (FR-01 through FR-33):** Needs to be placed in `docs/requirements/` or confirmed prior to endpoint implementation so every numbered FR requirement is explicitly mapped and verified.

---

## Current Status

- [x] Workspace initialized (`PaySplit/`) with Git (`main`)
- [x] Architecture discovery & documentation completed
- [ ] Architecture sign-off from stakeholder
- [ ] Day 1–6 implementation
