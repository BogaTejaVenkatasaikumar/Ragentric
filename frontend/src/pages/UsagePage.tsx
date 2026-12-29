import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
  UserCheck,
  TrendingUp,
  HelpCircle,
  FileText,
  Save,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { apiGetCached, apiRequest, UsageSummary, BillingStatus, RoiAnalytics } from '../api/client';
import { useAuth } from '../context/AuthContext';

const RAZORPAY_SDK_URL = 'https://checkout.razorpay.com/v1/checkout.js';

declare global {
  interface Window {
    Razorpay: any;
  }
}

function loadRazorpaySdk(): Promise<void> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${RAZORPAY_SDK_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Razorpay checkout SDK.')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = RAZORPAY_SDK_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Razorpay checkout SDK.'));
    document.head.appendChild(script);
  });
}

export const UsagePage: React.FC = () => {
  const { refreshUser } = useAuth();
  const cachedUsage = apiGetCached<UsageSummary>('/usage');
  const cachedBilling = apiGetCached<BillingStatus>('/billing/status');
  const [roiDays, setRoiDays] = useState<number>(30);
  const cachedRoi = apiGetCached<RoiAnalytics>('/analytics/roi?days=30');
  const [usage, setUsage] = useState<UsageSummary | null>(() => cachedUsage);
  const [billing, setBilling] = useState<BillingStatus | null>(() => cachedBilling);
  const [roi, setRoi] = useState<RoiAnalytics | null>(() => cachedRoi);
  const [isLoading, setIsLoading] = useState(() => !(cachedUsage && cachedBilling));
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isUpgrading, setIsUpgrading] = useState(false);
  const [showTestGuide, setShowTestGuide] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isDowngradeModalOpen, setIsDowngradeModalOpen] = useState(false);
  const [billingEmail, setBillingEmail] = useState('');
  const [gstNumber, setGstNumber] = useState('');
  const [savingBillingDetails, setSavingBillingDetails] = useState(false);
  const [billingDetailsFeedback, setBillingDetailsFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const fetchData = async (manual = false, days = roiDays) => {
    if (manual) setIsRefreshing(true);
    try {
      const [usageData, billingData, roiData] = await Promise.all([
        apiRequest<UsageSummary>('/usage'),
        apiRequest<BillingStatus>('/billing/status'),
        apiRequest<RoiAnalytics>(`/analytics/roi?days=${days}`).catch(() => null),
      ]);
      setUsage(usageData);
      setBilling(billingData);
      if (roiData) setRoi(roiData);
    } catch (err: any) {
      console.error('Failed to load usage & billing data:', err);
      if (!usage && !billing) {
        setFeedback({ type: 'error', message: err?.message || 'Unable to load usage and billing data.' });
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    fetchData(false, roiDays);
  }, [roiDays]);

  useEffect(() => {
    if (billing) {
      setBillingEmail(billing.billing_email || '');
      setGstNumber(billing.gst_number || '');
    }
  }, [billing?.billing_email, billing?.gst_number]);

  /* ── Razorpay checkout flow (dynamic SDK loader) ─────────────────────── */
  const handleUpgrade = async (targetPlan: 'pro' | 'growth' = 'pro') => {
    setIsUpgrading(true);
    setFeedback(null);
    try {
      await loadRazorpaySdk();
      const order = await apiRequest<{
        order_id: string;
        amount: number;
        currency: string;
        plan: string;
        key_id: string;
        company_name: string;
        user_email: string;
        user_name: string;
        description: string;
      }>('/billing/create-order', {
        method: 'POST',
        body: JSON.stringify({ plan: targetPlan }),
      });

      const rzp = new window.Razorpay({
        key: order.key_id,
        amount: order.amount,
        currency: order.currency,
        name: 'Ragentric',
        description: order.description,
        image: '/logo.png',
        order_id: order.order_id,
        prefill: {
          email: order.user_email,
          name: order.user_name,
        },
        theme: { color: '#15112B' },
        modal: {
          ondismiss: () => {
            setIsUpgrading(false);
          },
        },
        handler: async (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) => {
          try {
            const result = await apiRequest<{ success: boolean; message: string; plan: string }>(
              '/billing/verify-payment',
              {
                method: 'POST',
                body: JSON.stringify({
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                  plan: order.plan || targetPlan,
                }),
              }
            );
            if (result.success) {
              setFeedback({
                type: 'success',
                message: result.message || `Upgraded to ${targetPlan === 'growth' ? 'Growth' : 'Pro'}!`,
              });
              await refreshUser();
              await fetchData();
            }
          } catch (err: any) {
            setFeedback({
              type: 'error',
              message: err.message || 'Payment verification failed. Contact support if charged.',
            });
          } finally {
            setIsUpgrading(false);
          }
        },
      });

      rzp.open();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err.message || 'Failed to initiate payment. Please try again.',
      });
      setIsUpgrading(false);
    }
  };

  const handleSubscribe = async (targetPlan: 'pro' | 'growth' = 'pro') => {
    setIsUpgrading(true);
    setFeedback(null);
    try {
      await loadRazorpaySdk();
      const sub = await apiRequest<{
        subscription_id: string;
        plan: string;
        key_id: string;
        company_name: string;
        user_email: string;
        description: string;
      }>('/billing/create-subscription', {
        method: 'POST',
        body: JSON.stringify({ plan: targetPlan }),
      });

      const rzp = new window.Razorpay({
        key: sub.key_id,
        subscription_id: sub.subscription_id,
        name: 'Ragentric',
        description: sub.description,
        image: '/logo.png',
        prefill: { email: sub.user_email },
        theme: { color: '#15112B' },
        modal: {
          ondismiss: () => setIsUpgrading(false),
        },
        handler: async () => {
          setFeedback({
            type: 'success',
            message: `Auto-renewing ${targetPlan === 'growth' ? 'Growth' : 'Pro'} subscription initiated! Your plan activates automatically once Razorpay confirms.`,
          });
          await refreshUser();
          await fetchData();
          setIsUpgrading(false);
        },
      });

      rzp.open();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err.message || 'Auto-renew subscription is unavailable right now.',
      });
      setIsUpgrading(false);
    }
  };

  const handleSaveBillingDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBillingDetails(true);
    setBillingDetailsFeedback(null);
    try {
      const updated = await apiRequest<{
        ok: boolean;
        billing_email: string | null;
        gst_number: string | null;
      }>('/billing/details', {
        method: 'PATCH',
        body: JSON.stringify({
          billing_email: billingEmail.trim(),
          gst_number: gstNumber.trim().toUpperCase(),
        }),
      });
      setBilling((prev) =>
        prev
          ? { ...prev, billing_email: updated.billing_email, gst_number: updated.gst_number }
          : prev
      );
      setBillingDetailsFeedback({ type: 'success', message: 'Billing & GST invoice details saved.' });
    } catch (err: any) {
      setBillingDetailsFeedback({
        type: 'error',
        message: err?.message || 'Failed to save billing details.',
      });
    } finally {
      setSavingBillingDetails(false);
    }
  };

  const handleDowngrade = async () => {
    setIsDowngradeModalOpen(false);
    setIsUpgrading(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ message: string }>('/billing/downgrade', { method: 'POST' });
      setFeedback({ type: 'success', message: res.message || 'Downgraded to Free plan.' });
      await refreshUser();
      await fetchData();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Downgrade failed.' });
    } finally {
      setIsUpgrading(false);
    }
  };

  const isGrowth = billing?.plan === 'growth';
  const isPro = billing?.plan === 'pro' || isGrowth;
  const usedMessages = billing?.messages_used_this_month ?? usage?.total_messages ?? 0;
  const totalQuota = billing?.messages_quota ?? usage?.monthly_quota ?? 70;
  const remainingMessages = billing?.messages_remaining ?? Math.max(0, totalQuota - usedMessages);
  const usagePct = Math.min(100, billing?.usage_percentage ?? usage?.quota_percentage ?? 0);

  const barColor =
    usagePct > 90
      ? 'bg-red-500'
      : usagePct > 75
      ? 'bg-amber-500'
      : 'bg-gradient-to-r from-[#FF5A36] to-[#FF8A6B]';

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-6 font-sans pb-10">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight font-heading text-[#15112B]">
                AI Billing &amp; Usage
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                  isPro
                    ? 'bg-[#15112B] text-white border-[#15112B]'
                    : 'bg-[#FFF6F3] text-[#FF5A36] border-[#F6CFC3]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isPro ? 'bg-[#10B981]' : 'bg-[#FF5A36]'}`} />
                {billing?.plan_name || 'Free'} Plan
              </span>
            </div>
            <p className="text-xs sm:text-sm text-[#5B586F] mt-1">
              Monitor real-time message quotas, token consumption, cache savings, and subscription billing.
            </p>
          </div>

          <button
            type="button"
            onClick={() => fetchData(true)}
            disabled={isRefreshing}
            className="inline-flex items-center gap-2 self-start sm:self-auto px-3.5 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#5B586F] ${isRefreshing ? 'animate-spin' : ''}`} />
            {isRefreshing ? 'Refreshing...' : 'Refresh Telemetry'}
          </button>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`p-4 rounded-2xl text-xs font-medium flex items-center justify-between border ${
              feedback.type === 'success'
                ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                : 'bg-red-50 border-red-200 text-red-600'
            }`}
          >
            <span>{feedback.message}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="ml-4 font-bold hover:opacity-80 text-sm cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {isLoading ? (
          <div className="space-y-6 animate-pulse">
            <div className="h-52 rounded-3xl bg-[#15112B]/10" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-28 rounded-2xl bg-white border border-[#E3E4EA]" />
              ))}
            </div>
          </div>
        ) : (
          <>
            {/* Dark Midnight Quota & Plan Card */}
            <div className="relative overflow-hidden rounded-3xl bg-[#11131E] text-white p-6 sm:p-8 shadow-lg">
              <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-[#FF5A36]/20 blur-3xl" />
              <div className="pointer-events-none absolute -left-12 -bottom-12 h-40 w-40 rounded-full bg-[#10B981]/10 blur-3xl" />

              <div className="relative z-10 flex flex-col justify-between gap-6">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/55">
                      Monthly Message Quota
                    </span>
                    <div className="mt-2 flex items-baseline gap-2.5">
                      <span className="text-4xl sm:text-5xl font-bold font-heading tracking-tight tabular-nums">
                        {usedMessages.toLocaleString()}
                      </span>
                      <span className="text-base sm:text-lg text-white/50 font-mono">
                        / {totalQuota.toLocaleString()} msgs
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-white/65">
                      {isPro
                        ? 'Pro workspace allowance shared across all published agents.'
                        : 'Free workspace allowance. Upgrade to unlock 2,000 messages/month.'}
                    </p>
                  </div>

                  <div className="flex flex-col items-start sm:items-end gap-2">
                    {!isPro ? (
                      <button
                        type="button"
                        onClick={() => handleUpgrade('pro')}
                        disabled={isUpgrading}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#FF5A36] text-white text-xs font-semibold hover:bg-[#ff6d4d] transition shadow-lg shadow-[#FF5A36]/25 disabled:opacity-50 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {isUpgrading ? 'Opening checkout...' : 'Upgrade to Pro — ₹699/mo'}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/10 border border-white/15 text-xs font-semibold text-white">
                        <Check className="w-3.5 h-3.5 text-[#10B981]" />
                        {isGrowth ? 'Growth Active' : 'Pro Active'}
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-[#10B981]">
                      {remainingMessages.toLocaleString()} remaining this cycle
                    </span>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono text-white/60">
                    <span>{usagePct.toFixed(1)}% utilized</span>
                    <span>{totalQuota.toLocaleString()} limit</span>
                  </div>
                  <div className="w-full h-3 rounded-full bg-white/10 overflow-hidden p-0.5">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                      style={{ width: `${Math.max(usagePct > 0 ? 2 : 0, usagePct)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Outcome & Revenue Analytics (Proof of ROI) */}
            {roi && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-[#FF6B4A]" />
                      Outcome &amp; Revenue Analytics
                    </h2>
                    <p className="text-xs text-[#5B586F]">
                      Deflection, customer satisfaction, leads, and Commerce Add-to-Cart ROI across all agents.
                    </p>
                  </div>
                  <div className="inline-flex items-center rounded-xl border border-[#E3E4EA] bg-white p-1 self-start">
                    {[7, 30, 90].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setRoiDays(d)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                          roiDays === d ? 'bg-[#15112B] text-white' : 'text-[#5B586F] hover:text-[#15112B]'
                        }`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="rounded-2xl border border-[#E3E4EA] bg-white p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5B586F]">
                        Deflection Rate
                      </span>
                      <ShieldCheck className="w-4 h-4 text-[#178A5B]" />
                    </div>
                    <div className="mt-2 text-2xl font-bold font-heading text-[#15112B] tabular-nums">
                      {roi.deflection_rate !== null ? `${roi.deflection_rate}%` : '—'}
                    </div>
                    <p className="mt-1 text-[11px] text-[#5B586F]">
                      {roi.deflected_replies} of {roi.total_replies} replies grounded
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#E3E4EA] bg-white p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5B586F]">
                        CSAT Score
                      </span>
                      <ThumbsUp className="w-4 h-4 text-[#15112B]" />
                    </div>
                    <div className="mt-2 text-2xl font-bold font-heading text-[#15112B] tabular-nums">
                      {roi.csat_score !== null ? `${roi.csat_score}%` : '—'}
                    </div>
                    <p className="mt-1 text-[11px] text-[#5B586F]">
                      {roi.csat_positive} up &bull; {roi.csat_negative} down
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#E3E4EA] bg-white p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5B586F]">
                        Open Gaps
                      </span>
                      <HelpCircle className="w-4 h-4 text-[#FF6B4A]" />
                    </div>
                    <div className="mt-2 text-2xl font-bold font-heading text-[#15112B] tabular-nums">
                      {roi.open_knowledge_gaps}
                    </div>
                    <p className="mt-1 text-[11px] text-[#5B586F]">
                      {roi.fallback_replies} fallback replies ({roi.days}d)
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#E3E4EA] bg-white p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5B586F]">
                        Leads &amp; Handoffs
                      </span>
                      <UserCheck className="w-4 h-4 text-[#15112B]" />
                    </div>
                    <div className="mt-2 text-2xl font-bold font-heading text-[#15112B] tabular-nums">
                      {roi.leads_captured}
                    </div>
                    <p className="mt-1 text-[11px] text-[#5B586F]">
                      {roi.needs_human_conversations} waiting &bull; {roi.active_takeovers} human active
                    </p>
                  </div>
                </div>

                {/* Per-Agent ROI Breakdown */}
                {roi.agents && roi.agents.length > 0 && (
                  <div className="rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden shadow-xs">
                    <div className="px-5 py-3.5 border-b border-[#E3E4EA]">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#15112B] font-heading">
                        Performance by Agent
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-[#FAFAFC] text-[10px] uppercase tracking-wider text-[#5B586F]">
                          <tr>
                            <th className="px-5 py-2.5 font-semibold">Agent</th>
                            <th className="px-4 py-2.5 font-semibold text-right">Deflection</th>
                            <th className="px-4 py-2.5 font-semibold text-right">CSAT</th>
                            <th className="px-4 py-2.5 font-semibold text-right">Open Gaps</th>
                            <th className="px-4 py-2.5 font-semibold text-right">Leads</th>
                            <th className="px-4 py-2.5 font-semibold text-right">ATC</th>
                            <th className="px-5 py-2.5 font-semibold text-right">Revenue</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3E4EA]">
                          {roi.agents.map((a) => (
                            <tr key={a.agent_id} className="hover:bg-[#F5F5F8] transition-colors">
                              <td className="px-5 py-3 font-semibold text-[#15112B]">{a.agent_name}</td>
                              <td className="px-4 py-3 text-right font-mono text-[#5B586F]">
                                {a.deflection_rate !== null ? `${a.deflection_rate}%` : '—'}
                              </td>
                              <td className="px-4 py-3 text-right font-mono text-[#5B586F]">
                                {a.csat_score !== null ? `${a.csat_score}%` : '—'}
                              </td>
                              <td className="px-4 py-3 text-right font-mono text-[#15112B]">{a.open_gaps}</td>
                              <td className="px-4 py-3 text-right font-mono text-[#15112B]">{a.leads_captured}</td>
                              <td className="px-4 py-3 text-right font-mono text-[#15112B]">{a.add_to_cart_clicks}</td>
                              <td className="px-5 py-3 text-right font-mono font-semibold text-[#178A5B]">
                                {roi.currency}{a.assisted_revenue.toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Plan Comparison Section */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold font-heading text-[#15112B]">Subscription Plans</h2>
                  <p className="text-xs text-[#5B586F]">
                    Scale your AI workspace anytime. Payments are processed securely via Razorpay.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Free Tier Card */}
                <div
                  className={`rounded-3xl border p-6 sm:p-7 bg-white flex flex-col justify-between transition ${
                    !isPro ? 'border-[#15112B] ring-1 ring-[#15112B]/10 shadow-sm' : 'border-[#E3E4EA]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold font-heading text-[#15112B]">Starter Free</span>
                      {!isPro && (
                        <span className="text-[10px] font-mono uppercase font-semibold px-2.5 py-0.5 rounded-full bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA]">
                          Current Plan
                        </span>
                      )}
                    </div>
                    <div className="mt-3 flex items-baseline gap-1">
                      <span className="text-3xl font-bold font-heading text-[#15112B]">₹0</span>
                      <span className="text-xs text-[#5B586F]">/ month</span>
                    </div>
                    <p className="mt-2 text-xs text-[#5B586F]">
                      Ideal for testing your first grounded AI agent on your business documents.
                    </p>

                    <ul className="mt-5 space-y-2.5 text-xs text-[#5B586F]">
                      {[
                        '70 AI messages / month',
                        'Document & FAQ grounding',
                        'Embeddable web chat widget',
                        'Real-time quota protection',
                      ].map((feat) => (
                        <li key={feat} className="flex items-center gap-2.5">
                          <Check className="w-3.5 h-3.5 text-[#178A5B] shrink-0" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6 pt-5 border-t border-[#E3E4EA]">
                    {isPro ? (
                      <button
                        type="button"
                        onClick={() => setIsDowngradeModalOpen(true)}
                        disabled={isUpgrading}
                        className="w-full py-2.5 rounded-xl border border-[#E3E4EA] text-xs font-semibold text-[#5B586F] hover:text-red-600 hover:border-red-200 transition cursor-pointer disabled:opacity-50"
                      >
                        Downgrade to Free
                      </button>
                    ) : (
                      <div className="text-center text-xs font-semibold text-[#5B586F] py-2">
                        Active on your workspace
                      </div>
                    )}
                  </div>
                </div>

                {/* Pro Tier Card */}
                <div
                  className={`relative overflow-hidden rounded-3xl border p-6 sm:p-7 flex flex-col justify-between transition ${
                    isPro
                      ? 'border-[#15112B] bg-[#11131E] text-white shadow-lg'
                      : 'border-[#F6CFC3] bg-gradient-to-br from-white to-[#FFF7F5] shadow-sm'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold font-heading">
                        <Sparkles className="w-4 h-4 text-[#FF5A36]" />
                        Ragentric Pro
                      </span>
                      <span
                        className={`text-[10px] font-mono uppercase font-semibold px-2.5 py-0.5 rounded-full ${
                          isPro
                            ? 'bg-[#10B981]/20 text-[#10B981] border border-[#10B981]/30'
                            : 'bg-[#FF5A36]/10 text-[#FF5A36] border border-[#FF5A36]/20'
                        }`}
                      >
                        {isPro ? 'Current Plan' : 'Recommended'}
                      </span>
                    </div>
                    <div className="mt-3 flex items-baseline gap-1">
                      <span className="text-3xl font-bold font-heading">₹699</span>
                      <span className={`text-xs ${isPro ? 'text-white/60' : 'text-[#5B586F]'}`}>/ month</span>
                    </div>
                    <p className={`mt-2 text-xs ${isPro ? 'text-white/70' : 'text-[#5B586F]'}`}>
                      Production capacity for customer support, Instagram DMs, website widgets, and APIs.
                    </p>

                    <ul className={`mt-5 space-y-2.5 text-xs ${isPro ? 'text-white/85' : 'text-[#5B586F]'}`}>
                      {[
                        '2,000 AI messages / month',
                        'Covers ALL your workspace agents',
                        'Instagram DM Automation (1-click Connect)',
                        'REST API key deployments',
                        'Custom widget branding & QR card',
                        'Full usage & cache analytics',
                        'Priority email support',
                      ].map((feat) => (
                        <li key={feat} className="flex items-center gap-2.5">
                          <Check className="w-3.5 h-3.5 text-[#FF5A36] shrink-0" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className={`mt-6 pt-5 border-t ${isPro ? 'border-white/10' : 'border-[#E3E4EA]'}`}>
                    {!isPro ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => handleUpgrade('pro')}
                          disabled={isUpgrading}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm disabled:opacity-50 cursor-pointer"
                        >
                          <span>{isUpgrading ? 'Opening payment...' : 'Upgrade to Pro — ₹699 / month'}</span>
                          <ArrowUpRight className="w-3.5 h-3.5 text-[#FF5A36]" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSubscribe('pro')}
                          disabled={isUpgrading}
                          className="w-full py-2 rounded-xl border border-[#E3E4EA] bg-white text-[11px] font-semibold text-[#5B586F] hover:text-[#15112B] hover:border-[#15112B] transition disabled:opacity-50 cursor-pointer"
                        >
                          Set up Auto-Renew Monthly
                        </button>
                      </div>
                    ) : isGrowth ? (
                      <div className="text-center text-xs font-semibold text-white/70 py-2">
                        Included in Growth plan
                      </div>
                    ) : (
                      <div className="text-center text-xs font-semibold text-[#10B981] py-2">
                        Active on your workspace
                        {billing?.current_period_end ? ` • Renews ${billing.current_period_end.slice(0, 10)}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Growth Tier Banner */}
              <div className="rounded-3xl border border-[#E3E4EA] bg-white p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold font-heading text-[#15112B]">Ragentric Growth</span>
                    <span className="text-[10px] font-mono uppercase font-semibold px-2 py-0.5 rounded-full bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]">
                      ₹2,999 / mo • 10,000 msgs
                    </span>
                  </div>
                  <p className="text-xs text-[#5B586F]">
                    Up to 100 agents, 15 team seats, Instagram DM Automation, white-label widget, GST invoicing, and priority SLA.
                  </p>
                </div>
                {isGrowth ? (
                  <span className="text-xs font-semibold text-[#178A5B] shrink-0">
                    Active{billing?.current_period_end ? ` • Through ${billing.current_period_end.slice(0, 10)}` : ''}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleUpgrade('growth')}
                    disabled={isUpgrading}
                    className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <span>Upgrade to Growth</span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[#FF5A36]" />
                  </button>
                )}
              </div>

              {/* Billing & GST Invoice Details */}
              <div className="rounded-3xl border border-[#E3E4EA] bg-white p-6 shadow-sm space-y-4">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#15112B]" />
                  <h3 className="text-sm font-bold font-heading text-[#15112B]">Billing &amp; GST Invoice Details</h3>
                </div>
                <p className="text-xs text-[#5B586F]">
                  Payment receipts and GST tax invoices are sent to this email address.
                </p>
                {billingDetailsFeedback && (
                  <div
                    className={`p-3 rounded-xl text-xs font-medium flex items-center justify-between border ${
                      billingDetailsFeedback.type === 'success'
                        ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                        : 'bg-red-50 border-red-200 text-red-600'
                    }`}
                  >
                    <span>{billingDetailsFeedback.message}</span>
                    <button
                      type="button"
                      onClick={() => setBillingDetailsFeedback(null)}
                      aria-label="Dismiss"
                      className="font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                )}
                <form onSubmit={handleSaveBillingDetails} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="billing-email-input" className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      Billing Email
                    </label>
                    <input
                      id="billing-email-input"
                      type="email"
                      value={billingEmail}
                      onChange={(e) => setBillingEmail(e.target.value)}
                      placeholder="accounts@yourcompany.com"
                      className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D]"
                    />
                  </div>
                  <div>
                    <label htmlFor="gst-number-input" className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      GSTIN (Optional)
                    </label>
                    <input
                      id="gst-number-input"
                      type="text"
                      value={gstNumber}
                      onChange={(e) => setGstNumber(e.target.value.toUpperCase())}
                      placeholder="27ABCDE1234F1Z5"
                      maxLength={15}
                      className="w-full px-3.5 py-2.5 text-xs font-mono rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium placeholder:text-[#8A879D] uppercase"
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="submit"
                      disabled={savingBillingDetails}
                      className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingBillingDetails ? 'Saving...' : 'Save Billing Details'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Collapsible Razorpay Test Mode Guide for free users */}
              {!isPro && (
                <div className="rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowTestGuide((v) => !v)}
                    className="w-full px-5 py-3.5 flex items-center justify-between text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <FlaskConical className="w-4 h-4 text-[#FF5A36]" />
                      Razorpay Test Mode Credentials (INR Sandbox)
                    </span>
                    {showTestGuide ? (
                      <ChevronUp className="w-4 h-4 text-[#5B586F]" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#5B586F]" />
                    )}
                  </button>

                  {showTestGuide && (
                    <div className="px-5 pb-5 pt-2 border-t border-[#E3E4EA] bg-[#FAFAFC] space-y-3">
                      <p className="text-[11px] text-[#5B586F] leading-relaxed">
                        By default, Indian Razorpay test accounts accept domestic INR instruments.{' '}
                        <strong className="text-[#15112B]">UPI &amp; Netbanking</strong> are the fastest ways to test checkout:
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px] font-mono">
                        <div className="p-3 rounded-xl bg-white border border-[#E3E4EA]">
                          <span className="text-[#178A5B] block font-sans font-semibold text-[10px]">Easiest (UPI)</span>
                          <span className="text-[#15112B] font-semibold">success@razorpay</span>
                          <span className="text-[10px] text-[#5B586F] block font-sans">or click Simulator</span>
                        </div>
                        <div className="p-3 rounded-xl bg-white border border-[#E3E4EA]">
                          <span className="text-[#15112B] block font-sans font-semibold text-[10px]">Netbanking</span>
                          <span className="text-[#15112B] font-semibold">Any Bank</span>
                          <span className="text-[10px] text-[#5B586F] block font-sans">Click &apos;Success&apos; in popup</span>
                        </div>
                        <div className="p-3 rounded-xl bg-white border border-[#E3E4EA]">
                          <span className="text-[#15112B] block font-sans font-semibold text-[10px]">Domestic Test Card</span>
                          <span className="text-[#15112B] font-semibold">4012 0000 0000 0002</span>
                          <span className="text-[10px] text-[#5B586F] block font-sans">Exp: 12/28 &bull; CVV: 123</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <Modal
        isOpen={isDowngradeModalOpen}
        onClose={() => setIsDowngradeModalOpen(false)}
        title="Downgrade to Free Plan?"
      >
        <div className="space-y-4">
          <p className="text-xs text-[#5B586F] leading-relaxed">
            Your workspace will switch back to <strong className="text-[#15112B]">Starter Free</strong> (70 messages/month) and any active recurring Razorpay subscription will be cancelled.
          </p>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsDowngradeModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#5B586F] hover:text-[#15112B] cursor-pointer"
            >
              Keep Current Plan
            </button>
            <button
              type="button"
              onClick={handleDowngrade}
              disabled={isUpgrading}
              className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {isUpgrading ? 'Downgrading...' : 'Confirm Downgrade'}
            </button>
          </div>
        </div>
      </Modal>
    </Layout>
  );
};
