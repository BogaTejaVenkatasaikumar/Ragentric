import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  AlertCircle,
  Pause,
  PlayCircle,
  RefreshCw,
  Trash2,
  Send,
  ArrowUpRight,
  Copy,
  Check,
} from 'lucide-react';
import { Modal } from './Modal';
import { apiRequest } from '../api/client';

export interface IGIntegration {
  agent_id: string;
  status: 'not_configured' | 'active' | 'paused' | 'error' | 'expired';
  ig_user_id: string | null;
  ig_username: string | null;
  account_name: string | null;
  profile_pic_url: string | null;
  webhook_url?: string | null;
  redirect_uri?: string | null;
  show_setup_urls?: boolean;
  oauth_configured: boolean;
  plan_enabled: boolean;
  token_expires_at: string | null;
  messages_received: number;
  messages_sent: number;
  last_message_at: string | null;
  last_error: string | null;
}

export const InstagramIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
  </svg>
);

interface InstagramModalProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  agentName: string;
  integration: IGIntegration | null;
  onRefresh: () => Promise<void>;
}

export const InstagramModal: React.FC<InstagramModalProps> = ({
  isOpen,
  onClose,
  agentId,
  agentName,
  integration,
  onRefresh,
}) => {
  const [tab, setTab] = useState<'connect' | 'simulator'>('connect');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // DM Simulator state
  const [simMessages, setSimMessages] = useState<
    Array<{ id: string; sender: 'user' | 'bot'; text: string; time: string; latency_ms?: number }>
  >([
    {
      id: 'init-ig-1',
      sender: 'bot',
      text: `Hi! Send a sample Instagram DM to test how ${agentName} replies using your docs and live catalog.`,
      time: 'Just now',
    },
  ]);
  const [simInput, setSimInput] = useState('');
  const [simSending, setSimSending] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setInfoMsg(null);
      setConfirmDisconnect(false);
    }
  }, [isOpen]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setErrorMsg('Could not copy automatically.');
    }
  };

  const handleConnectOAuth = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await apiRequest<{
        configured: boolean;
        auth_url: string | null;
        message?: string;
      }>(`/integrations/instagram/${agentId}/oauth-url`);

      if (!res.configured || !res.auth_url) {
        setInfoMsg(
          res.message || 'Instagram login is temporarily unavailable. Please try again shortly.'
        );
        return;
      }
      window.location.href = res.auth_url;
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not start Instagram login.');
    } finally {
      setIsBusy(false);
    }
  };

  const handlePause = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/instagram/${agentId}/pause`, { method: 'POST' });
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to pause Instagram replies.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleResume = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/instagram/${agentId}/resume`, { method: 'POST' });
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to resume Instagram replies.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setConfirmDisconnect(false);
    setIsBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/instagram/${agentId}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to disconnect Instagram.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSimulate = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const text = simInput.trim();
    if (!text || simSending) return;
    setSimInput('');
    setSimMessages((prev) => [
      ...prev,
      {
        id: `u-${Date.now()}`,
        sender: 'user',
        text,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
    setSimSending(true);
    try {
      const res = await apiRequest<{ reply: string; latency_ms: number }>(
        `/integrations/instagram/${agentId}/simulate`,
        {
          method: 'POST',
          body: JSON.stringify({ message: text, sender_id: 'ig_sim_user' }),
        }
      );
      setSimMessages((prev) => [
        ...prev,
        {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: res.reply || 'No response returned.',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          latency_ms: res.latency_ms,
        },
      ]);
    } catch (err: any) {
      setSimMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'bot',
          text: err?.message || 'Could not simulate reply right now.',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setSimSending(false);
    }
  };

  const isConnected =
    integration &&
    integration.status !== 'not_configured' &&
    Boolean(integration.ig_user_id);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Instagram DM Automation"
      maxWidth="max-w-2xl"
    >
      <div className="space-y-5">
        {/* Header & Tab Switch */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E3E4EA]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white flex items-center justify-center shrink-0 shadow-xs">
              <InstagramIcon className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-semibold font-heading text-[#15112B]">{agentName}</h4>
              <p className="text-[11px] text-[#5B586F]">1-Click Meta Unified Login &bull; Automated DMs</p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-[#F5F5F8] p-1 rounded-xl border border-[#E3E4EA]">
            <button
              type="button"
              onClick={() => setTab('connect')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                tab === 'connect' ? 'bg-white text-[#15112B] shadow-2xs' : 'text-[#5B586F] hover:text-[#15112B]'
              }`}
            >
              Connection
            </button>
            <button
              type="button"
              onClick={() => setTab('simulator')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                tab === 'simulator' ? 'bg-white text-[#15112B] shadow-2xs' : 'text-[#5B586F] hover:text-[#15112B]'
              }`}
            >
              DM Simulator
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {errorMsg}
            </span>
            <button type="button" onClick={() => setErrorMsg(null)} className="font-bold cursor-pointer">×</button>
          </div>
        )}

        {infoMsg && (
          <div className="p-3.5 rounded-xl bg-[#FFF6E5] border border-[#FFE3A8] text-[#8F5B00] text-xs leading-relaxed">
            {infoMsg}
          </div>
        )}

        {tab === 'connect' ? (
          <div className="space-y-4">
            {isConnected ? (
              <>
                <div
                  className={`p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                    integration.status === 'active'
                      ? 'bg-[#EAF6EE] border-[#B8E3CA]'
                      : integration.status === 'paused'
                      ? 'bg-amber-50 border-amber-200'
                      : 'bg-red-50 border-red-200'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-xl text-white flex items-center justify-center shrink-0 overflow-hidden ${
                        integration.status === 'active'
                          ? 'bg-[#178A5B]'
                          : integration.status === 'paused'
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                      }`}
                    >
                      {integration.profile_pic_url ? (
                        <img
                          src={integration.profile_pic_url}
                          alt={integration.ig_username || 'Instagram account'}
                          className="w-full h-full object-cover"
                        />
                      ) : integration.status === 'active' ? (
                        <CheckCircle2 className="w-5 h-5" />
                      ) : (
                        <Pause className="w-5 h-5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#15112B]/70">
                        {integration.status === 'active'
                          ? 'Connected & Replying'
                          : integration.status === 'paused'
                          ? 'Paused'
                          : integration.status === 'expired'
                          ? 'Authorization Expired'
                          : 'Needs Attention'}
                      </div>
                      <div className="text-sm font-bold text-[#15112B] truncate">
                        {integration.ig_username ? `@${integration.ig_username}` : integration.account_name || 'Instagram Account'}
                      </div>
                      <div className="text-[11px] font-mono text-[#5B586F]">ID: {integration.ig_user_id}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {integration.status === 'active' ? (
                      <button
                        type="button"
                        onClick={handlePause}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E3E4EA] text-xs font-semibold text-[#15112B] hover:border-[#15112B] cursor-pointer disabled:opacity-50"
                      >
                        <Pause className="w-3.5 h-3.5" /> Pause
                      </button>
                    ) : integration.status === 'paused' ? (
                      <button
                        type="button"
                        onClick={handleResume}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] cursor-pointer disabled:opacity-50"
                      >
                        <PlayCircle className="w-3.5 h-3.5" /> Resume
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleConnectOAuth}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E3E4EA] text-xs font-semibold text-[#15112B] hover:border-[#15112B] cursor-pointer disabled:opacity-50"
                      title="Reconnect Instagram account"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Reconnect
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F]">DMs Received</div>
                    <div className="text-xl font-bold font-heading text-[#15112B] mt-1">
                      {integration.messages_received.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5B586F]">AI Replies Sent</div>
                    <div className="text-xl font-bold font-heading text-[#15112B] mt-1">
                      {integration.messages_sent.toLocaleString()}
                    </div>
                  </div>
                </div>

                {integration.last_error && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[11px] font-mono break-all">
                    Last error: {integration.last_error}
                  </div>
                )}

                <div className="flex items-center justify-end pt-2 border-t border-[#E3E4EA]">
                  {confirmDisconnect ? (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-[#5B586F]">Disconnect @{integration.ig_username || 'account'}?</span>
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect(false)}
                        className="px-3 py-1.5 rounded-lg border border-[#E3E4EA] text-[#5B586F] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleDisconnect}
                        disabled={isBusy}
                        className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Confirm
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(true)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 hover:text-red-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Disconnect Instagram
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-4">
                {integration && !integration.plan_enabled ? (
                  <div className="p-5 rounded-2xl bg-[#FFF6F3] border border-[#F6CFC3] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-bold text-[#15112B]">Pro or Growth Plan Required</div>
                      <p className="text-xs text-[#5B586F] mt-1">
                        Upgrade to connect your Instagram Business or Creator account for automatic 24/7 DM replies.
                      </p>
                    </div>
                    <Link
                      to="/dashboard/usage"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] shrink-0"
                    >
                      <span>View Plans</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                ) : (
                  <div className="p-6 rounded-2xl border border-[#E3E4EA] bg-[#FAFAFC] text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl mx-auto bg-gradient-to-tr from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white flex items-center justify-center shadow-sm">
                      <InstagramIcon className="w-6 h-6" />
                    </div>
                    <div className="space-y-1 max-w-md mx-auto">
                      <h5 className="text-sm font-bold font-heading text-[#15112B]">
                        Connect your Instagram in one click
                      </h5>
                      <p className="text-xs text-[#5B586F] leading-relaxed">
                        Sign in through Meta to automatically reply to incoming DMs using your approved docs and live catalog — no tokens or webhooks to copy.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleConnectOAuth}
                      disabled={isBusy}
                      className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-[#15112B] hover:bg-[#2D2750] text-white text-xs font-semibold transition shadow-sm cursor-pointer disabled:opacity-50"
                    >
                      <InstagramIcon className="w-4 h-4" />
                      <span>{isBusy ? 'Redirecting to Meta...' : 'Continue with Instagram'}</span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] text-[#5B586F]">
                  <div className="p-3.5 rounded-xl bg-white border border-[#E3E4EA]">
                    <div className="font-semibold text-[#15112B] mb-1">1. Professional account</div>
                    Switch Instagram to a free <strong>Business</strong> or <strong>Creator</strong> account in IG settings.
                  </div>
                  <div className="p-3.5 rounded-xl bg-white border border-[#E3E4EA]">
                    <div className="font-semibold text-[#15112B] mb-1">2. Allow message access</div>
                    Enable <strong>Allow access to messages</strong> under <em>Messages and story replies → Connected tools</em>.
                  </div>
                </div>

                {integration?.show_setup_urls && integration.redirect_uri && integration.webhook_url && (
                  <div className="p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-2 text-[11px]">
                    <div className="font-semibold text-[#15112B]">Admin Setup URLs (register once in your Meta App)</div>
                    <div className="flex items-center gap-2">
                      <span className="text-[#5B586F] shrink-0 w-20">Redirect URL:</span>
                      <code className="flex-1 truncate font-mono bg-white px-2 py-1 rounded border border-[#E3E4EA] text-[#15112B]">
                        {integration.redirect_uri}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(integration.redirect_uri!, 'redirect')}
                        className="p-1.5 rounded bg-white border border-[#E3E4EA] cursor-pointer"
                        title="Copy Redirect URL"
                      >
                        {copiedKey === 'redirect' ? <Check className="w-3 h-3 text-[#178A5B]" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[#5B586F] shrink-0 w-20">Webhook URL:</span>
                      <code className="flex-1 truncate font-mono bg-white px-2 py-1 rounded border border-[#E3E4EA] text-[#15112B]">
                        {integration.webhook_url}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(integration.webhook_url!, 'webhook')}
                        className="p-1.5 rounded bg-white border border-[#E3E4EA] cursor-pointer"
                        title="Copy Webhook URL"
                      >
                        {copiedKey === 'webhook' ? <Check className="w-3 h-3 text-[#178A5B]" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-[#E3E4EA] overflow-hidden bg-white flex flex-col h-[380px]">
            <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-[#FAFAFC]">
              {simMessages.map((m) => (
                <div key={m.id} className={`flex ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[82%] px-3.5 py-2.5 rounded-2xl text-xs leading-relaxed ${
                      m.sender === 'user'
                        ? 'bg-[#15112B] text-white rounded-br-sm'
                        : 'bg-white border border-[#E3E4EA] text-[#15112B] rounded-bl-sm shadow-2xs'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    <div
                      className={`text-[10px] mt-1 ${
                        m.sender === 'user' ? 'text-white/60 text-right' : 'text-[#8A879D]'
                      }`}
                    >
                      {m.time}
                      {m.latency_ms != null ? ` • ${m.latency_ms}ms` : ''}
                    </div>
                  </div>
                </div>
              ))}
              {simSending && (
                <div className="text-[11px] text-[#8A879D] animate-pulse px-2">Typing reply...</div>
              )}
            </div>

            <div className="px-3 py-1.5 bg-white border-t border-[#E3E4EA] flex items-center gap-1.5 overflow-x-auto">
              {['Price of HYPERMAX?', 'Return policy?', 'Shipping time?'].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setSimInput(q)}
                  className="px-2.5 py-1 rounded-full bg-[#F5F5F8] border border-[#E3E4EA] text-[10px] font-medium text-[#15112B] hover:border-[#15112B] shrink-0 cursor-pointer"
                >
                  {q}
                </button>
              ))}
            </div>

            <form onSubmit={handleSimulate} className="p-2.5 bg-white border-t border-[#E3E4EA] flex items-center gap-2">
              <input
                type="text"
                value={simInput}
                onChange={(e) => setSimInput(e.target.value)}
                disabled={simSending}
                placeholder="Send a test Instagram DM..."
                className="flex-1 px-4 py-2 rounded-full bg-[#F5F5F8] border border-[#E3E4EA] text-xs text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
              <button
                type="submit"
                disabled={!simInput.trim() || simSending}
                className="w-8 h-8 rounded-full bg-[#15112B] hover:bg-[#2D2750] text-white flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-45"
                aria-label="Send simulated Instagram DM"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
};
