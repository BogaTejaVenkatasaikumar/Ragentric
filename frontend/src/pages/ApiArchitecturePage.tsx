import React, { useState } from "react";
import { Link } from "react-router-dom";
import { BrandLogo } from "../components/BrandLogo";

/* ------------------------------------------------------------------ */
/*  Data: every API endpoint grouped by domain                        */
/* ------------------------------------------------------------------ */

interface Endpoint {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  desc: string;
  auth: "none" | "jwt" | "admin" | "api-key" | "session" | "hmac";
}

interface RouterGroup {
  id: string;
  label: string;
  icon: string;
  color: string;
  prefix: string;
  endpoints: Endpoint[];
}

const ROUTERS: RouterGroup[] = [
  {
    id: "auth",
    label: "Authentication",
    icon: "🔐",
    color: "#6366f1",
    prefix: "/api/v1/auth",
    endpoints: [
      { method: "GET", path: "/me", desc: "Get authenticated user profile + active workspace", auth: "jwt" },
      { method: "POST", path: "/bootstrap-admin", desc: "Grant platform_admin using ADMIN_BOOTSTRAP_KEY", auth: "jwt" },
    ],
  },
  {
    id: "agents",
    label: "Agents",
    icon: "🤖",
    color: "#8b5cf6",
    prefix: "/api/v1/agents",
    endpoints: [
      { method: "POST", path: "/", desc: "Create agent from marketplace template", auth: "jwt" },
      { method: "GET", path: "/", desc: "List all agents for workspace (15s cache)", auth: "jwt" },
      { method: "GET", path: "/{agent_id}", desc: "Get single agent details (15s cache)", auth: "jwt" },
      { method: "PATCH", path: "/{agent_id}", desc: "Update agent name, config, or status", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/publish", desc: "Publish agent + auto-create widget deployment", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/pause", desc: "Pause published agent", auth: "jwt" },
      { method: "DELETE", path: "/{agent_id}", desc: "Delete an agent", auth: "jwt" },
      { method: "GET", path: "/{agent_id}/knowledge-check", desc: "Inspect knowledge coverage", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/knowledge-check/test-query", desc: "Test knowledge retrieval for a query", auth: "jwt" },
    ],
  },
  {
    id: "chat",
    label: "Agent Chat & Conversations",
    icon: "💬",
    color: "#ec4899",
    prefix: "/api/v1/agents",
    endpoints: [
      { method: "POST", path: "/{agent_id}/test/stream", desc: "SSE streaming chat for Test Playground (free quota)", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/chat/stream", desc: "Production SSE streaming chat", auth: "api-key" },
      { method: "POST", path: "/{agent_id}/chat", desc: "Production JSON chat", auth: "api-key" },
      { method: "GET", path: "/{agent_id}/conversations", desc: "List logged conversation sessions for agent", auth: "jwt" },
      { method: "GET", path: "/{agent_id}/conversations/{conversation_id}", desc: "Inspect full session transcript & citations", auth: "jwt" },
    ],
  },
  {
    id: "knowledge",
    label: "Knowledge Base",
    icon: "📚",
    color: "#f43f5e",
    prefix: "/api/v1/agents/{agent_id}",
    endpoints: [
      { method: "POST", path: "/documents", desc: "Upload PDF/TXT/MD/CSV/XLSX document for knowledge indexing", auth: "jwt" },
      { method: "GET", path: "/documents", desc: "List all documents for agent", auth: "jwt" },
      { method: "DELETE", path: "/documents/{document_id}", desc: "Delete document + vector chunks + caches", auth: "jwt" },
      { method: "DELETE", path: "/purge-all", desc: "Purge all documents, chunks, FAQs, and caches", auth: "jwt" },
      { method: "POST", path: "/faqs", desc: "Create an FAQ entry", auth: "jwt" },
      { method: "GET", path: "/faqs", desc: "List all FAQs for agent", auth: "jwt" },
      { method: "PATCH", path: "/faqs/{faq_id}", desc: "Update FAQ question or answer", auth: "jwt" },
      { method: "DELETE", path: "/faqs/{faq_id}", desc: "Delete an FAQ entry", auth: "jwt" },
    ],
  },
  {
    id: "billing",
    label: "Billing & Plans",
    icon: "💳",
    color: "#FF6B4A",
    prefix: "/api/v1/billing",
    endpoints: [
      { method: "GET", path: "/plans", desc: "List all plans with pricing (Free / Pro)", auth: "none" },
      { method: "GET", path: "/status", desc: "Current plan, usage, costs, and cache savings", auth: "jwt" },
      { method: "POST", path: "/create-order", desc: "Create Razorpay payment order for Pro (₹699)", auth: "jwt" },
      { method: "POST", path: "/verify-payment", desc: "Verify Razorpay HMAC signature & upgrade", auth: "jwt" },
      { method: "POST", path: "/webhooks/razorpay", desc: "Idempotent Razorpay webhook handler", auth: "hmac" },
      { method: "POST", path: "/downgrade", desc: "Downgrade workspace to Free plan", auth: "jwt" },
      { method: "GET", path: "/cache-stats", desc: "Cache hit stats and token savings", auth: "jwt" },
    ],
  },
  {
    id: "usage",
    label: "Usage & Analytics",
    icon: "📊",
    color: "#eab308",
    prefix: "/api/v1/usage",
    endpoints: [
      { method: "GET", path: "/", desc: "Company-wide usage summary (quota, events)", auth: "jwt" },
      { method: "GET", path: "/agents/{agent_id}", desc: "Per-agent usage summary", auth: "jwt" },
    ],
  },
  {
    id: "widget",
    label: "Website Widget",
    icon: "🧩",
    color: "#178A5B",
    prefix: "/api/v1/widget",
    endpoints: [
      { method: "POST", path: "/sessions", desc: "Create widget session (domain-checked, returns JWT)", auth: "none" },
      { method: "POST", path: "/messages", desc: "Send chat message via widget session", auth: "session" },
    ],
  },
  {
    id: "whatsapp",
    label: "WhatsApp Cloud API",
    icon: "📱",
    color: "#25d366",
    prefix: "/api/v1/integrations/whatsapp",
    endpoints: [
      { method: "GET", path: "/webhook/{agent_id}", desc: "Meta webhook handshake verification", auth: "none" },
      { method: "POST", path: "/webhook/{agent_id}", desc: "Incoming WhatsApp message webhook", auth: "hmac" },
      { method: "GET", path: "/{agent_id}", desc: "Get WhatsApp integration status & callback URL", auth: "jwt" },
      { method: "POST", path: "/{agent_id}", desc: "Save Meta credentials & generate verify token", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/pause", desc: "Pause WhatsApp integration", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/resume", desc: "Resume WhatsApp integration", auth: "jwt" },
      { method: "DELETE", path: "/{agent_id}", desc: "Disconnect WhatsApp integration", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/test", desc: "Send test WhatsApp message", auth: "jwt" },
      { method: "POST", path: "/{agent_id}/simulate", desc: "Simulate incoming WhatsApp query via knowledge engine", auth: "jwt" },
    ],
  },
  {
    id: "companies",
    label: "Workspaces",
    icon: "🏢",
    color: "#06b6d4",
    prefix: "/api/v1/companies",
    endpoints: [
      { method: "POST", path: "/", desc: "Create new workspace (one per user)", auth: "jwt" },
      { method: "GET", path: "/current", desc: "Get current workspace details", auth: "jwt" },
      { method: "PATCH", path: "/current", desc: "Update workspace (owner/admin only)", auth: "jwt" },
    ],
  },
  {
    id: "templates",
    label: "Marketplace Templates",
    icon: "📋",
    color: "#14b8a6",
    prefix: "/api/v1/templates",
    endpoints: [
      { method: "GET", path: "/", desc: "List published/coming_soon templates", auth: "none" },
      { method: "GET", path: "/{slug}", desc: "Get marketplace template by slug", auth: "none" },
    ],
  },
  {
    id: "admin",
    label: "Platform Admin",
    icon: "⚙️",
    color: "#64748b",
    prefix: "/api/v1/admin",
    endpoints: [
      { method: "GET", path: "/templates", desc: "List all templates (including drafts)", auth: "admin" },
      { method: "POST", path: "/templates", desc: "Create new marketplace template", auth: "admin" },
      { method: "GET", path: "/templates/{template_id}", desc: "Get template by ID", auth: "admin" },
      { method: "PATCH", path: "/templates/{template_id}", desc: "Update template", auth: "admin" },
      { method: "POST", path: "/templates/{template_id}/publish", desc: "Publish template", auth: "admin" },
      { method: "POST", path: "/templates/{template_id}/unpublish", desc: "Unpublish template", auth: "admin" },
      { method: "POST", path: "/templates/{template_id}/archive", desc: "Archive template", auth: "admin" },
      { method: "GET", path: "/metrics", desc: "Platform-wide metrics", auth: "admin" },
    ],
  },
  {
    id: "deployments",
    label: "Deployments & Keys",
    icon: "🚀",
    color: "#3b82f6",
    prefix: "/api/v1",
    endpoints: [
      { method: "POST", path: "/agents/{agent_id}/deployments", desc: "Create or update widget deployment", auth: "jwt" },
      { method: "GET", path: "/agents/{agent_id}/deployments", desc: "List deployments for agent", auth: "jwt" },
      { method: "POST", path: "/deployments/{deployment_id}/revoke", desc: "Revoke a deployment", auth: "jwt" },
      { method: "POST", path: "/credentials", desc: "Create API key (af_live_...)", auth: "jwt" },
      { method: "GET", path: "/credentials", desc: "List API keys (prefix only)", auth: "jwt" },
      { method: "DELETE", path: "/credentials/{credential_id}", desc: "Revoke and delete API key", auth: "jwt" },
    ],
  },
];

/* ------------------------------------------------------------------ */
/*  Architecture flow data                                            */
/* ------------------------------------------------------------------ */

interface FlowStep {
  icon: string;
  label: string;
  sub: string;
  color: string;
}

const CHAT_FLOW: FlowStep[] = [
  { icon: "👤", label: "Client Request", sub: "REST / SSE / Widget", color: "#6366f1" },
  { icon: "🔐", label: "Auth Layer", sub: "Supabase JWT / API Key", color: "#8b5cf6" },
  { icon: "📊", label: "Quota Gate", sub: "Atomic SQL reserve", color: "#FF6B4A" },
  { icon: "⚡", label: "Cache Check", sub: "L1 → L2 → Semantic", color: "#eab308" },
  { icon: "🔍", label: "Hybrid Search", sub: "pgvector + GIN → RRF", color: "#ec4899" },
  { icon: "🧠", label: "LLM Generation", sub: "Gemini (failover chain)", color: "#178A5B" },
  { icon: "💾", label: "Cache & Log", sub: "Store + usage telemetry", color: "#06b6d4" },
  { icon: "📤", label: "Response", sub: "JSON / SSE stream", color: "#3b82f6" },
];

const CACHE_TIERS = [
  { label: "L1 — In-Memory", desc: "Dict with TTL, sub-ms lookups", speed: "< 1ms", color: "#178A5B" },
  { label: "L2 — Database", desc: "ResponseCache table, persistent", speed: "~ 5ms", color: "#eab308" },
  { label: "Semantic", desc: "Embedding similarity (≥ 0.96)", speed: "~ 20ms", color: "#FF6B4A" },
];

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

const METHOD_COLORS: Record<string, string> = {
  GET: "#178A5B",
  POST: "#3b82f6",
  PUT: "#FF6B4A",
  PATCH: "#d97706",
  DELETE: "#E5532F",
};

const AUTH_BADGES: Record<string, { label: string; color: string }> = {
  none: { label: "Public", color: "#6b7280" },
  jwt: { label: "JWT", color: "#6366f1" },
  admin: { label: "Admin", color: "#E5532F" },
  "api-key": { label: "API Key", color: "#FF6B4A" },
  session: { label: "Session", color: "#8b5cf6" },
  hmac: { label: "HMAC", color: "#ec4899" },
};

/* ------------------------------------------------------------------ */
/*  Styles                                                            */
/* ------------------------------------------------------------------ */

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  background: "linear-gradient(160deg, #15112B 0%, #1C1738 55%, #15112B 100%)",
  color: "#F5F5F8",
  fontFamily: "'Outfit', -apple-system, BlinkMacSystemFont, sans-serif",
};

const headerStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "1rem 2rem",
  borderBottom: "1px solid rgba(255,255,255,0.1)",
  backdropFilter: "blur(12px)",
  position: "sticky",
  top: 0,
  zIndex: 50,
  background: "rgba(21,17,43,0.9)",
};

const sectionStyle: React.CSSProperties = {
  maxWidth: 1200,
  margin: "0 auto",
  padding: "3rem 1.5rem",
};

const gridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
  gap: "1rem",
};

