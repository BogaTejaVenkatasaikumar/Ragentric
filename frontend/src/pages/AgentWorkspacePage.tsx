import React, { useEffect, useState } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  PlayCircle,
  Pause,
  Trash2,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  Headphones,
  ShieldCheck,
  Briefcase,
  Edit3,
  Save,
  Terminal,
  Copy,
  Check,
  Code2,
  ShoppingBag,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { StatusBadge } from '../components/StatusBadge';
import { Modal } from '../components/Modal';
import { AgentTabsNav } from '../components/AgentTabsNav';
import { InstagramModal, InstagramIcon, IGIntegration } from '../components/InstagramModal';
import { useToast } from '../components/ToastProvider';
import { apiGetCached, apiRequest, Agent } from '../api/client';
import { EMAIL_PATTERN, isValidSupportEmail, SUPPORT_EMAIL_ERROR } from '../lib/validation';

type CodeLang = 'python' | 'javascript' | 'curl' | 'php';
const CODE_LANGS: { key: CodeLang; label: string }[] = [
  { key: 'python', label: 'Python' },
  { key: 'javascript', label: 'Node.js / JS' },
  { key: 'curl', label: 'cURL' },
  { key: 'php', label: 'PHP' },
];

interface KnowledgeCheckData {
  agent_id: string;
  agent_name: string;
  total_documents: number;
  ready_documents: number;
  total_chunks: number;
  total_faqs: number;
  total_products?: number;
  cached_responses_count: number;
  compiled_prompt: string;
  is_healthy: boolean;
  coverage_score: number;
  industry: string;
  tone: string;
  suggestions: string[];
}

