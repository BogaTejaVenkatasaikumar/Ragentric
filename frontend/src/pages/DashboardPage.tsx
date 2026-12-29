import React, { useEffect, useState, useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Bot,
  PlusCircle,
  Headphones,
  Sparkles,
  AlertCircle,
  Trash2
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { apiGetCached, apiRequest, Agent, UsageSummary } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { prefetchRouteByPath } from '../lib/routePrefetch';

export const DashboardPage: React.FC = () => {
  const { company } = useAuth();
  const location = useLocation();
  const agentsStorageKey = company?.id ? `ragentric_dashboard_agents_${company.id}` : 'ragentric_dashboard_agents';
  const usageStorageKey = company?.id ? `ragentric_dashboard_usage_${company.id}` : 'ragentric_dashboard_usage';

  const [agents, setAgents] = useState<Agent[]>(() => {
    const mem = apiGetCached<Agent[]>('/agents');
    if (mem) return mem;
    try {
      const s = sessionStorage.getItem(agentsStorageKey);
      return s ? JSON.parse(s) : [];
    } catch {
      return [];
    }
  });
  const [usage, setUsage] = useState<UsageSummary | null>(() => {
    const mem = apiGetCached<UsageSummary>('/usage');
    if (mem) return mem;
    try {
      const s = sessionStorage.getItem(usageStorageKey);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  });
  const [isLoading, setIsLoading] = useState(() => {
    if (apiGetCached<Agent[]>('/agents')) return false;
    try {
      return !sessionStorage.getItem(agentsStorageKey);
    } catch {
      return true;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [isDeleteAllOpen, setIsDeleteAllOpen] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);

  const handleDeleteAllAgents = async () => {
    setIsDeletingAll(true);
    setError(null);
    try {
      await apiRequest<{ deleted_count: number; message: string }>('/agents', {
        method: 'DELETE',
      });
      setAgents([]);
      try {
        sessionStorage.setItem(agentsStorageKey, JSON.stringify([]));
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && (k.startsWith('ragentric_agent_') || k.startsWith('ragentric_docs_') || k.startsWith('ragentric_faqs_'))) {
            sessionStorage.removeItem(k);
          }
        }
      } catch {}
      setIsDeleteAllOpen(false);
      await fetchData();
    } catch (err: any) {
      setError(err.message || 'Failed to delete agents.');
      setIsDeleteAllOpen(false);
    } finally {
      setIsDeletingAll(false);
    }
  };

  const fetchData = useCallback(async () => {
    try {
      const [agentsData, usageData] = await Promise.all([
        apiRequest<Agent[]>('/agents'),
        apiRequest<UsageSummary>('/usage'),
      ]);
      setAgents(agentsData);
      setUsage(usageData);
      setError(null);
      try {
        sessionStorage.setItem(agentsStorageKey, JSON.stringify(agentsData));
        sessionStorage.setItem(usageStorageKey, JSON.stringify(usageData));
      } catch {}
    } catch (err: any) {
      console.error('Failed to load dashboard data:', err);
      setError(err.message || 'Unable to refresh workspace metrics.');
    } finally {
      setIsLoading(false);
    }
  }, [agentsStorageKey, usageStorageKey]);

  useEffect(() => {
    fetchData();
  }, [location.key, fetchData]);

  const publishedCount = agents.filter((a) => a.status === 'published').length;
  const readyKnowledgeCount = agents.filter((a) => a.knowledge_status === 'ready').length;
  const fallbackQuota = company?.plan === 'pro' ? 2000 : 70;
  const effectiveQuota = usage?.monthly_quota ?? fallbackQuota;
  const totalMessages = usage?.total_messages ?? 0;
  const quotaPct =
    usage?.quota_percentage ?? (effectiveQuota > 0 ? (totalMessages / effectiveQuota) * 100 : 0);

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-8 font-sans">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#15112B]">
              Console Overview
            </h1>
            <p className="text-sm text-[#5B586F] mt-1">
              Active workspace for <strong className="text-[#15112B] font-semibold">{company?.name || 'Your Company'}</strong> &bull; Plan: {company?.plan?.toUpperCase() || 'FREE'}
            </p>
          </div>

          <div className="flex items-center gap-3">
            {company?.plan !== 'pro' && (
              <Link
                to="/dashboard/usage"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#FF6B4A] text-xs font-semibold hover:bg-[#FFEAE4] transition"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#FF6B4A]" />
                Upgrade to Pro (₹699)
              </Link>
            )}
            <Link
              to="/agents/new"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs"
            >
              <PlusCircle className="w-4 h-4" />
              Create New Agent
            </Link>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Metric Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-2xl border border-[#E3E4EA] bg-white shadow-xs">
            <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
              Total Agents
            </span>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-3xl font-bold text-[#15112B]">{agents.length}</span>
              <span className="text-xs font-mono font-medium text-[#178A5B] bg-[#EAF6EE] border border-[#B8E3CA] px-2.5 py-0.5 rounded-full">
                {publishedCount} active
              </span>
            </div>
          </div>

          <div className="p-5 rounded-2xl border border-[#E3E4EA] bg-white shadow-xs">
            <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
              Monthly Usage
            </span>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-3xl font-bold text-[#15112B]">{totalMessages}</span>
              <span className="text-xs text-[#5B586F] font-mono">of {effectiveQuota}</span>
            </div>
            <div className="mt-3 w-full bg-[#F5F5F8] h-1.5 rounded-full overflow-hidden border border-[#E3E4EA]">
              <div
                className="bg-[#15112B] h-full rounded-full transition-all duration-500"
                style={{ width: `${Math.min(100, quotaPct)}%` }}
              />
            </div>
          </div>

          <div className="p-5 rounded-2xl border border-[#E3E4EA] bg-white shadow-xs">
            <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
              Knowledge Verification
            </span>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-3xl font-bold text-[#15112B]">{readyKnowledgeCount}</span>
              <span className="text-xs text-[#178A5B] bg-[#EAF6EE] px-2.5 py-0.5 rounded-full font-medium border border-[#B8E3CA]">
                Ready &amp; Grounded
              </span>
            </div>
          </div>

          <div className="p-5 rounded-2xl border border-[#E3E4EA] bg-white shadow-xs">
            <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
              Grounding Guardrail
            </span>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-3xl font-bold text-[#15112B]">
                {readyKnowledgeCount > 0 ? 'Strict' : 'Draft'}
              </span>
              <span
                className={`text-xs px-2.5 py-0.5 rounded-full font-medium border ${
                  readyKnowledgeCount > 0
                    ? 'text-[#178A5B] bg-[#EAF6EE] border-[#B8E3CA]'
                    : 'text-[#C47D00] bg-[#FFF6E5] border-[#FFE3A8]'
                }`}
              >
                {readyKnowledgeCount > 0 ? 'Zero-Hallucination' : 'Add Knowledge'}
              </span>
            </div>
          </div>
        </div>

        {/* Agents List Card */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden shadow-xs">
          <div className="px-6 py-4 border-b border-[#E3E4EA] flex items-center justify-between gap-3 bg-white">
            <h2 className="text-xs font-semibold text-[#5B586F] uppercase tracking-wider">
              Configured AI Agents
            </h2>
            {agents.length > 0 && (
              <button
                type="button"
                onClick={() => setIsDeleteAllOpen(true)}
                disabled={isDeletingAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#F6CFC3] bg-[#FFF6F3] text-[#E5532F] text-xs font-semibold hover:bg-[#FFEAE4] transition cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete All Agents
              </button>
            )}
          </div>

          {isLoading ? (
            <div className="p-12 text-center text-xs text-[#5B586F] animate-pulse">
              Loading workspace agents...
            </div>
          ) : agents.length === 0 ? (
            <div className="p-12 text-center max-w-sm mx-auto">
              <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] text-[#15112B] flex items-center justify-center mx-auto mb-4 border border-[#E3E4EA]">
                <Bot className="w-6 h-6 text-[#15112B]" />
              </div>
              <h3 className="text-base font-semibold text-[#15112B]">Deploy your first AI agent</h3>
              <p className="text-xs text-[#5B586F] mt-1 mb-6 leading-relaxed">
                Connect your business knowledge with Ragentric. Setup takes under 2 minutes with zero coding.
              </p>
              <Link
                to="/agents/new"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs"
              >
                <PlusCircle className="w-4 h-4" />
                Launch First Agent
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-[#E3E4EA]">
              {agents.map((agent) => (
                <div
                  key={agent.id}
                  className="p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 hover:bg-[#F5F5F8] transition-colors"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] text-[#15112B] flex items-center justify-center shrink-0 border border-[#E3E4EA]">
                      <Headphones className="w-6 h-6 text-[#15112B]" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2.5">
                        <Link
                          to={`/dashboard/agents/${agent.id}`}
                          onMouseEnter={() => prefetchRouteByPath(`/dashboard/agents/${agent.id}`)}
                          className="font-semibold text-base text-[#15112B] hover:text-[#FF6B4A] transition-colors"
                        >
                          {agent.name}
                        </Link>
                        <StatusBadge status={agent.status} />
                      </div>
                      <div className="text-xs text-[#5B586F] mt-1 flex flex-wrap items-center gap-3">
                        <span>Runtime: {agent.template_name || 'Ragentric AI Agent'}</span>
                        <span>&bull;</span>
                        <span>
                          Knowledge: {agent.knowledge_status === 'ready' ? 'Ready & Indexed' : 'Draft / Empty'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 self-end sm:self-center">
                    <Link
                      to={`/dashboard/agents/${agent.id}/test`}
                      onMouseEnter={() => prefetchRouteByPath(`/dashboard/agents/${agent.id}/test`)}
                      className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] transition-colors shadow-xs"
                    >
                      Test Chat
                    </Link>
                    <Link
                      to={`/dashboard/agents/${agent.id}`}
                      onMouseEnter={() => prefetchRouteByPath(`/dashboard/agents/${agent.id}`)}
                      className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-xs"
                    >
                      Manage
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <Modal
        isOpen={isDeleteAllOpen}
        onClose={() => !isDeletingAll && setIsDeleteAllOpen(false)}
        title="Delete All AI Agents?"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              This will permanently delete <strong>{agents.length}</strong> agent{agents.length === 1 ? '' : 's'} in your workspace along with their uploaded documents, FAQs, product catalogs, conversations, deployments, and API keys.
            </p>
          </div>
          <p className="text-xs text-[#5B586F]">
            This action cannot be undone.
          </p>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setIsDeleteAllOpen(false)}
              disabled={isDeletingAll}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDeleteAllAgents}
              disabled={isDeletingAll}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E5532F] text-white text-xs font-semibold hover:bg-[#C94322] transition cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {isDeletingAll ? 'Deleting...' : `Delete All (${agents.length})`}
            </button>
          </div>
        </div>
      </Modal>
    </Layout>
  );
};