const cardBase: React.CSSProperties = {
  background: "rgba(255,255,255,0.04)",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: 14,
  padding: "1.25rem",
  cursor: "pointer",
  transition: "all 0.2s ease",
};

const badgeStyle = (bg: string): React.CSSProperties => ({
  display: "inline-block",
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.05em",
  padding: "2px 8px",
  borderRadius: 6,
  color: "#fff",
  background: bg,
  fontFamily: "'JetBrains Mono', monospace",
});

/* ------------------------------------------------------------------ */
/*  Components                                                        */
/* ------------------------------------------------------------------ */

function FlowDiagram() {
  return (
    <div style={{ overflowX: "auto", padding: "1rem 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 0, minWidth: 900 }}>
        {CHAT_FLOW.map((step, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center" }}>
            <div
              style={{
                background: `${step.color}18`,
                border: `1.5px solid ${step.color}55`,
                borderRadius: 12,
                padding: "1rem 1.25rem",
                textAlign: "center",
                minWidth: 104,
                transition: "transform 0.2s",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.transform = "translateY(-4px)")}
              onMouseLeave={(e) => (e.currentTarget.style.transform = "translateY(0)")}
            >
              <div style={{ fontSize: 24 }}>{step.icon}</div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6, color: step.color }}>
                {step.label}
              </div>
              <div style={{ fontSize: 11, color: "#B8B5CC", marginTop: 2 }}>{step.sub}</div>
            </div>
            {i < CHAT_FLOW.length - 1 && (
              <svg width="32" height="20" viewBox="0 0 32 20" style={{ flexShrink: 0 }}>
                <line x1="0" y1="10" x2="24" y2="10" stroke="#8E8B9F" strokeWidth="1.5" />
                <polygon points="24,5 32,10 24,15" fill="#8E8B9F" />
              </svg>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function CacheTiers() {
  return (
    <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
      {CACHE_TIERS.map((tier, i) => (
        <div
          key={i}
          style={{
            flex: "1 1 200px",
            background: `${tier.color}14`,
            border: `1px solid ${tier.color}38`,
            borderRadius: 12,
            padding: "1.25rem",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: tier.color }}>{tier.label}</div>
          <div style={{ fontSize: 13, color: "#B8B5CC", marginTop: 4 }}>{tier.desc}</div>
          <div style={{ ...badgeStyle(tier.color), marginTop: 8 }}>{tier.speed}</div>
        </div>
      ))}
    </div>
  );
}

function RouterCard({
  group,
  onClick,
}: {
  group: RouterGroup;
  onClick: () => void;
}) {
  return (
    <div
      style={{
        ...cardBase,
        borderColor: `${group.color}35`,
      }}
      onClick={onClick}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = `${group.color}85`;
        e.currentTarget.style.background = `${group.color}14`;
        e.currentTarget.style.transform = "translateY(-2px)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = `${group.color}35`;
        e.currentTarget.style.background = "rgba(255,255,255,0.04)";
        e.currentTarget.style.transform = "translateY(0)";
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 24 }}>{group.icon}</span>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>{group.label}</div>
          <code style={{ fontSize: 12, color: "#B8B5CC" }}>{group.prefix}</code>
        </div>
      </div>
      <div
        style={{
          marginTop: 12,
          display: "flex",
          gap: 4,
          flexWrap: "wrap",
        }}
      >
        {group.endpoints.map((ep, i) => (
          <span key={i} style={badgeStyle(METHOD_COLORS[ep.method])}>
            {ep.method}
          </span>
        ))}
      </div>
      <div style={{ fontSize: 12, color: "#8E8B9F", marginTop: 8 }}>
        {group.endpoints.length} endpoint{group.endpoints.length !== 1 ? "s" : ""} &rarr;
      </div>
    </div>
  );
}

function EndpointTable({ group }: { group: RouterGroup }) {
  return (
    <div
      style={{
        background: "rgba(0,0,0,0.28)",
        border: `1px solid ${group.color}35`,
        borderRadius: 14,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "1rem 1.25rem",
          background: `${group.color}14`,
          borderBottom: `1px solid ${group.color}28`,
        }}
      >
        <span style={{ fontSize: 24 }}>{group.icon}</span>
        <div>
          <div style={{ fontWeight: 700, fontSize: 18 }}>{group.label}</div>
          <code style={{ fontSize: 13, color: group.color }}>{group.prefix}</code>
        </div>
      </div>

      <div style={{ padding: "0.5rem 0" }}>
        {group.endpoints.map((ep, i) => {
          const authInfo = AUTH_BADGES[ep.auth];
          return (
            <div
              key={i}
              style={{
                display: "grid",
                gridTemplateColumns: "70px 1fr auto",
                gap: "0.75rem",
                alignItems: "center",
                padding: "0.65rem 1.25rem",
                borderBottom:
                  i < group.endpoints.length - 1
                    ? "1px solid rgba(255,255,255,0.06)"
                    : "none",
                transition: "background 0.15s",
              }}
              onMouseEnter={(e) =>
                (e.currentTarget.style.background = "rgba(255,255,255,0.03)")
              }
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <span style={badgeStyle(METHOD_COLORS[ep.method])}>{ep.method}</span>
              <div>
                <code style={{ fontSize: 13, color: "#F5F5F8" }}>
                  {group.prefix}
                  {ep.path === "/" ? "" : ep.path}
                </code>
                <div style={{ fontSize: 12, color: "#B8B5CC", marginTop: 2 }}>{ep.desc}</div>
              </div>
              <span
                style={{
                  ...badgeStyle(authInfo.color + "99"),
                  fontSize: 10,
                }}
              >
                {authInfo.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StatCard({ value, label }: { value: string; label: string }) {
  return (
    <div
      style={{
        background: "rgba(255,255,255,0.04)",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: 12,
        padding: "1.25rem 1.5rem",
        textAlign: "center",
      }}
    >
      <div
        style={{
          fontSize: 32,
          fontWeight: 800,
          background: "linear-gradient(135deg, #FF6B4A, #FFB088)",
          WebkitBackgroundClip: "text",
          WebkitTextFillColor: "transparent",
        }}
      >
        {value}
      </div>
      <div style={{ fontSize: 13, color: "#B8B5CC", marginTop: 4 }}>{label}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main Page                                                         */
/* ------------------------------------------------------------------ */

export default function ApiArchitecturePage() {
  const [selectedRouter, setSelectedRouter] = useState<string>(ROUTERS[0].id);
  const [view, setView] = useState<"overview" | "endpoints" | "flow">("overview");

  const totalEndpoints = ROUTERS.reduce((n, r) => n + r.endpoints.length, 0);
  const selected = ROUTERS.find((r) => r.id === selectedRouter) || ROUTERS[0];

  return (
    <div style={pageStyle}>
      {/* Nav */}
      <header style={headerStyle}>
        <Link to="/" style={{ textDecoration: "none", display: "flex", alignItems: "center", gap: 8 }}>
          <BrandLogo variant="dark" />
        </Link>
        <nav style={{ display: "flex", gap: "0.5rem" }}>
          {(["overview", "endpoints", "flow"] as const).map((v) => (
            <button
              key={v}
              onClick={() => {
                setView(v);
                if (v === "endpoints" && !selectedRouter) {
                  setSelectedRouter(ROUTERS[0].id);
                }
              }}
              style={{
                padding: "0.4rem 1rem",
                borderRadius: 8,
                border: "1px solid",
                borderColor: view === v ? "#FF6B4A80" : "rgba(255,255,255,0.12)",
                background: view === v ? "#FF6B4A22" : "transparent",
                color: view === v ? "#FF6B4A" : "#B8B5CC",
                cursor: "pointer",
                fontSize: 13,
                fontWeight: 600,
                textTransform: "capitalize",
                transition: "all 0.15s",
              }}
            >
              {v === "flow" ? "Data Flow" : v}
            </button>
          ))}
        </nav>
        <Link
          to="/dashboard"
          style={{
            padding: "0.45rem 1rem",
            borderRadius: 8,
            background: "#FF6B4A",
            color: "#fff",
            fontSize: 13,
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          Console &rarr;
        </Link>
      </header>

      {/* Hero */}
      <section style={{ ...sectionStyle, textAlign: "center", paddingBottom: "1.5rem" }}>
        <h1
          style={{
            fontSize: "clamp(1.75rem, 4vw, 2.75rem)",
            fontWeight: 700,
            margin: 0,
            color: "#FFFFFF",
          }}
        >
          API Architecture
        </h1>
        <p style={{ color: "#B8B5CC", fontSize: 16, marginTop: 8, maxWidth: 600, marginInline: "auto" }}>
          Complete reference for every Ragentric API endpoint, authentication flow, caching
          tiers, and the hybrid search pipeline.
        </p>

        {/* Stats row */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: "1rem",
            maxWidth: 700,
            margin: "2rem auto 0",
          }}
        >
          <StatCard value={String(ROUTERS.length)} label="API Groups" />
          <StatCard value={String(totalEndpoints)} label="Endpoints" />
          <StatCard value="3" label="Cache Tiers" />
          <StatCard value="SSE" label="Streaming" />
        </div>
      </section>

      {/* OVERVIEW VIEW */}
      {view === "overview" && (
        <section style={sectionStyle}>
          <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: "1.25rem" }}>
            API Groups
          </h2>
          <div style={gridStyle}>
            {ROUTERS.map((g) => (
              <RouterCard
                key={g.id}
                group={g}
                onClick={() => {
                  setSelectedRouter(g.id);
                  setView("endpoints");
                }}
              />
            ))}
          </div>

          <h2 style={{ fontSize: 22, fontWeight: 700, marginTop: "3rem", marginBottom: "1.25rem" }}>
            System Architecture
          </h2>
          <div
            style={{
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 16,
              padding: "2rem",
            }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: "1.5rem",
              }}
            >
              {[
                {
                  icon: "🔐",
                  title: "Authentication",
                  items: ["Supabase Auth (JWT)", "API Key exchange → scoped JWT", "HMAC webhooks (Razorpay)", "Role-based admin access"],
                },
                {
                  icon: "🗄️",
                  title: "Database",
                  items: ["PostgreSQL (pooled)", "pgvector for embeddings", "tsvector + GIN full-text search", "Multi-tenant isolation"],
                },
                {
                  icon: "🔍",
                  title: "Search & Agentic Pipeline",
                  items: ["Hybrid search (RRF)", "Dense vectors (gemini-embedding-001)", "Sparse GIN keyword matching", "Agentic web-research tool loop"],
                },
                {
                  icon: "🧠",
                  title: "LLM Layer",
                  items: ["Gemini model failover chain", "Split timeouts (embed/TTFT/stream)", "OpenAI secondary fallback", "Tenacity retry with backoff"],
                },
                {
                  icon: "⚡",
                  title: "Caching",
                  items: ["L1: In-memory dict (< 1ms)", "L2: DB ResponseCache (~ 5ms)", "Semantic: embedding sim ≥ 0.96", "knowledge_version scoping"],
                },
                {
                  icon: "💳",
                  title: "Billing",
                  items: ["Razorpay integration", "Atomic SQL quota gates", "HMAC webhook verification", "Idempotent payment processing"],
                },
              ].map((block, i) => (
                <div key={i}>
                  <div style={{ fontSize: 20, marginBottom: 6 }}>
                    {block.icon}{" "}
                    <span style={{ fontWeight: 700, fontSize: 15 }}>{block.title}</span>
                  </div>
                  <ul
                    style={{
                      margin: 0,
                      paddingLeft: 18,
                      fontSize: 13,
                      color: "#B8B5CC",
                      lineHeight: 1.8,
                    }}
                  >
                    {block.items.map((item, j) => (
                      <li key={j}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ENDPOINTS VIEW */}
      {view === "endpoints" && (
        <section style={sectionStyle}>
          <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap" }}>
            <div style={{ minWidth: 210, display: "flex", flexDirection: "column", gap: 4 }}>
              {ROUTERS.map((g) => (
                <button
                  key={g.id}
                  onClick={() => setSelectedRouter(g.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "0.55rem 0.75rem",
                    borderRadius: 8,
                    border: "none",
                    background:
                      selectedRouter === g.id ? `${g.color}24` : "transparent",
                    color: selectedRouter === g.id ? "#FFFFFF" : "#B8B5CC",
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 600,
                    textAlign: "left",
                    transition: "all 0.15s",
                    width: "100%",
                  }}
                >
                  <span>{g.icon}</span> {g.label}
                  <span
                    style={{
                      marginLeft: "auto",
                      fontSize: 11,
                      color: "#8E8B9F",
                    }}
                  >
                    {g.endpoints.length}
                  </span>
                </button>
              ))}
            </div>

            <div style={{ flex: 1, minWidth: 0 }}>
              <EndpointTable group={selected} />
            </div>
          </div>
        </section>
      )}

      {/* DATA FLOW VIEW */}
      {view === "flow" && (
        <section style={sectionStyle}>
          <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: "1.25rem" }}>
            Chat Request Pipeline
          </h2>
          <p style={{ color: "#B8B5CC", fontSize: 14, marginBottom: "1.5rem" }}>
            Every chat message traverses these stages in order. Cached hits short-circuit at stage 4.
          </p>
          <FlowDiagram />

          <h2 style={{ fontSize: 22, fontWeight: 700, marginTop: "3rem", marginBottom: "1.25rem" }}>
            Cache Tiers
          </h2>
          <CacheTiers />

          <h2 style={{ fontSize: 22, fontWeight: 700, marginTop: "3rem", marginBottom: "1.25rem" }}>
            Auth Flows
          </h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "1rem" }}>
            {[
              {
                title: "Console (JWT)",
                color: "#6366f1",
                steps: [
                  "1. User logs in via Supabase Auth",
                  "2. Frontend stores access_token",
                  "3. Every request sends Authorization: Bearer <token>",
                  "4. Backend verifies with Supabase, loads user + company",
                ],
              },
              {
                title: "Widget (Session JWT)",
                color: "#178A5B",
                steps: [
                  "1. Website loads widget.js with public ag_widget_... ID",
                  "2. Widget calls POST /widget/sessions with API key",
                  "3. Backend returns short-lived scoped JWT (4h)",
                  "4. All widget chat uses session JWT",
                ],
              },
              {
                title: "Webhook (HMAC)",
                color: "#FF6B4A",
                steps: [
                  "1. Razorpay sends POST to /billing/webhooks/razorpay",
                  "2. Backend computes HMAC-SHA256 of body",
                  "3. Compares with X-Razorpay-Signature header",
                  "4. Idempotent: ProcessedWebhook dedup table",
                ],
              },
            ].map((flow, i) => (
              <div
                key={i}
                style={{
                  background: `${flow.color}10`,
                  border: `1px solid ${flow.color}38`,
                  borderRadius: 12,
                  padding: "1.25rem",
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 15, color: flow.color, marginBottom: 10 }}>
                  {flow.title}
                </div>
                {flow.steps.map((step, j) => (
                  <div
                    key={j}
                    style={{
                      fontSize: 13,
                      color: "#E3E4EA",
                      padding: "4px 0",
                      borderBottom:
                        j < flow.steps.length - 1
                          ? "1px solid rgba(255,255,255,0.06)"
                          : "none",
                    }}
                  >
                    {step}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Footer */}
      <footer
        style={{
          textAlign: "center",
          padding: "2rem",
          borderTop: "1px solid rgba(255,255,255,0.08)",
          color: "#8E8B9F",
          fontSize: 13,
        }}
      >
        Ragentric API v1 &middot; {totalEndpoints} endpoints &middot; Multi-tenant architecture
      </footer>
    </div>
  );
}
