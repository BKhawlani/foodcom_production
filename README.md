# Foodcom — Corporate & Recruitment Platform

A multilingual corporate website and integrated business administration platform for a catering company, combining an AI-assisted Applicant Tracking System (ATS), an internal operations portal, and a Content Management System (CMS) currently under development.

**Live website:** [foodcom.engbashar.com](https://foodcom.engbashar.com) · **Status:** Deployed core platform; active development

## Overview

Foodcom is a full-stack project that connects public-facing digital experiences with internal business workflows. The platform brings recruitment, job publishing, candidate management, AI-assisted résumé extraction, and customer inquiries into a unified administration environment.

The architecture separates the public website, administration portal, backend API, background processing, and persistent storage. It is designed to evolve as the company's operational needs grow.

## Platform capabilities

### Applicant Tracking System (ATS)

An end-to-end recruitment workflow connecting the public careers page with the HR administration portal.

- Job listings and online applications with PDF résumé uploads.
- Candidate records, applications, status history, and interview management.
- Asynchronous, multilingual résumé extraction using AI, with structured output validation.
- Database-backed job queue, retry handling, processing history, and AI provider fallback.
- Candidate search, filtering, and role-based recruitment workflows.

The AI pipeline assists recruiters by extracting structured information from résumés. Hiring decisions remain with human recruiters.

```mermaid
flowchart LR
    A[Careers page] --> B[Validated application]
    B --> C[Persistent job queue]
    C --> D[AI extraction worker]
    D --> E[Schema validation]
    E --> F[Candidate records]
    F --> G[HR administration portal]
```

### Content Management System (CMS) — in development

A custom CMS is being developed to let authorized staff manage corporate website content without editing source code.

- Structured content editing for the home, careers, and contact pages, plus shared branding and footer content.
- Multilingual editing for Arabic, English, Turkish, and Indonesian.
- Draft revisions, editing permissions, and revision history.
- Media library, image replacement, responsive cropping, and focal-point controls.
- Protected previews and a planned controlled static publishing workflow.

CMS development and preview work are ongoing; these features are not presented as fully released in the current production repository. The publishing workflow is still being developed.

### Corporate website and administration

- Responsive, localized public website with Arabic right-to-left support.
- Careers and contact forms integrated with the backend.
- Customer inquiry management, assignment, internal notes, and status tracking.
- Centralized authentication, role-based access control (RBAC), and audit logging for administrative workflows.

## System architecture

Foodcom uses a **modular monolith** for its backend, with an independent worker for asynchronous AI processing. The components are containerized and deployed using Docker Compose on AWS EC2, with Nginx as the reverse proxy and Cloudflare at the edge.

```mermaid
flowchart TD
    U[Website visitors] --> CF[Cloudflare]
    S[Authorized staff] --> CF
    CF --> N[Nginx reverse proxy]
    N --> W[Astro corporate website]
    N --> P[React administration portal]
    N --> A[FastAPI modular backend]
    A --> DB[(PostgreSQL)]
    A --> FS[(Private file storage)]
    DB <--> Q[Background AI worker]
    Q --> FS
    Q --> AI[Gemini / NVIDIA AI providers]
    P -.-> CMS[CMS in development]
    CMS -.-> W
```

Key engineering decisions:

- **Modular backend:** separates recruitment, identity, and inquiries within one API rather than introducing unnecessary distributed-service complexity.
- **Asynchronous AI processing:** keeps external model calls outside the application submission request and supports durable retries.
- **Static frontend:** Astro delivers public content while APIs provide dynamic recruitment and contact workflows.
- **Security by design:** authenticated administrative sessions, scoped permissions, audit trails, private résumé storage, rate limiting, and Cloudflare Turnstile for public forms.
- **Containerized deployment:** separates the website, portal, API, worker, database, and reverse proxy into independently managed services.

## Technology stack

| Layer | Technologies |
| :--- | :--- |
| Public website | Astro, TypeScript |
| Administration portal | React, TypeScript, Vite |
| Backend API | Python, FastAPI |
| Database & migrations | PostgreSQL 17, SQLAlchemy, Alembic |
| AI processing | Google Gemini, NVIDIA AI APIs, database-backed worker |
| Deployment | Docker, Docker Compose, Nginx, AWS EC2 |
| Edge & security | Cloudflare, TLS, Turnstile, RBAC |
| Testing | Pytest, Playwright |

## Repository structure

```text
foodcom_production/
├── Foodcom_website/              # Multilingual Astro website
├── ATS_system/                   # React administration portal
├── Backend/                      # FastAPI API, database and AI worker
├── Documentation/                # Architecture and engineering documentation
├── production/                   # Production infrastructure configuration
├── docker-compose.production.yml # Container orchestration
└── DEPLOYMENT.md                 # Deployment guide
```

## Engineering documentation

- [Backend local setup](Backend/docs/LOCAL-SETUP.md)
- [Backend architecture](Backend/docs/ARCHITECTURE.md)
- [API reference](Backend/docs/API-REFERENCE.md)
- [Administration portal](ATS_system/README.md)
- [Corporate website](Foodcom_website/README.md)
- [Deployment guide](DEPLOYMENT.md)

Use isolated development services and environment configuration when running the project locally. Do not use production credentials or recruitment data in demos or tests.

## My role

**Bashar Alkhawlani — Full-stack developer**

My work spans system architecture, UI development, backend and database design, ATS and AI pipeline integration, deployment, and the ongoing CMS implementation.

Foodcom remains an actively evolving platform, with continued development focused on content management, operational workflows, and system reliability.
