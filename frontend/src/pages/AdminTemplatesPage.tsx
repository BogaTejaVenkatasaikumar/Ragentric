import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Shield,
  Plus,
  Edit,
  Eye,
  Archive,
  AlertCircle
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { StatusBadge } from '../components/StatusBadge';
import { apiGetCached, apiRequest, AgentTemplate } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const AdminTemplatesPage: React.FC = () => {
  const { user } = useAuth();
  const cachedTpls = apiGetCached<AgentTemplate[]>('/admin/templates');
  const cachedMetrics = apiGetCached<any>('/admin/metrics');
  const [templates, setTemplates] = useState<AgentTemplate[]>(() => cachedTpls || []);
  const [metrics, setMetrics] = useState<any>(() => cachedMetrics);
  const [isLoading, setIsLoading] = useState(() => !(cachedTpls && cachedMetrics));
  const [actionId, setActionId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchAdminData = async () => {
    try {
      const [tpls, met] = await Promise.all([
        apiRequest<AgentTemplate[]>('/admin/templates'),
        apiRequest('/admin/metrics'),
      ]);
      setTemplates(tpls);
      setMetrics(met);
      setErrorMsg(null);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to load admin templates.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchAdminData();
  }, []);

  const handleStatusAction = async (tplId: string, action: 'publish' | 'unpublish' | 'archive') => {
    setActionId(tplId);
    setErrorMsg(null);
    try {
      await apiRequest(`/admin/templates/${tplId}/${action}`, { method: 'POST' });
      await fetchAdminData();
    } catch (err: any) {
      setErrorMsg(err.message || `Failed to ${action} template.`);
    } finally {
      setActionId(null);
    }
  };

  if (!user?.is_platform_admin) {
    return (
      <Layout>
        <div className="max-w-md mx-auto p-12 text-center">
          <AlertCircle className="w-12 h-12 text-[#E5532F] mx-auto mb-3" />
          <h2 className="text-xl font-semibold text-[#15112B]">Access Denied</h2>
          <p className="text-xs text-[#5B586F] mt-2">
            You do not have platform administrator privileges.
          </p>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-8 font-sans">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white text-[#15112B] text-xs font-semibold mb-2 border border-[#E3E4EA] shadow-xs">
              <Shield className="w-3.5 h-3.5 text-[#FF6B4A]" /> Platform Admin Portal
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#15112B]">
              Agent Template Management
            </h1>
            <p className="text-xs text-[#5B586F] mt-1">
              Publish and manage ready-made AI agents dynamically on the marketplace without frontend code changes.
            </p>
          </div>

          <Link
            to="/admin/agent-templates/new"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Add New Template
          </Link>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center justify-between gap-2 font-medium">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-[11px] font-semibold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Operational Metrics */}
        {metrics && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-[#E3E4EA] shadow-xs">
              <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider block">
                Total Workspaces
              </span>
              <span className="text-2xl font-bold text-[#15112B] mt-1 block">
                {metrics.workspaces_count}
              </span>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E3E4EA] shadow-xs">
              <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider block">
                Active Agents
              </span>
              <span className="text-2xl font-bold text-[#15112B] mt-1 block">
                {metrics.agents_count}
              </span>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E3E4EA] shadow-xs">
              <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider block">
                Published Templates
              </span>
              <span className="text-2xl font-bold text-[#178A5B] mt-1 block">
                {metrics.published_templates} / {metrics.templates_count}
              </span>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E3E4EA] shadow-xs">
              <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider block">
                Total Messages
              </span>
              <span className="text-2xl font-bold text-[#15112B] mt-1 block">
                {metrics.total_messages}
              </span>
            </div>
          </div>
        )}

        {/* Templates Table */}
        <div className="bg-white rounded-2xl border border-[#E3E4EA] shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E3E4EA] flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#5B586F] uppercase tracking-wider">
              Marketplace Templates ({templates.length})
            </h2>
          </div>

          {isLoading ? (
            <div className="p-8 text-center text-xs text-[#5B586F] animate-pulse">
              Loading templates...
            </div>
          ) : (
            <div className="divide-y divide-[#E3E4EA]">
              {templates.map((tpl) => {
                const isRowBusy = actionId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 hover:bg-[#F5F5F8] transition"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm text-[#15112B]">{tpl.name}</span>
                        <StatusBadge status={tpl.publication_status} />
                        <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA]">
                          slug: {tpl.slug}
                        </span>
                      </div>
                      <p className="text-xs text-[#5B586F] max-w-xl">{tpl.short_description}</p>
                      <div className="text-[11px] text-[#8A879D] pt-1 flex flex-wrap items-center gap-3">
                        <span>Category: {tpl.category}</span>
                        <span>&bull;</span>
                        <span>Runtime: {tpl.runtime_type}</span>
                        <span>&bull;</span>
                        <span>v{tpl.version}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-center">
                      <Link
                        to={`/agents/${tpl.slug}`}
                        className="p-2 rounded-xl text-[#5B586F] hover:text-[#15112B] hover:bg-white border border-transparent hover:border-[#E3E4EA] transition"
                        title="Preview on Marketplace"
                      >
                        <Eye className="w-4 h-4" />
                      </Link>

                      <Link
                        to={`/admin/agent-templates/${tpl.id}/edit`}
                        className="p-2 rounded-xl text-[#5B586F] hover:text-[#15112B] hover:bg-white border border-transparent hover:border-[#E3E4EA] transition"
                        title="Edit Template"
                      >
                        <Edit className="w-4 h-4" />
                      </Link>

                      {tpl.publication_status !== 'archived' && (
                        <button
                          onClick={() => handleStatusAction(tpl.id, 'archive')}
                          disabled={isRowBusy}
                          className="p-2 rounded-xl text-[#5B586F] hover:text-[#E5532F] hover:bg-white border border-transparent hover:border-[#E3E4EA] transition cursor-pointer disabled:opacity-50"
                          title="Archive Template"
                        >
                          <Archive className="w-4 h-4" />
                        </button>
                      )}

                      {tpl.publication_status === 'published' ? (
                        <button
                          onClick={() => handleStatusAction(tpl.id, 'unpublish')}
                          disabled={isRowBusy}
                          className="px-3.5 py-1.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] cursor-pointer disabled:opacity-50"
                        >
                          {isRowBusy ? 'Updating...' : 'Unpublish'}
                        </button>
                      ) : (
                        <button
                          onClick={() => handleStatusAction(tpl.id, 'publish')}
                          disabled={isRowBusy}
                          className="px-4 py-1.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs cursor-pointer disabled:opacity-50"
                        >
                          {isRowBusy ? 'Publishing...' : 'Publish to Marketplace'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
};
