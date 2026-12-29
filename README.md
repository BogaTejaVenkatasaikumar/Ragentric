# Ragentric

> **Upload your knowledge. Launch an agent that replies everywhere.**

Ragentric is a full-stack SaaS platform built for businesses to launch grounded AI agents — powered by your documents, FAQs, and live store catalogs — and deploy them via an **embeddable Website Chat Widget** (**Classic** & **Concierge** layouts), a **Hosted Public Chat Link + QR Code**, **1-click Instagram DM automation**, or a secure **REST API**.

---

## 🚀 Key Features

- **Ready-Made Agent Marketplace**: Database-driven template catalog featuring **Ragentric Support Specialist** and **Ragentric Agentic** (with live catalog & store sync plus web research fallback).
- **Dynamic Admin Template Manager**: Platform administrators can author and publish new agent templates dynamically from `/admin` without changing frontend code.
- **Grounded AI Answering**: Strict knowledge boundaries. Agents answer exclusively from approved company knowledge and live catalog data, politely admit uncertainty, and link to exact sources.
- **Embeddable Website Widget (`widget.js`)**: Zero-dependency floating chat widget with customizable brand colors, fonts, **Classic** or **Concierge** layout, optional AI disclaimer & Terms acceptance gate, and domain restrictions.
- **Hosted Public Chat Link + QR Code (`/c/<public_id>`)**: Mobile-first shareable chat page with customizable cover photo, logo, starter prompts, and downloadable branded QR poster.
- **Instagram DM Automation**: 1-click Meta Unified Login OAuth integration with global webhook routing, signature verification, SHA-256 deduplication, and automated AI replies.
- **Catalog & Store Sync + Leads**: Live product cards (Shopify, WooCommerce, JSON/CSV feeds), **Get updates** lead capture, **Leads** tab with CSV export, and **Conversations** transcripts.
- **Strict Multi-Tenant Isolation**: Complete data segregation across workspaces, agents, documents, conversations, leads, and API credentials.

---

## 🛠️ Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, React Router v7, Lucide Icons.
- **Backend**: Python 3.11+, FastAPI, Pydantic v2, SQLAlchemy 2.0.
- **Database**: PostgreSQL (production) or SQLite with enforced foreign keys (`PRAGMA foreign_keys=ON`) for local development.
- **AI Engine**: Google Gemini (`gemini-flash-lite-latest`, `gemini-3-flash-preview`, `gemini-2.5-flash`) or OpenAI (`gpt-4o-mini`) with built-in `LocalDeterministicProvider` zero-failure fallback.
- **Hybrid RAG Pipeline**: Dense semantic embeddings (`gemini-embedding-001`), `BM25Plus` exact-term keyword retrieval, Reciprocal Rank Fusion (RRF), and Generative Relevance Ranking.
- **Document Processing**: `pypdf` layout extraction (up to 100MB per file), scanned PDF detection, and SHA-256 deduplication.
- **Authentication & Security**: JWT Bearer tokens with bcrypt, dedicated administrator bootstrap procedure, and per-request `X-Request-ID` tracing.

---

## 📂 Project Structure

```text
new_2/
├── backend/
│   ├── app/
│   │   ├── main.py                  # FastAPI application entrypoint
│   │   ├── core/                    # Config, database, security, dependencies, init_db
│   │   ├── models/                  # SQLAlchemy 2.0 database entities
│   │   ├── schemas/                 # Pydantic v2 request/response models
│   │   ├── services/                # Shared agent runtime, knowledge search, auth
│   │   ├── providers/               # OpenAI provider & local grounded engine
│   │   ├── api/                     # REST API v1 endpoints
│   │   └── static/                  # Embeddable widget.js script
│   ├── tests/                       # Automated test suite (Pytest)
│   └── requirements.txt             # Backend dependencies
├── frontend/
│   ├── src/
│   │   ├── api/client.ts            # Typed API client
│   │   ├── context/AuthContext.tsx  # Authentication & session provider
│   │   ├── components/              # Reusable UI (Navbar, Footer, Layout, Modal, StatusBadge)
│   │   ├── pages/                   # All 14 application pages
│   │   └── App.tsx                  # React Router application routes
│   └── public/widget.js             # Standalone widget preview bundle
├── ARCHITECTURE.md                  # Detailed system architecture document
├── .env.example                     # Environment configuration template
└── README.md                        # Documentation & setup guide
```

---

## ⚡ Quick Start Guide (Local Development)

### Prerequisites

Make sure you have installed on your computer:
- **Python** (version 3.11 or higher)
- **Node.js** (version 18 or higher) and **npm**

---

### Step 1: Configure Environment Variables

In the root directory, create a `.env` file (or copy from `.env.example`):

```bash
# On Windows PowerShell:
Copy-Item .env.example .env
```

Default `.env` values work out of the box for local development (see `backend/.env.example` for the full reference including Instagram DM, Razorpay, Redis, S3, and Resend settings):

