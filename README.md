# PaySplit

> **Sandbox & Assessment Disclaimer:** PaySplit is currently in **architecture and design initialization** for the Talent Nation Full Stack Engineer assessment (6-day MVP deadline). All financial operations are designed exclusively for **sandbox/test mode** (`NGN` kobo). PaySplit does **not** process real money and is **not** production-ready.

PaySplit is a salary allocation platform that enables KYC-verified users to receive confirmed salary deposits into dedicated virtual collection accounts and automatically or manually distribute available unallocated funds across internal Wallets and external Beneficiaries using deterministic fixed-amount and percentage-based rules.

---

## Approved Technology Direction

- **Frontend:** Semantic HTML5, CSS3, JavaScript, React, Vite
- **Backend:** Python 3.14, FastAPI, SQLAlchemy, Alembic, Pydantic, OpenAPI 3.1
- **Architecture:** Modular Monolith with **13 isolated internal domain modules** (`identity`, `kyc`, `collections`, `wallets`, `beneficiaries`, `rules`, `allocation`, `ledger`, `payouts`, `reconciliation`, `notifications`, `administration`, `audit`)
- **Database:** PostgreSQL (`BIGINT` NGN kobo, `percentage_bps`, immutable double-entry ledger, row-level locking, ACID transactions)
- **Sandbox Providers:** Paystack Test Mode (DVA, bank lookup & transfers), Dojah Sandbox (BVN/NIN & liveness), Brevo/Resend Sandbox (transactional email)

---

## Repository Structure

```text
PaySplit/
├── .env.example
├── .gitignore
├── README.md
├── backend/                              # FastAPI modular monolith (Day 1 implementation next)
├── frontend/                             # HTML5/CSS3/JS/React/Vite SPA (Day 5, pending Figma review)
└── docs/
    ├── architecture/
    │   ├── architecture-decision-record.md
    │   ├── system-architecture.md
    │   ├── database-design.md
    │   ├── security-design.md
    │   ├── provider-integration-plan.md
    │   └── api-contract-plan.md
    ├── implementation/
    │   └── six-day-plan.md
    └── requirements/
        └── requirements-traceability.md
```

---

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [Architecture Decision Record](docs/architecture/architecture-decision-record.md) | Stack decisions (13-module monolith, integer kobo, automatic vs manual execution, HTML5/CSS3/React/Vite, hosting) |
| [System Architecture](docs/architecture/system-architecture.md) | 13 internal module boundaries, automatic vs manual `Run Now` execution, authoritative provider confirmation, frontend structure |
| [Database Design](docs/architecture/database-design.md) | 19 entities, relationships, partial unique indexes, constraints, double-entry postings, state machines |
| [Security Design](docs/architecture/security-design.md) | Auth, password reset, KYC gate, IDOR & Admin RBAC, HMAC webhook verification, PII masking, audit logs |
| [Provider Integration Plan](docs/architecture/provider-integration-plan.md) | Verified sandbox capabilities, bank lookup, fees, free-tier limits, adapter discipline |
| [API Contract Plan](docs/architecture/api-contract-plan.md) | OpenAPI 3.1 endpoint groups across all 13 modules |
| [Requirements Traceability](docs/requirements/requirements-traceability.md) | Functional baseline traceability & `FR-01..FR-33` status (pending `docs/paysplit-prd-v1.2.md`) |
| [Six-Day Implementation Plan](docs/implementation/six-day-plan.md) | Day-by-day MVP execution sequence & verification gates |

---

## Current Status & Open Blockers

- [x] Workspace initialized (`PaySplit/`) on Git branch `main`
- [x] Revised architecture, database, security, API contract, provider, and six-day documentation updated
- [ ] Supply `docs/paysplit-prd-v1.2.md` for complete `FR-01`–`FR-33` traceability
- [ ] Confirm PostgreSQL (`DATABASE_URL`) and sandbox API credentials (`.env`)
- [ ] Install `node` / `npm` locally prior to Day 5 frontend build & review Figma screenshots
- [ ] Begin Day 1 backend implementation