export const AgentWorkspacePage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const [agent, setAgent] = useState<Agent | null>(() => {
    const mem = agentId ? apiGetCached<Agent>(`/agents/${agentId}`) : null;
    if (mem) return mem;
    try {
      const s = sessionStorage.getItem(`ragentric_agent_${agentId}`);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  });
  const [isLoading, setIsLoading] = useState(() => {
    if (agentId && apiGetCached<Agent>(`/agents/${agentId}`)) return false;
    try {
      return !sessionStorage.getItem(`ragentric_agent_${agentId}`);
    } catch {
      return true;
    }
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Knowledge Check State (used for readiness checklist only)
  const [kbCheck, setKbCheck] = useState<KnowledgeCheckData | null>(() =>
    agentId ? apiGetCached<KnowledgeCheckData>(`/agents/${agentId}/knowledge-check`) : null
  );

  // Business Profile & Industry Configuration State
  const [isEditingConfig, setIsEditingConfig] = useState(false);
  const [editIndustry, setEditIndustry] = useState('Technology & SaaS');
  const [editAudience, setEditAudience] = useState('');
  const [editOfferings, setEditOfferings] = useState('');
  const [editPolicies, setEditPolicies] = useState('');
  const [editTone, setEditTone] = useState('Friendly, warm, and professional');
  const [editHours, setEditHours] = useState('Monday - Friday, 9:00 AM - 6:00 PM EST');
  const [editEscalation, setEditEscalation] = useState('');
  const [editHandoffWebhook, setEditHandoffWebhook] = useState('');
  const [editHandoffEmail, setEditHandoffEmail] = useState('');
  const [editFallback, setEditFallback] = useState('');
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [configSaveMsg, setConfigSaveMsg] = useState<string | null>(null);
  const [configErrorMsg, setConfigErrorMsg] = useState<string | null>(null);

  // Code section state
  const [codeLang, setCodeLang] = useState<CodeLang>('python');
  const [apiMode, setApiMode] = useState<'stream' | 'json'>('stream');
  const [copiedCode, setCopiedCode] = useState(false);

  // ── Instagram Integration State ───────────────────────────────────────────
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();
  const [isIGModalOpen, setIsIGModalOpen] = useState(false);
  const [igIntegration, setIgIntegration] = useState<IGIntegration | null>(null);

  const navigate = useNavigate();

  const fetchAgent = async () => {
    if (!agentId) return;
    const cached =
      apiGetCached<Agent>(`/agents/${agentId}`) ||
      (() => {
        try {
          const s = sessionStorage.getItem(`ragentric_agent_${agentId}`);
          return s ? (JSON.parse(s) as Agent) : null;
        } catch {
          return null;
        }
      })();
    if (cached) {
      setAgent(cached);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    setLoadError(null);

    // Kick off all three reads in parallel instead of a sequential waterfall
    const checkPromise = apiRequest<KnowledgeCheckData>(`/agents/${agentId}/knowledge-check`)
      .then((checkData) => setKbCheck(checkData))
      .catch((e) => console.warn('Could not fetch knowledge check data:', e));

    const igPromise = apiRequest<IGIntegration>(`/integrations/instagram/${agentId}`)
      .then((ig) => {
        setIgIntegration(ig);
      })
      .catch(() => {});

    try {
      const data = await apiRequest<Agent>(`/agents/${agentId}`);
      setAgent(data);
      try {
        sessionStorage.setItem(`ragentric_agent_${agentId}`, JSON.stringify(data));
      } catch {}

      const cfg = data.configuration || {};
      setEditIndustry(cfg.industry || 'Technology & SaaS');
      setEditAudience(cfg.target_audience || '');
      setEditOfferings(cfg.core_offerings || '');
      setEditPolicies(cfg.operating_policies || '');
      setEditTone(cfg.tone_of_voice || 'Friendly, warm, and professional');
      setEditHours(cfg.operating_hours || 'Monday - Friday, 9:00 AM - 6:00 PM EST');
      setEditEscalation(cfg.escalation_contact || '');
      setEditHandoffWebhook(cfg.handoff_webhook_url || '');
      setEditHandoffEmail(cfg.handoff_email || '');
      setEditFallback(cfg.fallback_message || '');
    } catch (err: any) {
      if (!cached) {
        setLoadError(err.message || 'Failed to load agent');
      }
    } finally {
      setIsLoading(false);
    }
    await Promise.allSettled([checkPromise, igPromise]);
  };

  useEffect(() => {
    if (agentId) fetchAgent();
  }, [agentId]);

  useEffect(() => {
    const igStatus = searchParams.get('ig');
    if (!igStatus) return;
    if (igStatus === 'connected') {
      showToast('Instagram account connected!');
      setIsIGModalOpen(true);
      if (agentId) {
        apiRequest<IGIntegration>(`/integrations/instagram/${agentId}`)
          .then((ig) => setIgIntegration(ig))
          .catch(() => {});
      }
    } else if (igStatus === 'error') {
      const reason = searchParams.get('reason') || 'Could not complete Instagram login.';
      showToast(`Instagram connection failed: ${reason.replace(/_/g, ' ')}`, 'error');
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('ig');
    nextParams.delete('reason');
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams, agentId, showToast]);

  const handlePublish = async () => {
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await apiRequest<Agent>(`/agents/${agentId}/publish`, {
        method: 'POST',
      });
      setAgent(updated);
      try {
        sessionStorage.setItem(`ragentric_agent_${agentId}`, JSON.stringify(updated));
      } catch {}
      setActionSuccess('Agent successfully published and live!');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err: any) {
      setActionError(err.message || 'Failed to publish agent');
    } finally {
      setActionLoading(false);
    }
  };

  const handlePause = async () => {
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await apiRequest<Agent>(`/agents/${agentId}/pause`, {
        method: 'POST',
      });
      setAgent(updated);
      try {
        sessionStorage.setItem(`ragentric_agent_${agentId}`, JSON.stringify(updated));
      } catch {}
      setActionSuccess('Agent paused.');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err: any) {
      setActionError(err.message || 'Failed to pause agent');
    } finally {
      setActionLoading(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agent) return;
    if (!isValidSupportEmail(editEscalation)) {
      setConfigErrorMsg(SUPPORT_EMAIL_ERROR);
      return;
    }
    setIsSavingConfig(true);
    setConfigSaveMsg(null);
    setConfigErrorMsg(null);
    try {
      const updatedConfig = {
        ...(agent.configuration || {}),
        industry: editIndustry,
        target_audience: editAudience,
        core_offerings: editOfferings,
        operating_policies: editPolicies,
        tone_of_voice: editTone,
        operating_hours: editHours,
        escalation_contact: editEscalation.trim(),
        handoff_webhook_url: editHandoffWebhook.trim(),
        handoff_email: editHandoffEmail.trim(),
        fallback_message: editFallback,
      };

      const updatedAgent = await apiRequest<Agent>(`/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ configuration: updatedConfig }),
      });

      setAgent(updatedAgent);
      try {
        sessionStorage.setItem(`ragentric_agent_${agent.id}`, JSON.stringify(updatedAgent));
      } catch {}
      apiRequest<KnowledgeCheckData>(`/agents/${agent.id}/knowledge-check`)
        .then((checkData) => setKbCheck(checkData))
        .catch(() => {});
      setIsEditingConfig(false);
      setConfigSaveMsg('Business context saved and grounding prompt updated!');
      setTimeout(() => setConfigSaveMsg(null), 4000);
    } catch (err: any) {
      setConfigErrorMsg(err.message || 'Failed to update business configuration.');
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleDelete = async () => {
    setActionLoading(true);
    setDeleteError(null);
    try {
      await apiRequest(`/agents/${agentId}`, { method: 'DELETE' });
      try {
        sessionStorage.removeItem(`ragentric_agent_${agentId}`);
      } catch {}
      navigate('/dashboard');
    } catch (err: any) {
      setDeleteError(err.message || 'Failed to delete agent');
      setActionLoading(false);
    }
  };

  // ── Instagram Handlers ────────────────────────────────────────────────────
  const fetchIGIntegration = async () => {
    if (!agentId) return;
    try {
      const data = await apiRequest<IGIntegration>(`/integrations/instagram/${agentId}`);
      setIgIntegration(data);
    } catch {
      setIgIntegration(null);
    }
  };

  const handleOpenIGModal = async () => {
    setIsIGModalOpen(true);
    await fetchIGIntegration();
  };

  if (isLoading) {
    return (
      <Layout>
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="w-7 h-7 border-2 border-[#15112B] border-t-transparent rounded-full animate-spin" />
        </div>
      </Layout>
    );
  }

  if (loadError || !agent) {
    const isTransient = /bad gateway|502|503|504|failed to fetch|network/i.test(loadError || '');
    return (
      <Layout>
        <div className="p-6 rounded-2xl bg-white border border-[#E3E4EA] text-center max-w-md mx-auto my-12 shadow-sm">
          <AlertCircle className="w-10 h-10 text-red-500 mx-auto mb-3" />
          <h2 className="text-base font-semibold font-heading text-[#15112B] mb-1">
            {isTransient ? 'Backend Temporarily Unavailable' : 'Agent Not Found'}
          </h2>
          <p className="text-xs text-[#5B586F] mb-4">
            {isTransient
              ? 'The API server is restarting or momentarily unreachable. Please retry.'
              : (loadError || 'This agent may have been removed.')}
          </p>
          <div className="flex items-center justify-center gap-2.5">
            {isTransient && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition cursor-pointer"
              >
                Retry
              </button>
            )}
            <Link
              to="/dashboard"
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium transition ${
                isTransient
                  ? 'border border-[#E3E4EA] bg-white text-[#15112B] hover:bg-[#F5F5F8]'
                  : 'bg-[#15112B] text-white hover:bg-[#2D2750]'
              }`}
            >
              Return to Dashboard
            </Link>
          </div>
        </div>
      </Layout>
    );
  }

  const isPublished = agent.status === 'published';
  const hasKnowledge = agent.knowledge_status === 'ready' || (kbCheck && (kbCheck.ready_documents > 0 || kbCheck.total_faqs > 0 || (kbCheck.total_products || 0) > 0));

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6 font-sans">
        {/* Header Bar */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] text-[#15112B] flex items-center justify-center shrink-0 border border-[#E3E4EA]">
              {agent.template_icon === 'ShoppingBag' ? (
                <ShoppingBag className="w-6 h-6 text-[#15112B]" />
              ) : (
                <Headphones className="w-6 h-6 text-[#15112B]" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-semibold text-[#15112B]">
                  {agent.template_name || 'Ragentric Support Specialist'}
                </span>
                <StatusBadge status={agent.status} />
              </div>
              <h1 className="text-xl sm:text-2xl font-semibold font-heading text-[#15112B]">{agent.name}</h1>
            </div>
          </div>
          <div className="flex items-center gap-3 self-end sm:self-center">
            {isPublished ? (
              <button
                onClick={handlePause}
                disabled={actionLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
              >
                {actionLoading ? (
                  <span className="w-3.5 h-3.5 border border-[#5B586F] border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Pause className="w-3.5 h-3.5 text-[#5B586F]" />
                )}
                {actionLoading ? 'Pausing...' : 'Pause Agent'}
              </button>
            ) : (
              <button
                onClick={handlePublish}
                disabled={actionLoading}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {actionLoading ? (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <PlayCircle className="w-4 h-4" />
                )}
                {actionLoading ? 'Publishing...' : 'Publish Agent'}
              </button>
            )}

            {/* ── Connect Instagram Button ──────────────────────────────── */}
            <button
              type="button"
              onClick={handleOpenIGModal}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-semibold transition cursor-pointer shadow-sm ${
                igIntegration?.status === 'active'
                  ? 'bg-[#FDF2F8] border-[#FBCFE8] text-[#9D174D] hover:bg-[#FCE7F3]'
                  : igIntegration?.status === 'paused'
                  ? 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100'
                  : 'bg-white border-[#E3E4EA] text-[#15112B] hover:bg-[#F5F5F8]'
              }`}
              title="Connect Instagram"
            >
              <InstagramIcon
                className={`w-4 h-4 shrink-0 ${
                  igIntegration?.status === 'active'
                    ? 'text-[#DD2A7B]'
                    : igIntegration?.status === 'paused'
                    ? 'text-amber-500'
                    : 'text-[#5B586F]'
                }`}
              />
              {igIntegration?.status === 'active'
                ? 'Instagram Active'
                : igIntegration?.status === 'paused'
                ? 'Instagram Paused'
                : 'Connect Instagram'}
              {igIntegration?.status === 'active' && (
                <span className="w-2 h-2 rounded-full bg-[#DD2A7B] animate-pulse" />
              )}
            </button>

            <button
              onClick={() => setIsDeleteModalOpen(true)}
              className="p-2.5 rounded-xl text-[#5B586F] hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-100 transition cursor-pointer"
              title="Delete Agent"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Action feedback banners */}
        {actionSuccess && (
          <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-[#EAF6EE] border border-[#B8E3CA] text-[#178A5B] text-xs font-medium animate-fade-in">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {actionSuccess}
          </div>
        )}
        {actionError && (
          <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium animate-fade-in">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {actionError}
          </div>
        )}

        {/* Workspace Sub-Navigation Tabs */}
        <AgentTabsNav
          agentId={agent.id}
          hasKnowledge={Boolean(hasKnowledge)}
          totalProducts={kbCheck?.total_products ?? 0}
        />

        {/* ── AGENT PERSONA & INDUSTRY INPUTS CARD ── */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex items-center justify-between border-b border-[#E3E4EA] pb-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Briefcase className="w-4 h-4 text-[#15112B]" />
                <h2 className="text-base font-heading font-semibold text-[#15112B]">
                  Industry Tailoring &amp; Business Context
                </h2>
              </div>
              <p className="text-xs text-[#5B586F]">
                Fine-tune your company's offerings, target audience, and safety policies. Updates instantly recompile the LLM system prompt.
              </p>
            </div>
            <button
              onClick={() => setIsEditingConfig(!isEditingConfig)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer shadow-sm"
            >
              <Edit3 className="w-3.5 h-3.5 text-[#15112B]" />
              {isEditingConfig ? 'Cancel' : 'Edit Context'}
            </button>
          </div>

          {configSaveMsg && (
            <div className="p-3.5 rounded-xl bg-[#EAF6EE] border border-[#B8E3CA] text-[#178A5B] text-xs font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#178A5B]" />
              <span>{configSaveMsg}</span>
            </div>
          )}
          {configErrorMsg && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{configErrorMsg}</span>
              </div>
              <button type="button" onClick={() => setConfigErrorMsg(null)} className="text-[11px] underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {isEditingConfig ? (
            <form onSubmit={handleSaveConfig} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Industry Domain</label>
                  <select
                    value={editIndustry}
                    onChange={(e) => setEditIndustry(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  >
                    <option value="Technology & SaaS">Technology &amp; SaaS</option>
                    <option value="Healthcare & Medical Clinic">Healthcare &amp; Medical Clinic</option>
                    <option value="E-Commerce & Retail">E-Commerce &amp; Retail</option>
                    <option value="Real Estate & Property Management">Real Estate &amp; Property Management</option>
                    <option value="Hospitality & Hotels">Hospitality &amp; Hotels</option>
                    <option value="Financial Services & Insurance">Financial Services &amp; Insurance</option>
                    <option value="Coaching & Education">Coaching &amp; Education</option>
                    <option value="Professional Services & Agency">Professional Services &amp; Agency</option>
                    <option value="General Business">General Business</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Target Audience</label>
                  <input
                    type="text"
                    value={editAudience}
                    onChange={(e) => setEditAudience(e.target.value)}
                    placeholder="e.g. Developers, trial leads, patients, hotel guests"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Core Offerings &amp; Key Services</label>
                <textarea
                  rows={2}
                  value={editOfferings}
                  onChange={(e) => setEditOfferings(e.target.value)}
                  placeholder="Describe your core products, services, and subscription plans..."
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Key Business Policies &amp; Rules</label>
                <textarea
                  rows={2}
                  value={editPolicies}
                  onChange={(e) => setEditPolicies(e.target.value)}
                  placeholder="e.g. 14-day refund policy, cancel bookings 24h prior, never offer medical diagnosis..."
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Tone of Voice</label>
                  <input
                    type="text"
                    value={editTone}
                    onChange={(e) => setEditTone(e.target.value)}
                    placeholder="e.g. Friendly, warm, and professional"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Operating Hours</label>
                  <input
                    type="text"
                    value={editHours}
                    onChange={(e) => setEditHours(e.target.value)}
                    placeholder="e.g. Monday - Friday, 9:00 AM - 6:00 PM EST"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Customer Support Email</label>
                  <input
                    type="email"
                    pattern={EMAIL_PATTERN}
                    title="Enter a valid email address (e.g. support@company.com)"
                    value={editEscalation}
                    onChange={(e) => setEditEscalation(e.target.value)}
                    placeholder="e.g. support@company.com"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Handoff Alert Email (Optional)</label>
                  <input
                    type="email"
                    value={editHandoffEmail}
                    onChange={(e) => setEditHandoffEmail(e.target.value)}
                    placeholder="team@company.com"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Slack / Zapier / Ticket Webhook URL (Optional)</label>
                  <input
                    type="url"
                    value={editHandoffWebhook}
                    onChange={(e) => setEditHandoffWebhook(e.target.value)}
                    placeholder="https://hooks.slack.com/services/..."
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Fallback Statement</label>
                  <input
                    type="text"
                    value={editFallback}
                    onChange={(e) => setEditFallback(e.target.value)}
                    placeholder="Fallback message when unverified..."
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsEditingConfig(false)}
                  className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingConfig}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {isSavingConfig ? 'Saving...' : 'Save & Recompile Prompt'}
                </button>
              </div>
            </form>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F] block">Industry &amp; Audience</span>
                <p className="text-[#15112B] font-semibold">{editIndustry}</p>
                <p className="text-[#5B586F]">{editAudience || 'No specific audience set'}</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F] block">Core Offerings</span>
                <p className="text-[#15112B] font-semibold">{editOfferings || 'General company solutions'}</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F] block">Operating Policies &amp; Rules</span>
                <p className="text-[#15112B] font-semibold">{editPolicies || 'Default factual guidelines'}</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F] block">Customer Support Email</span>
                <p className="text-[#178A5B] font-semibold">{editEscalation || 'Not configured'}</p>
                <p className="text-[#5B586F]">{editHours}</p>
              </div>
            </div>
          )}
        </div>

        {/* Readiness Checklist Card */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#5B586F] mb-5 font-heading">
            Deployment Readiness Checklist
          </h2>
          <div className="space-y-3.5">
            <div className="flex items-center justify-between p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <div className="flex items-center gap-3.5">
                <CheckCircle2 className="w-5 h-5 text-[#178A5B] shrink-0" />
                <div>
                  <span className="font-semibold text-sm text-[#15112B] block">Agent Instructions &amp; Tone</span>
                  <span className="text-xs text-[#5B586F]">
                    Tone: {editTone || 'Friendly and professional'} &bull; Customer Support Email:{' '}
                    {editEscalation || 'Not configured'}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <div className="flex items-center gap-3.5">
                {hasKnowledge ? (
                  <CheckCircle2 className="w-5 h-5 text-[#178A5B] shrink-0" />
                ) : (
                  <AlertCircle className="w-5 h-5 text-[#C47D00] shrink-0" />
                )}
                <div>
                  <span className="font-semibold text-sm text-[#15112B] block">
                    Company Knowledge Base
                  </span>
                  <span className="text-xs text-[#5B586F]">
                    {hasKnowledge
                      ? 'Approved documents & FAQs are parsed, indexed, and grounded.'
                      : 'Add at least one document or FAQ to ground your agent.'}
                  </span>
                </div>
              </div>
              <Link
                to={`/dashboard/agents/${agent.id}/knowledge`}
                className="text-xs font-medium text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1 transition"
              >
                {hasKnowledge ? 'Manage Knowledge' : 'Upload Files'} <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            <div className="flex items-center justify-between p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <div className="flex items-center gap-3.5">
                <ShieldCheck className="w-5 h-5 text-[#178A5B] shrink-0" />
                <div>
                  <span className="font-semibold text-sm text-[#15112B] block">
                    Zero-Hallucination Fallback
                  </span>
                  <span className="text-xs text-[#5B586F]">
                    Strict knowledge boundary active. Unknown inquiries escalate to human support.
                  </span>
                </div>
              </div>
              <Link
                to={`/dashboard/agents/${agent.id}/test`}
                className="text-xs font-medium text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1 transition"
              >
                Test in Playground <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        </div>

        {/* ── API INTEGRATION CODE SECTION ── */}
        {(() => {
          const baseUrl =
            (window.location.port === '5173'
              ? `${window.location.protocol}//${window.location.hostname}:8000`
              : window.location.origin);
          const chatUrl = `${baseUrl}/api/v1/agents/${agent.id}/chat`;
          const chatStreamUrl = `${baseUrl}/api/v1/agents/${agent.id}/chat/stream`;

          const snippets: Record<'stream' | 'json', Record<CodeLang, string>> = {
            stream: {
              python: `import json
import sys
import requests

# Live API key & configuration
API_KEY = "af_live_YOUR_KEY_HERE"
url = "${chatStreamUrl}"

response = requests.post(
    url,
    headers={
        "X-API-Key": API_KEY,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
    },
    json={
        "message": "Hello, what policies do you have?",
        "session_id": "user_session_123"   # optional
    },
    stream=True
)

if response.status_code != 200:
    print(f"Error {response.status_code}: {response.text}")
    sys.exit(1)

print("Agent Reply: ", end="", flush=True)

# Retrieve and process real-time SSE token stream
full_reply = ""
for line in response.iter_lines(decode_unicode=True):
    if not line or not line.startswith("data: "):
        continue
    try:
        data = json.loads(line[6:])
        if data.get("type") == "delta":
            token = data.get("text", "")
            full_reply += token
            sys.stdout.write(token)
            sys.stdout.flush()
    except json.JSONDecodeError:
        pass

print()`,

              javascript: `// Node.js or Browser Fetch with ReadableStream
const API_KEY = "af_live_YOUR_KEY_HERE";
const streamUrl = "${chatStreamUrl}";

async function streamChat(message, onToken) {
  const response = await fetch(streamUrl, {
    method: "POST",
    headers: {
      "X-API-Key": API_KEY,
      "Content-Type": "application/json",
      "Accept": "text/event-stream"
    },
    body: JSON.stringify({
      message,
      session_id: "user_session_123"
    })
  });

  if (!response.ok) {
    throw new Error(\`API Error \${response.status}: \${await response.text()}\`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullReply = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (line.startsWith("data: ")) {
        try {
          const payload = JSON.parse(line.slice(6));
          if (payload.type === "delta" && payload.text) {
            fullReply += payload.text;
            if (onToken) onToken(payload.text);
          }
        } catch (err) {}
      }
    }
  }

  return fullReply;
}

// Example usage:
process.stdout.write("Agent Reply: ");
const reply = await streamChat(
  "Hello, what can you help me with?",
  (token) => process.stdout.write(token)
);
console.log();`,

              curl: `# Stream real-time tokens using Server-Sent Events (SSE)
curl -N -X POST "${chatStreamUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: text/event-stream" \\
  -H "X-API-Key: af_live_YOUR_KEY_HERE" \\
  -d '{
    "message": "Hello, what can you help me with?",
    "session_id": "user_session_123"
  }'`,

              php: `<?php
// PHP — Server-Sent Events (SSE) Stream
$apiKey = "af_live_YOUR_KEY_HERE";
$url    = "${chatStreamUrl}";

$payload = json_encode([
    "message"    => "Hello, what can you help me with?",
    "session_id" => "user_session_123",
]);

echo "Agent Reply: ";

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => $payload,
    CURLOPT_HTTPHEADER     => [
        "Content-Type: application/json",
        "Accept: text/event-stream",
        "X-API-Key: " . $apiKey,
    ],
    CURLOPT_WRITEFUNCTION  => function($ch, $chunk) {
        $lines = explode("\\n", $chunk);
        foreach ($lines as $line) {
            if (str_starts_with($line, "data: ")) {
                $data = json_decode(substr($line, 6), true);
                if (isset($data['type']) && $data['type'] === 'delta') {
                    echo $data['text'];
                    flush();
                }
            }
        }
        return strlen($chunk);
    }
]);

curl_exec($ch);
curl_close($ch);
echo PHP_EOL;`,
            },

            json: {
              python: `import requests

# Your live API key — keep this secret!
API_KEY = "af_live_YOUR_KEY_HERE"

url = "${chatUrl}"

response = requests.post(
    url,
    headers={
        "X-API-Key": API_KEY,
        "Content-Type": "application/json"
    },
    json={
        "message": "Hello, what can you help me with?",
        "session_id": "user_session_123"   # optional
    }
)

if response.status_code == 200:
    data = response.json()
    reply = data.get("message")
    print("Agent Reply:", reply)
else:
    print(f"Error {response.status_code}:", response.text)`,

              javascript: `// Node.js / Browser fetch
const API_KEY = "af_live_YOUR_KEY_HERE";

async function chatWithAgent(message, sessionId = "user_123") {
  const response = await fetch("${chatUrl}", {
    method: "POST",
    headers: {
      "X-API-Key": API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message,
      session_id: sessionId,  // optional — groups conversation history
    }),
  });

  if (response.ok) {
    const data = await response.json();
    console.log("Agent Reply:", data.message);
    return data.message;
  } else {
    throw new Error(\`API Error \${response.status}: \${await response.text()}\`);
  }
}

// Usage
chatWithAgent("Hello, what services do you offer?")
  .then(reply => console.log(reply))
  .catch(console.error);`,

              curl: `curl -X POST "${chatUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: af_live_YOUR_KEY_HERE" \\
  -d '{
    "message": "Hello, what can you help me with?",
    "session_id": "user_session_123"
  }'

# Expected response:
# {
#   "message": "Hello! How can I help you today?",
#   "session_id": "user_session_123",
#   "latency_ms": 12
# }`,

              php: `<?php
$apiKey = "af_live_YOUR_KEY_HERE";
$url    = "${chatUrl}";

$payload = json_encode([
    "message"    => "Hello, what can you help me with?",
    "session_id" => "user_session_123",  // optional
]);

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => $payload,
    CURLOPT_HTTPHEADER     => [
        "Content-Type: application/json",
        "X-API-Key": $apiKey,
    ],
]);

$response = curl_exec($ch);
$status   = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

$data = json_decode($response, true);

if ($status === 200) {
    echo "Agent Reply: " . $data["message"] . PHP_EOL;
} else {
    echo "Error $status: " . ($data["detail"] ?? $response) . PHP_EOL;
}`,
            }
          };

          return (
            <div className="rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden shadow-sm">
              {/* Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-5 border-b border-[#E3E4EA]">
                <div className="flex items-center gap-2.5">
                  <Code2 className="w-4 h-4 text-[#15112B]" />
                  <div>
                    <h2 className="text-sm font-semibold font-heading text-[#15112B]">API Integration</h2>
                    <p className="text-[11px] text-[#5B586F]">Connect your app to this agent via REST API</p>
                  </div>
                </div>

                {/* Mode Selector Toggle */}
                <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                  <button
                    onClick={() => setApiMode('stream')}
                    className={`px-3 py-1 text-xs rounded-lg font-medium transition cursor-pointer flex items-center gap-1.5 ${
                      apiMode === 'stream'
                        ? 'bg-[#15112B] text-white shadow-sm'
                        : 'text-[#5B586F] hover:text-[#15112B]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#178A5B] animate-pulse"></span>
                    Real-time Streaming (SSE)
                  </button>
                  <button
                    onClick={() => setApiMode('json')}
                    className={`px-3 py-1 text-xs rounded-lg font-medium transition cursor-pointer ${
                      apiMode === 'json'
                        ? 'bg-[#15112B] text-white shadow-sm'
                        : 'text-[#5B586F] hover:text-[#15112B]'
                    }`}
                  >
                    Standard (JSON)
                  </button>
                </div>

                {/* Endpoint pill */}
                <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] font-mono text-[11px] text-[#5B586F] min-w-0 max-w-sm overflow-hidden">
                  <span className="px-2 py-0.5 rounded-md bg-[#15112B] text-white font-bold text-[10px] shrink-0">POST</span>
                  <span className="truncate">/api/v1/agents/<span className="text-[#15112B] font-semibold">{agent.id}</span>{apiMode === 'stream' ? '/chat/stream' : '/chat'}</span>
                </div>
              </div>

              {/* Language Tab Bar */}
              <div className="flex items-center gap-1 px-6 pt-4 border-b border-[#E3E4EA] overflow-x-auto bg-[#FAFAFC]">
                {CODE_LANGS.map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => setCodeLang(key)}
                    className={`px-3.5 py-1.5 rounded-t-lg text-xs font-medium transition-all cursor-pointer whitespace-nowrap border-b-2 pb-2 ${
                      codeLang === key
                        ? 'border-[#15112B] text-[#15112B] font-semibold'
                        : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Code Block */}
              <div className="relative bg-[#15112B]">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(snippets[apiMode][codeLang]);
                    setCopiedCode(true);
                    setTimeout(() => setCopiedCode(false), 2000);
                  }}
                  className="absolute top-4 right-4 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-white hover:bg-white/20 text-xs font-medium transition cursor-pointer"
                >
                  {copiedCode
                    ? <><Check className="w-3 h-3 text-[#178A5B]" /> Copied!</>
                    : <><Copy className="w-3 h-3" /> Copy</>}
                </button>

                <pre className="text-xs font-mono overflow-x-auto leading-relaxed p-6 pr-24 whitespace-pre text-[#E3E4EA]">
                  {snippets[apiMode][codeLang].split('\n').map((line, i) => {
                    const isComment =
                      line.trim().startsWith('#') ||
                      line.trim().startsWith('//') ||
                      line.trim().startsWith('*') ||
                      line.trim().startsWith('<?');
                    const isKeyword = /^\s*(import|from|const|let|async|function|await|if|else|echo|curl|throw|return|try|catch)\b/.test(line);

                    return (
                      <span
                        key={i}
                        className={`block ${
                          isComment
                            ? 'text-[#8A879D]'
                            : isKeyword
                            ? 'text-[#FF8A65]'
                            : 'text-[#E3E4EA]'
                        }`}
                      >
                        {line.split(/(['"].*?['"])/g).map((part, j) =>
                          /^['"].*['"]$/.test(part)
                            ? <span key={j} className="text-[#4ADE80]">{part}</span>
                            : <span key={j}>{part}</span>
                        )}
                        {'\n'}
                      </span>
                    );
                  })}
                </pre>
              </div>

              {/* Footer hint */}
              <div className="px-6 py-3 border-t border-[#E3E4EA] bg-[#FAFAFC] flex items-center justify-between gap-4">
                <p className="text-[11px] text-[#5B586F]">
                  Generate a live API key from the{' '}
                  <Link to={`/dashboard/agents/${agent.id}/deploy`} className="text-[#FF6B4A] hover:underline font-medium">
                    Deploy page
                  </Link>{' '}
                  and replace <code className="bg-[#E3E4EA] px-1 rounded text-[#15112B]">af_live_YOUR_KEY_HERE</code> above.
                </p>
                <Link
                  to={`/dashboard/agents/${agent.id}/deploy`}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  Get API Keys
                </Link>
              </div>
            </div>
          );
        })()}

        {/* Delete Confirmation Modal */}
        <Modal
          isOpen={isDeleteModalOpen}
          onClose={() => setIsDeleteModalOpen(false)}
          title="Delete AI Agent"
        >
          <div className="space-y-4">
            <p className="text-xs text-[#5B586F] leading-relaxed">
              Are you sure you want to delete <strong className="text-[#15112B]">{agent.name}</strong>? This will permanently remove its knowledge documents, FAQs, and active widget deployments. This action cannot be undone.
            </p>
            {deleteError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs">
                {deleteError}
              </div>
            )}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setIsDeleteModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={actionLoading}
                className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-medium hover:bg-red-700 transition cursor-pointer"
              >
                {actionLoading ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </Modal>

        {/* ── Instagram DM Integration Modal ───────────────────────────────── */}
        {agentId && (
          <InstagramModal
            isOpen={isIGModalOpen}
            onClose={() => setIsIGModalOpen(false)}
            agentId={agentId}
            agentName={agent.name}
            integration={igIntegration}
            onRefresh={fetchIGIntegration}
          />
        )}
      </div>
    </Layout>
  );
};
