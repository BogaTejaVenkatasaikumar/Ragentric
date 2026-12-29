import React, { useState, useEffect } from 'react';
import {
  Building2,
  Globe,
  Save,
  CheckCircle2,
  AlertCircle,
  Mail,
  MessageSquare,
  ShieldCheck,
  Key,
  Briefcase,
  Upload,
  Trash2,
  Users,
  UserPlus,
  Download,
  AlertTriangle,
  Copy,
  Check,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { ImageUploadModal } from '../components/ImageUploadModal';
import { apiRequest, clearApiCache, Company } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EMAIL_PATTERN, isValidSupportEmail, SUPPORT_EMAIL_ERROR } from '../lib/validation';

interface WorkspaceMemberItem {
  user_id: string;
  email: string;
  full_name: string;
  role: string;
  joined_at: string;
}

interface PendingInviteItem {
  id: string;
  email: string;
  role: string;
  expires_at: string;
}

interface MembersResponse {
  max_seats: number;
  members: WorkspaceMemberItem[];
  pending_invites: PendingInviteItem[];
}

export const SettingsPage: React.FC = () => {
  const { company, setCompany, user, logout } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [website, setWebsite] = useState('');
  const [description, setDescription] = useState('');
  const [preferredLanguage, setPreferredLanguage] = useState('English');
  const [escalationContact, setEscalationContact] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [logoError, setLogoError] = useState(false);
  const [isLogoModalOpen, setIsLogoModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Team members & invites state
  const [team, setTeam] = useState<MembersResponse | null>(null);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamSuccess, setTeamSuccess] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [isInviting, setIsInviting] = useState(false);
  const [devInviteUrl, setDevInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);

  // Data export & Danger Zone state
  const [isExporting, setIsExporting] = useState(false);
  const [privacyFeedback, setPrivacyFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [isDeletingWorkspace, setIsDeletingWorkspace] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const canManageTeam = company?.role === 'owner' || company?.role === 'admin';
  const isOwner = company?.role === 'owner';

  const languages = ['English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Dutch', 'Japanese', 'Chinese (Simplified)', 'Arabic', 'Hindi'];
  const industries = [
    'Technology & SaaS',
    'Healthcare & Medical Clinic',
    'E-Commerce & Retail',
    'Real Estate & Property Management',
    'Hospitality & Hotels',
    'Financial Services & Insurance',
    'Coaching & Education',
    'Professional Services & Agency',
    'Legal Services',
    'Other Business',
  ];

  useEffect(() => {
    if (company) {
      setName(company.name || '');
      setIndustry(company.industry || '');
      setWebsite(company.website || '');
      setDescription(company.description || '');
      setPreferredLanguage(company.preferred_language || 'English');
      setEscalationContact(company.escalation_contact || '');
      setLogoUrl(company.logo_url || '');
      setLogoError(false);
    }
  }, [company]);

  const fetchMembers = async () => {
    try {
      const data = await apiRequest<MembersResponse>('/companies/members');
      setTeam(data);
    } catch (err: any) {
      setTeamError(err?.message || 'Unable to load team members.');
    }
  };

  useEffect(() => {
    if (company?.id) {
      fetchMembers();
    }
  }, [company?.id]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setIsInviting(true);
    setTeamError(null);
    setTeamSuccess(null);
    setDevInviteUrl(null);
    try {
      const res = await apiRequest<{ email: string; role: string; invite_url?: string }>('/companies/invites', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      setInviteEmail('');
      setTeamSuccess(`Invitation sent to ${res.email} (${res.role}).`);
      if (res.invite_url) {
        setDevInviteUrl(res.invite_url);
      }
      await fetchMembers();
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to send invitation.');
    } finally {
      setIsInviting(false);
    }
  };

  const handleRemoveMember = async (member: WorkspaceMemberItem) => {
    setRemovingMemberId(member.user_id);
    setTeamError(null);
    setTeamSuccess(null);
    try {
      await apiRequest(`/companies/members/${member.user_id}`, { method: 'DELETE' });
      setTeamSuccess(`Removed ${member.email} from workspace.`);
      await fetchMembers();
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to remove team member.');
    } finally {
      setRemovingMemberId(null);
    }
  };

  const handleCopyInviteUrl = async () => {
    if (!devInviteUrl) return;
    try {
      await navigator.clipboard.writeText(devInviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setTeamError('Could not copy automatically. Please copy the invite link manually.');
    }
  };

  const handleExportWorkspace = async () => {
    setIsExporting(true);
    setPrivacyFeedback(null);
    try {
      const data = await apiRequest<Record<string, any>>('/companies/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ragentric-${company?.slug || 'workspace'}-export.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setPrivacyFeedback({ type: 'success', text: 'Workspace data exported as JSON.' });
    } catch (err: any) {
      setPrivacyFeedback({ type: 'error', text: err?.message || 'Failed to export workspace data.' });
    } finally {
      setIsExporting(false);
    }
  };

  const handleDeleteWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company?.name || deleteConfirmName.trim() !== company.name.trim()) {
      setDeleteError('Please type the exact workspace name to confirm deletion.');
      return;
    }
    setIsDeletingWorkspace(true);
    setDeleteError(null);
    try {
      await apiRequest('/companies/current', {
        method: 'DELETE',
        body: JSON.stringify({ confirm_name: deleteConfirmName.trim() }),
      });
      try {
        localStorage.removeItem('ragentric_workspace_id');
      } catch {
        // Ignore storage errors
      }
      clearApiCache();
      setIsDeleteModalOpen(false);
      logout();
      navigate('/');
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete workspace.');
    } finally {
      setIsDeletingWorkspace(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedSuccess(false);
    setError(null);

    if (!isValidSupportEmail(escalationContact)) {
      setError(SUPPORT_EMAIL_ERROR);
      return;
    }

    setIsSaving(true);
    try {
      const updated = await apiRequest<Company>('/companies/current', {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          industry,
          website: website || undefined,
          description: description || undefined,
          preferred_language: preferredLanguage,
          escalation_contact: escalationContact.trim() || undefined,
          logo_url: logoUrl.trim() || null,
        }),
      });
      setCompany(updated);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3500);
    } catch (err: any) {
      setError(err.message || 'Failed to update settings.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Layout>
      <div className="max-w-4xl mx-auto space-y-6 font-sans">
        {/* Page Header */}
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">Workspace Settings</h1>
          <p className="text-xs text-[#5B586F] mt-1 font-normal">
            Manage your company profile, default AI language, and customer support email.
          </p>
        </div>

        {/* Account Info Banner */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] flex items-center justify-center font-heading font-semibold text-lg text-[#15112B]">
                {user?.full_name?.[0]?.toUpperCase() || 'U'}
              </div>
              <div>
                <div className="font-semibold text-base text-[#15112B]">{user?.full_name}</div>
                <div className="text-xs text-[#5B586F] font-mono">{user?.email}</div>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs font-semibold bg-[#EAF6EE] text-[#178A5B] px-3.5 py-1.5 rounded-full border border-[#B8E3CA]">
              <ShieldCheck className="w-4 h-4 text-[#178A5B]" />
              <span>{company?.role === 'owner' ? 'Workspace Owner' : company?.role || 'Member'}</span>
            </div>
          </div>
        </div>

        {/* Workspace Settings Form */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white shadow-sm overflow-hidden">
          <div className="px-6 py-4.5 border-b border-[#E3E4EA] flex items-center gap-2.5">
            <Building2 className="w-4 h-4 text-[#15112B]" />
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
              Company Profile
            </h2>
          </div>

          <div className="p-7">
            {savedSuccess && (
              <div className="mb-5 p-3.5 rounded-xl bg-[#EAF6EE] border border-[#B8E3CA] text-[#178A5B] text-xs flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Workspace settings saved successfully.</span>
              </div>
            )}
            {error && (
              <div className="mb-5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center gap-2 font-medium">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-5">
              {/* Company Logo */}
              <div className="p-4 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <button
                    type="button"
                    onClick={() => setIsLogoModalOpen(true)}
                    className="w-14 h-14 rounded-full bg-gradient-to-br from-[#15112B] to-[#3B336B] text-white font-bold text-lg flex items-center justify-center shrink-0 overflow-hidden border border-[#E3E4EA] shadow-xs hover:opacity-90 transition cursor-pointer"
                    title="Change company logo"
                  >
                    {logoUrl && !logoError ? (
                      <img
                        src={logoUrl}
                        alt={name || 'Company logo'}
                        className="w-full h-full object-cover bg-white"
                        onError={() => setLogoError(true)}
                      />
                    ) : (
                      <span>{(name || company?.name || 'W')[0].toUpperCase()}</span>
                    )}
                  </button>
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-[#15112B] block">Company Logo</span>
                    <span className="text-[11px] text-[#5B586F] block mt-0.5">
                      Shown in your workspace sidebar. Click Save Settings below after changing.
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsLogoModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E3E4EA] hover:border-[#15112B] text-xs font-semibold text-[#15112B] cursor-pointer transition shadow-2xs"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{logoUrl ? 'Change Logo' : 'Upload Logo'}</span>
                  </button>
                  {logoUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setLogoUrl('');
                        setLogoError(false);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-white border border-[#E3E4EA] hover:border-red-300 hover:text-red-600 text-xs font-medium text-[#5B586F] cursor-pointer transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    Company Name <span className="text-[#FF6B4A]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-[#15112B]" />
                    Industry
                  </label>
                  <select
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium cursor-pointer transition"
                  >
                    <option value="">Select industry...</option>
                    {industries.map((ind) => (
                      <option key={ind} value={ind}>{ind}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    <Globe className="w-3.5 h-3.5 inline mr-1 text-[#15112B]" />
                    Website URL
                  </label>
                  <input
                    type="text"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    placeholder="https://yourcompany.com"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D] transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    <MessageSquare className="w-3.5 h-3.5 inline mr-1 text-[#15112B]" />
                    Default AI Language
                  </label>
                  <select
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium cursor-pointer transition"
                  >
                    {languages.map((lang) => (
                      <option key={lang} value={lang}>{lang}</option>
                    ))}
                  </select>
                  <span className="text-[11px] text-[#5B586F] mt-1 block">All agents respond in this language by default.</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  <Mail className="w-3.5 h-3.5 inline mr-1 text-[#15112B]" />
                  Customer Support Email
                </label>
                <input
                  type="email"
                  pattern={EMAIL_PATTERN}
                  title="Enter a valid email address (e.g. support@yourcompany.com)"
                  value={escalationContact}
                  onChange={(e) => setEscalationContact(e.target.value)}
                  placeholder="e.g. support@yourcompany.com"
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D] transition"
                />
                <span className="text-[11px] text-[#5B586F] mt-1 block">
                  When your agent encounters questions outside approved documents, it provides this contact so users are seamlessly escalated.
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Company Description</label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Briefly describe what your business does and who you serve..."
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D] transition"
                />
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={isSaving}
                  id="save-settings-btn"
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {isSaving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Workspace Details Card */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white shadow-sm overflow-hidden">
          <div className="px-6 py-4.5 border-b border-[#E3E4EA] flex items-center gap-2.5">
            <Key className="w-4 h-4 text-[#15112B]" />
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
              Workspace Details
            </h2>
          </div>
          <div className="p-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <span className="text-[10px] font-semibold text-[#5B586F] uppercase tracking-wider block mb-1">Workspace ID</span>
              <code className="text-[11px] text-[#15112B] font-mono break-all">{company?.id}</code>
            </div>
            <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <span className="text-[10px] font-semibold text-[#5B586F] uppercase tracking-wider block mb-1">Workspace Slug</span>
              <code className="text-[11px] text-[#FF6B4A] font-mono font-semibold">{company?.slug}</code>
            </div>
            <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <span className="text-[10px] font-semibold text-[#5B586F] uppercase tracking-wider block mb-1">Monthly Message Quota</span>
              <span className="text-sm font-bold text-[#15112B] font-mono">{company?.monthly_quota?.toLocaleString()} queries</span>
            </div>
            <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
              <span className="text-[10px] font-semibold text-[#5B586F] uppercase tracking-wider block mb-1">Created</span>
              <span className="text-xs text-[#15112B] font-semibold">
                {company?.created_at ? new Date(company.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Team Members & Invites Card */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white shadow-sm overflow-hidden">
          <div className="px-6 py-4.5 border-b border-[#E3E4EA] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Users className="w-4 h-4 text-[#15112B]" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
                Team Members &amp; Invites
              </h2>
            </div>
            {team && (
              <span className="text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full bg-[#F5F5F8] border border-[#E3E4EA] text-[#15112B]">
                {team.members.length + team.pending_invites.length} / {team.max_seats} seats
              </span>
            )}
          </div>
          <div className="p-6 sm:p-7 space-y-5">
            {teamSuccess && (
              <div className="p-3.5 rounded-xl bg-[#EAF6EE] border border-[#B8E3CA] text-[#178A5B] text-xs flex items-center justify-between gap-2 font-medium">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {teamSuccess}
                </span>
                <button
                  type="button"
                  onClick={() => setTeamSuccess(null)}
                  className="font-bold cursor-pointer"
                  aria-label="Dismiss"
                >
                  ×
                </button>
              </div>
            )}
            {devInviteUrl && (
              <div className="p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] text-xs space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F] block">
                  Invite Link (Development Mode)
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-[11px] font-mono text-[#15112B] truncate">{devInviteUrl}</code>
                  <button
                    type="button"
                    onClick={handleCopyInviteUrl}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#15112B] text-white text-[11px] font-semibold hover:bg-[#2D2750] cursor-pointer shrink-0"
                  >
                    {copiedInvite ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedInvite ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}
            {teamError && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center justify-between gap-2 font-medium">
                <span className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {teamError}
                </span>
                <button
                  type="button"
                  onClick={() => setTeamError(null)}
                  className="font-bold cursor-pointer"
                  aria-label="Dismiss"
                >
                  ×
                </button>
              </div>
            )}

            {canManageTeam && (
              <form onSubmit={handleInvite} className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  className="flex-1 px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D]"
                />
                <select
                  aria-label="Invite role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin')}
                  className="px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium cursor-pointer"
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={isInviting}
                  className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {isInviting ? 'Inviting...' : 'Send Invite'}
                </button>
              </form>
            )}

            <div className="divide-y divide-[#E3E4EA] border border-[#E3E4EA] rounded-xl overflow-hidden">
              {(team?.members || []).map((m) => {
                const ownerCount = (team?.members || []).filter((x) => x.role === 'owner').length;
                const canRemove = canManageTeam && !(m.role === 'owner' && ownerCount <= 1);
                return (
                  <div key={m.user_id} className="px-4 py-3 flex items-center justify-between gap-3 bg-white">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#15112B] truncate">{m.full_name || m.email}</div>
                      <div className="text-[11px] font-mono text-[#5B586F] truncate">{m.email}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] font-mono uppercase font-semibold px-2 py-0.5 rounded-full bg-[#F5F5F8] border border-[#E3E4EA] text-[#5B586F]">
                        {m.role}
                      </span>
                      {canRemove && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(m)}
                          disabled={removingMemberId === m.user_id}
                          aria-label={`Remove ${m.email}`}
                          className="p-1.5 rounded-lg text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {(team?.pending_invites || []).map((inv) => (
                <div key={inv.id} className="px-4 py-3 flex items-center justify-between gap-3 bg-[#FAFAFC]">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#15112B] truncate">{inv.email}</div>
                    <div className="text-[10px] text-[#5B586F]">
                      Pending invite &bull; Expires {new Date(inv.expires_at).toLocaleDateString()}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono uppercase font-semibold px-2 py-0.5 rounded-full bg-[#FFF6E5] border border-[#FFE3A8] text-[#B45309] shrink-0">
                    Pending ({inv.role})
                  </span>
                </div>
              ))}
              {!team && (
                <div className="px-4 py-4 text-xs text-[#5B586F]">Loading team members...</div>
              )}
            </div>
          </div>
        </div>

        {/* Data Export & Danger Zone */}
        {canManageTeam && (
          <div className="rounded-2xl border border-[#E3E4EA] bg-white shadow-sm overflow-hidden">
            <div className="px-6 py-4.5 border-b border-[#E3E4EA] flex items-center gap-2.5">
              <Download className="w-4 h-4 text-[#15112B]" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
                Privacy &amp; Data Management
              </h2>
            </div>
            <div className="p-6 sm:p-7 space-y-5">
              {privacyFeedback && (
                <div
                  className={`p-3.5 rounded-xl text-xs flex items-center justify-between gap-2 font-medium border ${
                    privacyFeedback.type === 'success'
                      ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                      : 'bg-red-50 border-red-200 text-red-600'
                  }`}
                >
                  <span>{privacyFeedback.text}</span>
                  <button
                    type="button"
                    onClick={() => setPrivacyFeedback(null)}
                    className="font-bold cursor-pointer"
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                <div>
                  <h3 className="text-xs font-semibold text-[#15112B]">Export Workspace Data (GDPR / DPDP)</h3>
                  <p className="text-[11px] text-[#5B586F] mt-0.5">
                    Download a JSON snapshot of your workspace profile, agents, documents, FAQs, products, and leads.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportWorkspace}
                  disabled={isExporting}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-[#E3E4EA] hover:border-[#15112B] text-xs font-semibold text-[#15112B] transition cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isExporting ? 'Exporting...' : 'Export JSON'}
                </button>
              </div>

              {isOwner && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-red-50/70 border border-red-200">
                  <div>
                    <h3 className="text-xs font-semibold text-red-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Danger Zone: Delete Workspace
                    </h3>
                    <p className="text-[11px] text-red-600/90 mt-0.5">
                      Permanently deletes this workspace, all agents, documents, catalogs, conversations, and API keys.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteConfirmName('');
                      setDeleteError(null);
                      setIsDeleteModalOpen(true);
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Workspace
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <Modal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        title="Delete Workspace Permanently"
      >
        <form onSubmit={handleDeleteWorkspace} className="space-y-4">
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
            This action cannot be undone. All agents, documents, product catalogs, conversations, leads, and API keys in{' '}
            <strong>{company?.name}</strong> will be permanently removed.
          </div>
          {deleteError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-600 font-medium">
              {deleteError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
              Type <span className="font-mono text-red-600">{company?.name}</span> to confirm
            </label>
            <input
              type="text"
              required
              value={deleteConfirmName}
              onChange={(e) => setDeleteConfirmName(e.target.value)}
              placeholder={company?.name || 'Workspace name'}
              className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-red-500 font-medium"
            />
          </div>
          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#5B586F] hover:text-[#15112B] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isDeletingWorkspace || deleteConfirmName.trim() !== (company?.name || '').trim()}
              className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {isDeletingWorkspace ? 'Deleting...' : 'Delete Permanently'}
            </button>
          </div>
        </form>
      </Modal>

      <ImageUploadModal
        isOpen={isLogoModalOpen}
        onClose={() => setIsLogoModalOpen(false)}
        title="Upload company logo"
        currentValue={logoUrl}
        recommendedDimensions="200×200 pixels"
        maxFileSizeMb={2}
        allowSvg={true}
        maxWidth={256}
        maxHeight={256}
        outputFormat="image/png"
        maxDataUrlLength={512_000}
        onSelect={(val) => {
          setLogoUrl(val);
          setLogoError(false);
          setError(null);
        }}
        onRemove={() => {
          setLogoUrl('');
          setLogoError(false);
          setError(null);
        }}
      />
    </Layout>
  );
};
