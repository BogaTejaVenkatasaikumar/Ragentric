import React, { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  Mail,
  Phone,
  Search,
  Users,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { useToast } from '../components/ToastProvider';
import { apiGetCached, apiRequest, LeadItem } from '../api/client';

function formatDateAndTime(iso?: string | null): { date: string; time: string } {
  if (!iso) return { date: '—', time: '—' };
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { date: '—', time: '—' };
  return {
    date: dt.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }),
    time: dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
  };
}

export const LeadsPage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const { showToast } = useToast();
  const cachedLeads = agentId ? apiGetCached<LeadItem[]>(`/agents/${agentId}/leads`) : null;

  const [leads, setLeads] = useState<LeadItem[]>(() => cachedLeads || []);
  const [isLoading, setIsLoading] = useState(() => !cachedLeads);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [exportingCsv, setExportingCsv] = useState(false);

  const fetchLeads = useCallback(async () => {
    if (!agentId) return;
    try {
      const data = await apiRequest<LeadItem[]>(`/agents/${agentId}/leads`);
      setLeads(data);
      setErrorMsg(null);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load leads.');
    } finally {
      setIsLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    fetchLeads();
  }, [fetchLeads]);

  const handleExportCsv = async () => {
    if (!agentId) return;
    setExportingCsv(true);
    setErrorMsg(null);
    try {
      const base = (import.meta.env.VITE_API_BASE_URL || '') + '/api/v1';
      const token = localStorage.getItem('agentforge_token');
      const resp = await fetch(`${base}/agents/${agentId}/leads/export.csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData?.detail || 'Failed to export CSV.');
      }
      const blob = await resp.blob();
      const cd = resp.headers.get('content-disposition') || '';
      const nameMatch = cd.match(/filename="?([^"]+)"?/i);
      const filename = nameMatch?.[1] || 'leads.csv';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Exported ${filteredLeads.length} lead${filteredLeads.length === 1 ? '' : 's'} to ${filename}.`);
    } catch (err: any) {
      const msg = err?.message || 'Failed to export leads CSV.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const filteredLeads = leads.filter((l) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [l.lead_name, l.lead_email, l.lead_phone].some((f) => (f || '').toLowerCase().includes(q));
  });

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-5 font-sans">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <Link
              to={`/dashboard/agents/${agentId}`}
              className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-2 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
            </Link>
            <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">Leads</h1>
            <p className="text-xs text-[#5B586F] mt-1">
              Customer contacts collected from your widget and hosted chat link.
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-auto">
            <span className="text-xs font-mono text-[#5B586F] px-3 py-2 rounded-xl bg-white border border-[#E3E4EA] shadow-2xs">
              {filteredLeads.length} {filteredLeads.length === 1 ? 'Lead' : 'Leads'}
            </span>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exportingCsv || filteredLeads.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] hover:bg-[#2D2750] text-white text-xs font-semibold transition cursor-pointer disabled:opacity-45 shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              {exportingCsv ? 'Exporting...' : 'Export CSV'}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center justify-between font-medium">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-[11px] font-semibold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Table Card */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden shadow-sm">
          {/* Toolbar */}
          <div className="p-4 border-b border-[#E3E4EA] flex items-center">
            <div className="relative flex-1 max-w-xs">
              <Search className="w-3.5 h-3.5 text-[#8A879D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, or mobile..."
                className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
          </div>

          {/* Table */}
          {isLoading ? (
            <div className="py-16 text-center text-xs text-[#5B586F] animate-pulse font-medium">
              Loading leads...
            </div>
          ) : filteredLeads.length === 0 ? (
            <div className="py-16 px-6 text-center">
              <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] flex items-center justify-center mx-auto mb-3">
                <Users className="w-6 h-6 text-[#5B586F]" />
              </div>
              <h3 className="text-sm font-semibold font-heading text-[#15112B]">No leads yet</h3>
              <p className="text-xs text-[#5B586F] mt-1 max-w-sm mx-auto">
                When visitors submit the &ldquo;Get updates&rdquo; form in your widget or hosted link, their Name, Email, and Mobile will appear here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#FAFAFC] border-b border-[#E3E4EA]">
                  <tr className="text-[10px] uppercase tracking-wider text-[#5B586F] font-semibold">
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Email</th>
                    <th className="py-3 px-4">Mobile</th>
                    <th className="py-3 px-4">Submitted Date</th>
                    <th className="py-3 px-4">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3E4EA]">
                  {filteredLeads.map((lead) => {
                    const { date, time } = formatDateAndTime(
                      lead.handoff_requested_at || lead.created_at || lead.updated_at
                    );
                    return (
                      <tr key={lead.conversation_id} className="hover:bg-[#FAFAFC] transition">
                        <td className="py-3.5 px-4 font-semibold text-[#15112B] whitespace-nowrap">
                          {lead.lead_name || '—'}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-[#5B586F]">
                          {lead.lead_email ? (
                            <a
                              href={`mailto:${lead.lead_email}`}
                              className="inline-flex items-center gap-1.5 hover:text-[#15112B] transition"
                            >
                              <Mail className="w-3.5 h-3.5 shrink-0 text-[#8A879D]" />
                              <span>{lead.lead_email}</span>
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-[#5B586F] whitespace-nowrap">
                          {lead.lead_phone ? (
                            <a
                              href={`tel:${lead.lead_phone}`}
                              className="inline-flex items-center gap-1.5 hover:text-[#15112B] transition"
                            >
                              <Phone className="w-3.5 h-3.5 shrink-0 text-[#8A879D]" />
                              <span>{lead.lead_phone}</span>
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-[#15112B] whitespace-nowrap">{date}</td>
                        <td className="py-3.5 px-4 text-[#5B586F] font-mono text-[11px] whitespace-nowrap">
                          {time}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
};
