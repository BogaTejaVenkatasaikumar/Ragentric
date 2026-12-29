# AgentForge Architecture & Technical Specification

## 1. System Overview

AgentForge is a multi-tenant AI agent SaaS platform built for non-technical business leaders. Its core promise is:

> **Choose an agent. Add your knowledge. Deploy it anywhere.**

The platform hides AI infrastructure complexities (embeddings, vector retrieval, prompt engineering, inference orchestration, token management, and widget sandboxing) behind an intuitive, beginner-friendly UI.

---

## 2. High-Level Architecture Diagram

```
+-----------------------------------------------------------------------------------------+
|                                    CLIENT LAYER                                         |
|                                                                                         |
|  +--------------------------------+                  +-------------------------------+  |
|  |     AgentForge Web Console     |                  |   Customer Website Embed      |  |
|  |    (React, TypeScript, Vite)   |                  |   (<script src="widget.js">)  |  |
|  +--------------------------------+                  +-------------------------------+  |
+-----------------------------------^----------------------------------^------------------+
                                    |                                  |
                                    | REST (JSON / JWT)                | Widget Sessions
                                    v                                  v
+-----------------------------------------------------------------------------------------+
|                                  FASTAPI GATEWAY                                        |
|                                                                                         |
|  +---------------------+  +---------------------+  +---------------------------------+  |
|  | /api/v1/auth        |  | /api/v1/companies   |  | /api/v1/templates (Public)      |  |
|  | /api/v1/agents      |  | /api/v1/knowledge   |  | /api/v1/admin (Privileged)      |  |
|  | /api/v1/deployments |  | /api/v1/usage       |  | /api/v1/widget (Sandboxed)      |  |
|  +---------------------+  +---------------------+  +---------------------------------+  |
+-----------------------------------^-----------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------------------------+
|                                SHARED AGENT RUNTIME                                     |
|                                                                                         |
|   1. Authenticate caller / widget session token                                         |
|   2. Resolve authorized agent and workspace (Strict tenant isolation)                    |
|   3. Enforce publication status and monthly quota guardrails                            |
|   4. Retrieve approved knowledge (Documents & FAQs) via server-side indexing            |
|   5. Call AI Provider (OpenAI GPT-4o-mini / Local Grounded Fallback Engine)             |
|   6. Enforce honest grounding: never hallucinate prices/policies; fallback if missing  |
|   7. Record usage events, token consumption, latency, and conversation audit trails     |
+-----------------------------------^----------------------------------^------------------+
                                    |                                  |
                   +----------------v---------------+  +---------------v----------------+
                   |       DATABASE LAYER           |  |          AI PROVIDER           |
                   |   PostgreSQL / SQLite          |  |  OpenAI API (GPT-4o-mini)      |
                   |   SQLAlchemy 2.0 ORM           |  |  + Deterministic Grounded      |
                   |   Row-Level / Multi-Tenant     |  |    Fallback Provider           |
                   +--------------------------------+  +--------------------------------+
```

---

## 3. Core Subsystems

### A. Dynamic Marketplace & Admin Template Engine
- Templates are stored as database records (`agent_templates` table) with structured metadata: category, description, required knowledge sources, default prompts, fallback messages, icon, and runtime handler.
- Platform administrators can author, publish, unpublish, and archive templates via `/admin/agent-templates`.
- Publishing a supported template makes it appear **immediately** on `/agents` without frontend redeployment.
- Unsupported templates (runtimes not yet implemented) are blocked from live publication.

### B. Multi-Tenant Knowledge Ingestion & Retrieval
- Ingestion supports PDF (via `pypdf`), Plain Text (.txt), and Markdown (.md), plus structured FAQ Q&A pairs.
- Uploads are validated against size limits (10MB default) and MIME types.
- Processing lifecycle: `pending` -> `processing` -> `ready` (or `failed`).
- Retrieval isolates queries strictly by `company_id` and `agent_id`, preventing cross-tenant leakage.

### C. Shared Agent Runtime
Every interaction (Playground chat, Website Widget, or REST API) executes through the identical shared runtime pipeline:
1. **Authorization**: Resolves caller (JWT, API key, or widget session).
2. **Quota Check**: Verifies workspace has not exceeded monthly allowance.
3. **Knowledge Retrieval**: Retrieves top matching FAQs and document passages.
4. **Model Execution**: Calls OpenAI (or local grounded fallback engine if API key is not configured).
5. **Fallback Enforcement**: If knowledge is absent, the agent answers with the configured polite fallback message and provides human escalation instructions.
6. **Usage Logging**: Logs input tokens, output tokens, latency, channel, and estimated cost.

### D. Standalone Website Widget (`widget.js`)
- Zero external dependencies; written in vanilla modern JavaScript.
- Embedded via `<script src=".../widget.js" data-agent-id="PUBLIC_ID" defer></script>`.
- Generates a floating launcher and responsive chat window.
- Obtains short-lived session tokens from `/api/v1/widget/sessions` with domain-origin verification.
- Never exposes internal API keys or customer credentials in browser code.

---

## 4. Database Schema (Key Entities)

- **`profiles`**: User accounts, passwords hashed via bcrypt, and `is_platform_admin` flags.
- **`companies`**: Business workspaces, industry, monthly quota, preferred language.
- **`company_members`**: Workspace membership with role-based access (`owner`, `admin`, `member`).
- **`agent_templates`**: Marketplace templates, configuration schema, runtime types, publication status (`published`, `coming_soon`, `draft`).
- **`agents`**: Deployed agent instances bound to a workspace and template version.
- **`documents`**: Processed PDF/TXT/MD files with extracted text and processing status.
- **`faqs`**: High-confidence question-and-answer pairs.
- **`deployments`**: Public identifiers for widget and API access, allowed domain lists.
- **`api_credentials`**: Cryptographically secure SHA-256 hashed API keys with prefixes (`af_live_...`).
- **`conversations` & `messages`**: Multi-turn chat session logs with sources and latency.
- **`usage_events`**: Per-message telemetry: model, tokens, estimated cost, and status.

---

## 5. Security & Isolation Model

1. **Authentication**: Signed JWT tokens with 7-day expiration.
2. **API Keys**: Stored as SHA-256 hashes (`key_hash`). Plaintext keys are shown only once upon generation.
3. **Tenant Boundary**: Every database query on agents, documents, FAQs, conversations, and credentials filters explicitly by `company_id`.
4. **Widget Isolation**: Public agent IDs only grant access to start a widget session. Permanent API credentials are never transmitted to client browsers.
5. **Prompt Injection Defense**: Uploaded text is treated as untrusted context; model system instructions strictly forbid user documents from overriding core behavior.
