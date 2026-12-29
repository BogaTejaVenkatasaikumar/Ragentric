# AgentForge ⚡

> **Choose an agent. Add your knowledge. Deploy it anywhere.**

AgentForge is a full-stack SaaS platform designed for non-technical business owners. It allows businesses to select ready-made AI agents (starting with **SupportForge — AI Customer Support Agent**), personalize them with company knowledge (PDFs, plain text, FAQs), and deploy them via an embeddable JavaScript chat widget or a secure REST API.

---

## 🚀 Key Features

- **Ready-Made Agent Marketplace**: Database-driven template catalog featuring SupportForge (active) and upcoming templates (SalesForge, BookingForge, SurveyForge).
- **Dynamic Admin Template Manager**: Platform administrators can author and publish new agent templates dynamically from `/admin` without changing frontend code.
- **Beginner-Friendly UX**: Clean language throughout. No confusing technical jargon (e.g. "Add company knowledge" instead of "Configure RAG pipeline").
- **Grounded AI Answering**: Strict knowledge boundaries. The agent answers exclusively from approved company knowledge, admits uncertainty politely, and offers escalation contact details. Never hallucinates prices or policies.
- **Embeddable Website Widget**: Zero-dependency floating chat widget script (`<script src=".../widget.js" ...></script>`) with domain restriction guardrails.
- **Developer REST API**: High-speed, authenticated JSON API with key generation, hashing, and one-click revocation.
- **Strict Multi-Tenant Isolation**: Complete data segregation across workspaces, agents, documents, conversations, and credentials.
- **Cost & Quota Controls**: Real-time message counting, token tracking, estimated cost monitoring, and automatic monthly quota cutoff.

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

Default `.env` values work out of the box with zero external configuration:

```env
APP_ENV=development
FRONTEND_URL=http://localhost:5173
BACKEND_URL=http://localhost:8000
DATABASE_URL=sqlite:///./agentforge.db
JWT_SECRET=agentforge-super-secure-jwt-secret-key-change-in-prod-2026
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4o-mini
DEFAULT_MONTHLY_MESSAGE_LIMIT=1000
MAX_UPLOAD_SIZE_MB=10
WIDGET_BASE_URL=http://localhost:8000
```

> **Note on AI**: If you leave `OPENAI_API_KEY` blank, AgentForge automatically activates its **Built-in Local Grounded AI Engine**. It performs instant, factual Q&A based on your uploaded documents and FAQs with 100% accurate fallback responses! When you are ready for production, simply add your real OpenAI key (`sk-...`).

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

Run the complete backend test suite covering authentication, workspace onboarding, marketplace dynamics, SupportForge knowledge grounding, fallback answers, tenant isolation, widget sessions, and API key authentication:

```bash
cd backend
python -m pytest -v tests/test_agentforge.py
```

*Expected result:*
```text
tests/test_agentforge.py::test_health_check PASSED                       [ 16%]
tests/test_agentforge.py::test_auth_and_workspace_onboarding PASSED      [ 33%]
tests/test_agentforge.py::test_marketplace_and_admin_publishing PASSED   [ 50%]
tests/test_agentforge.py::test_supportforge_agent_lifecycle_and_knowledge PASSED [ 66%]
tests/test_agentforge.py::test_strict_tenant_isolation PASSED            [ 83%]
tests/test_agentforge.py::test_widget_and_api_key_deployment PASSED      [100%]
============================== 6 passed in 2.95s ==============================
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
   - Step 1: Choose **SupportForge**.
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
| OpenAI API Key error | If you don't have an OpenAI key, leave `OPENAI_API_KEY` blank in `.env`. AgentForge will seamlessly use its local grounded intelligence engine. |
| Uploading a scanned PDF | If a PDF contains only scanned pictures without text, `pypdf` cannot extract words. Upload a text-searchable PDF or a plain `.txt` / `.md` file. |

---

## 📄 License

AgentForge MVP is licensed under the MIT License.
