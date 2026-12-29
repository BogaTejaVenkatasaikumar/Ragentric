# Ragentric Deployment Guide

Everything in the codebase, Docker image config, dependency list, and CI pipeline is ready for production. Follow these steps with your real domains and secrets to go live.

## 1. Initialize Git & Push to GitHub

`.gitignore` is already configured to exclude `.env` files, local SQLite databases, uploaded files, and model caches.

```powershell
git init
git add .
git status   # verify no .env, *.db, or .uploads/ files are staged
git commit -m "Initial production-ready Ragentric release"
git branch -M main
git remote add origin https://github.com/<your-org>/<your-repo>.git
git push -u origin main
```

GitHub Actions (`.github/workflows/ci.yml`) will automatically run backend pytest, `widget.js` syntax check, frontend lint, and TypeScript/Vite build on every push.

## 2. Backend Deployment (Docker / Render / Railway / Fly / VPS)

- **Build context:** `./backend` (uses `backend/Dockerfile` + `backend/.dockerignore`).
- **Dynamic port:** `Dockerfile` honors `${PORT:-8000}` and `${UVICORN_WORKERS:-2}`.
- **Required environment variables** (full reference in `backend/.env.example`):
  - `APP_ENV=production`
  - `FRONTEND_URL=https://app.yourdomain.com`
  - `BACKEND_URL=https://api.yourdomain.com`
  - `WIDGET_BASE_URL=https://api.yourdomain.com`
  - `CORS_ORIGINS=https://app.yourdomain.com,https://yourdomain.com`
  - `DATABASE_URL=postgresql://...` (Neon/Postgres with `sslmode=require`)
  - `JWT_SECRET=<64-char random hex>`
  - `ADMIN_BOOTSTRAP_KEY=<strong random secret>`
  - `SUPABASE_URL=...` and `SUPABASE_JWT_SECRET=...`
  - `GOOGLE_API_KEY=...` (and/or `OPENAI_API_KEY=...`)
- **Recommended for multi-user SaaS:**
  - `REDIS_ENABLED=true` + `REDIS_URL=redis://...` (shared rate limits & cache invalidation across workers)
  - `S3_BUCKET`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (persistent file uploads across redeploys)
  - `RESEND_API_KEY` + `EMAIL_FROM` (team invite & transactional emails)
  - `RAZORPAY_KEY_ID` (`rzp_live_*`), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PRO_PLAN_ID`, `RAZORPAY_GROWTH_PLAN_ID`
  - `WHATSAPP_APP_SECRET` (optional legacy Meta WhatsApp webhook signature verification)
  - `META_APP_ID`, `META_APP_SECRET` (rotate before launch!), `INSTAGRAM_LOGIN_CONFIG_ID`, `INSTAGRAM_REDIRECT_URI` (`https://api.yourdomain.com/api/v1/integrations/instagram/callback`), `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`
  - `SENTRY_DSN` (production error tracking)
- **Database bootstrap:**
  - **Existing Neon DB (no `alembic_version` table yet):** Verify schema matches `0001_saas_production_fields.py` + `0002_instagram_integrations.py`, run `alembic stamp head` once inside `./backend`, and then set `USE_ALEMBIC=true` for all future migrations.
  - **Fresh empty Postgres DB:** Note that `0001_saas_production_fields.py` and `0002_instagram_integrations.py` are incremental migrations on top of the base schema. Run `USE_ALEMBIC=false python -c "from app.core.init_db import init_db; init_db()"` once to create base tables and seed agent templates, run `alembic stamp head`, then switch to `USE_ALEMBIC=true`.
- **Background worker:** When running `docker-compose.yml` or a separate worker service (`python -m app.workers.scheduler`), set `CATALOG_IN_PROCESS_SCHEDULER=false` on the API service.

## 3. Frontend Deployment (Vercel)

- **Root Directory:** `frontend`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Environment Variables** (set in Vercel Project Settings):
  - `VITE_SUPABASE_URL=https://<your-project>.supabase.co`
  - `VITE_SUPABASE_ANON_KEY=<your-anon-key>`
  - `VITE_API_BASE_URL=https://api.yourdomain.com`
  - `VITE_BACKEND_URL=https://api.yourdomain.com`
- **Content Security Policy check:** Update `connect-src` in `frontend/vercel.json` if your API is **not** hosted on `https://api.ragentric.com` / `https://*.ragentric.com` (for example, add your `https://your-app.onrender.com` or `https://your-app.up.railway.app` URL).

## 4. Post-Deploy Smoke Test

1. `GET https://api.yourdomain.com/api/health` → `200 {"status": "healthy"}`
2. `GET https://api.yourdomain.com/api/readiness` → `200 {"status": "ready", "database": "connected", ...}`
3. Sign in on `https://app.yourdomain.com`, open an agent, and verify **Knowledge**, **Put Online**, **Catalog**, **Playground**, **Leads**, and **Conversations** load without console/CSP errors.
4. Test the hosted public link (`https://app.yourdomain.com/c/<public_id>`), cover photo & brand logo upload, lead submission (`Get updates`), CSV export on **Leads**, and embedded `widget.js` on a test page.
5. Configure Razorpay webhook URL (`https://api.yourdomain.com/api/v1/billing/webhook`) in Razorpay Live mode.
6. **Instagram DM Production Setup (Meta Developer Dashboard):**
   - Rotate `META_APP_SECRET` before launch and set the new value in your backend host env vars.
   - Whitelist `https://api.yourdomain.com/api/v1/integrations/instagram/callback` under **Valid OAuth Redirect URIs**.
   - Set global webhook callback to `https://api.yourdomain.com/api/v1/integrations/instagram/webhook` with your `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` and subscribe to `messages`.
   - Set Deauthorize Callback URL to `https://api.yourdomain.com/api/v1/integrations/instagram/deauthorize` and Data Deletion Callback URL to `https://api.yourdomain.com/api/v1/integrations/instagram/data-deletion` (status page: `https://app.yourdomain.com/data-deletion`).
   - Complete **Business Verification + App Review** and switch App Mode from **Development → Live** so external customers can connect without seeing `"App not active"`.