```env
APP_ENV=development
FRONTEND_URL=http://localhost:5173
BACKEND_URL=http://localhost:8000
WIDGET_BASE_URL=http://localhost:8000
DATABASE_URL=sqlite:///./ragentric.db
JWT_SECRET=REPLACE_WITH_A_64_CHARACTER_RANDOM_SECRET
GOOGLE_API_KEY=your_google_api_key_here
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4o-mini
DEFAULT_MONTHLY_MESSAGE_LIMIT=70
MAX_UPLOAD_SIZE_MB=100
```

> **Note on AI**: Configure `GOOGLE_API_KEY` and/or `OPENAI_API_KEY` for live LLM responses. If left blank, Ragentric automatically falls back to its built-in local grounded engine for development and tests.

---

### Step 2: Set Up and Start the Backend

1. Navigate to the `backend` folder:
   ```bash
   cd backend
   ```

2. Initialize the database and seed the default templates:
   ```bash
   python -m app.core.init_db
   ```
   *Expected output: `Database initialized and templates seeded.`*

3. Start the FastAPI backend server:
   ```bash
   python -m uvicorn app.main:app --reload --port 8000
   ```
   The API will be running at `http://localhost:8000`.
   Interactive API docs are available at `http://localhost:8000/docs`.

---

### Step 3: Set Up and Start the Frontend

1. Open a new terminal window and navigate to `frontend`:
   ```bash
   cd frontend
   ```

2. Install dependencies (if not already installed):
   ```bash
   npm install
   ```

3. Start the Vite development server:
   ```bash
   npm run dev
   ```
   Open your browser at: **`http://localhost:5173`**

---

## 🧪 Running Automated Tests

Run the full backend test suite (auth, workspace onboarding, catalog sync, knowledge grounding, tenant isolation, widget, API keys, Instagram DM OAuth/webhooks/dedup, and SaaS billing):

```bash
cd backend
python -m pytest -q
```

To test the frontend build:
```bash
cd frontend
npm run build
```

---

## 🧭 First-Time Walkthrough (The First-Agent Journey)

1. **Visit Landing Page**: Go to `http://localhost:5173`. Click **"Get Started Free"**.
2. **Create Account**: Register your name, email, and password. (The first registered user is automatically granted platform administrator privileges).
3. **Onboarding**: Name your business workspace (e.g., "Acme Coffee Co") and set your default customer escalation email.
4. **Create Agent Wizard**:
   - Step 1: Choose **Ragentric Support Specialist** or **Ragentric Agentic**.
   - Step 2: Name your agent (e.g., "Acme Support Assistant").
   - Step 3: Choose your tone (e.g., "Friendly and professional").
   - Step 4: Add company knowledge — upload a PDF policy or enter an FAQ.
   - Step 5: Click **"Publish Agent Now"** or test in the Playground.
5. **Test Playground**: Ask a question matching your knowledge to see grounded answers with citations. Ask an unknown question (e.g., "Do you sell rocket fuel to Mars?") to verify the polite fallback message and escalation email.
6. **Deploy**:
   - **Website Widget**: Go to the **Put Online** tab. Copy the 1-line script tag and paste it into your website.
   - **REST API**: Click "Create API Key" to generate a secure `af_live_...` credential for your backend or mobile app.

---

## 🛡️ Admin Dynamic Template Publishing

1. Log in with your admin account and navigate to **Platform Admin** in the sidebar (or visit `http://localhost:5173/admin`).
2. Click **"Add New Template"**.
3. Enter the template details (Name, Slug, Category, Descriptions, Features, and Runtime).
4. Set status to **"Published"** and click **Save**.
5. Visit the **Agent Marketplace** (`/agents`). Your new agent appears instantly in the marketplace without any frontend code changes!

---

## 🔒 Security & Tenant Isolation

- **Tenant Boundary**: All queries on agents, documents, FAQs, conversations, and credentials are authenticated and scoped by `company_id`. Workspace A cannot view or manipulate Workspace B's data under any condition.
- **API Secrets**: Provider keys remain strictly on the backend. Client browser code never receives or stores raw provider credentials.
- **Safe Sandboxing**: The website widget uses short-lived, signed session tokens (`/api/v1/widget/sessions`) and enforces domain restrictions.

---

## ❓ Troubleshooting

| Issue | Solution |
|---|---|
| Port 8000 is already in use | Run on an alternate port: `python -m uvicorn app.main:app --port 8001` and update `VITE_API_BASE` or `vite.config.ts`. |
| "no such table: profiles" | Run `python -m app.core.init_db` from the `backend/` directory to create all SQLite/Postgres tables. |
| OpenAI / Gemini API Key error | If you don't have a provider key yet, leave it blank in `.env` for local testing. Ragentric falls back to its local grounded engine. |
| Uploading a scanned PDF | If a PDF contains only scanned pictures without text, text cannot be extracted. Upload a text-searchable PDF or a plain `.txt` / `.md` file. |

---

## 📄 License

Ragentric is licensed under the MIT License.
