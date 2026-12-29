import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  Send,
  RotateCcw,
  ThumbsUp,
  ThumbsDown,
  ShoppingBag,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
  X,
  ArrowUpRight,
  Sparkles,
  Copy,
  Check,
  Share2,
  Square,
  ChevronDown,
} from 'lucide-react';
import { ProductCardItem, ProductVariantItem } from '../api/client';
import {
  ComputedThemeTokens,
  WidgetTheme,
  computeThemeTokens,
  ensureFontLoaded,
  hexToRgba,
  normalizeWidgetTheme,
  safeCoverPhotoUrl,
  safeHttpUrl,
  safeLogoUrl,
} from '../lib/widgetTheme';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '') + '/api/v1';

interface HostedConfig {
  agent_name: string;
  company_name?: string | null;
  company_logo?: string | null;
  widget_logo?: string | null;
  cover_photo?: string | null;
  welcome_message?: string | null;
  add_to_cart_mode?: string;
  show_branding: boolean;
  theme?: Partial<WidgetTheme>;
}

interface HostedMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  messageId?: string;
  products?: ProductCardItem[];
  feedback?: number | null;
  isHuman?: boolean;
  isError?: boolean;
  retryPrompt?: string;
}

const HOSTED_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function readSavedHostedSession(publicId: string): {
  sessionToken: string;
  welcomeMessage: string;
  messages: HostedMessage[];
} | null {
  try {
    const raw = sessionStorage.getItem(`ragentric_hosted_${publicId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.sessionToken || !parsed?.savedAt || Date.now() - parsed.savedAt > HOSTED_SESSION_TTL_MS) {
      sessionStorage.removeItem(`ragentric_hosted_${publicId}`);
      return null;
    }
    return {
      sessionToken: String(parsed.sessionToken),
      welcomeMessage: typeof parsed.welcomeMessage === 'string' ? parsed.welcomeMessage : 'Hello! How can I assist you today?',
      messages: Array.isArray(parsed.messages) ? parsed.messages.slice(-40) : [],
    };
  } catch {
    return null;
  }
}

function writeSavedHostedSession(
  publicId: string,
  payload: { sessionToken: string; welcomeMessage: string; messages: HostedMessage[] }
): void {
  try {
    const slimMessages = payload.messages.slice(-40).map((m) => ({
      ...m,
      products: Array.isArray(m.products) ? m.products.slice(0, 5) : undefined,
    }));
    sessionStorage.setItem(
      `ragentric_hosted_${publicId}`,
      JSON.stringify({
        sessionToken: payload.sessionToken,
        welcomeMessage: payload.welcomeMessage,
        messages: slimMessages,
        savedAt: Date.now(),
      })
    );
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function clearSavedHostedSession(publicId: string): void {
  try {
    sessionStorage.removeItem(`ragentric_hosted_${publicId}`);
  } catch {
    // Ignore
  }
}

function safeHttpsUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function renderInlineMarkdown(text: string, tokens: ComputedThemeTokens): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold" style={{ color: tokens.textPrimary }}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`c-${keyIdx++}`}
          className="px-1.5 py-0.5 rounded font-mono text-[12px]"
          style={{
            backgroundColor: tokens.mutedBg,
            border: `1px solid ${tokens.cardBorder}`,
            color: tokens.textPrimary,
          }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        const href = safeHttpsUrl(linkMatch[2]);
        if (href) {
          parts.push(
            <a
              key={`a-${keyIdx++}`}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-medium"
              style={{ color: tokens.accent }}
            >
              {linkMatch[1]}
            </a>
          );
        } else {
          parts.push(linkMatch[1]);
        }
      } else {
        parts.push(token);
      }
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

const SafeMarkdown: React.FC<{ content: string; tokens: ComputedThemeTokens }> = ({ content, tokens }) => {
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="list-disc pl-5 space-y-1 my-1.5">
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInlineMarkdown(item, tokens)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      return;
    }
    if (/^[-•*]\s+/.test(line)) {
      listItems.push(line.replace(/^[-•*]\s+/, ''));
      return;
    }
    flushList();
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push(
        <p key={`h-${blocks.length}`} className="font-semibold mt-2 mb-1" style={{ color: tokens.textPrimary }}>
          {renderInlineMarkdown(line.replace(/^#{1,3}\s+/, ''), tokens)}
        </p>
      );
      return;
    }
    blocks.push(
      <p key={`p-${blocks.length}`} className="my-1 leading-relaxed">
        {renderInlineMarkdown(rawLine, tokens)}
      </p>
    );
  });
  flushList();

  return (
    <div className="text-[13.5px] break-words" style={{ color: tokens.textPrimary }}>
      {blocks}
    </div>
  );
};

const HostedProductCard: React.FC<{
  product: ProductCardItem;
  tokens: ComputedThemeTokens;
  onTrack: (eventType: string, productId: string, variantId?: string) => void;
}> = ({ product, tokens, onTrack }) => {
  const variants = product.variants || [];
  const [selectedVariant, setSelectedVariant] = useState<ProductVariantItem | null>(
    () => variants.find((v) => v.in_stock) || variants[0] || null
  );
  const trackedView = useRef(false);

  useEffect(() => {
    if (!trackedView.current && product.id) {
      trackedView.current = true;
      onTrack('product_card_viewed', product.id, selectedVariant?.id);
    }
  }, [product.id, selectedVariant?.id, onTrack]);

  const activePrice = selectedVariant?.price ?? product.price;
  const activeCompare = selectedVariant?.compare_at_price ?? product.compare_at_price;
  const activeInStock = selectedVariant ? selectedVariant.in_stock : product.in_stock;
  const activeQty = selectedVariant ? selectedVariant.inventory_quantity : product.inventory_quantity;
  const safeImg = safeHttpsUrl(product.image_url);
  const safeUrl = safeHttpsUrl(product.product_url);
  const currency = product.currency || '₹';

  return (
    <div
      className="w-[216px] shrink-0 overflow-hidden flex flex-col transition-transform hover:-translate-y-0.5"
      style={{
        backgroundColor: tokens.cardBg,
        border: `1px solid ${tokens.cardBorder}`,
        borderRadius: tokens.cardRadius,
        boxShadow: tokens.isDark ? '0 8px 24px rgba(0,0,0,0.28)' : '0 4px 16px rgba(21,17,43,0.06)',
      }}
    >
      <div
        className="relative h-32 flex items-center justify-center overflow-hidden"
        style={{ backgroundColor: tokens.mutedBg }}
      >
        {safeImg ? (
          <img
            src={safeImg}
            alt={product.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : (
          <ShoppingBag className="w-7 h-7" style={{ color: tokens.textMuted }} />
        )}
        <span
          className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase tracking-wide border"
          style={
            activeInStock
              ? {
                  backgroundColor: tokens.isDark ? 'rgba(16,185,129,0.2)' : '#EAF6EE',
                  color: tokens.isDark ? '#6EE7B7' : '#178A5B',
                  borderColor: tokens.isDark ? 'rgba(110,231,183,0.35)' : '#B8E3CA',
                }
              : {
                  backgroundColor: tokens.isDark ? 'rgba(239,68,68,0.2)' : '#FEF2F2',
                  color: tokens.isDark ? '#FCA5A5' : '#DC2626',
                  borderColor: tokens.isDark ? 'rgba(252,165,165,0.35)' : '#FECACA',
                }
          }
        >
          {activeInStock
            ? product.stock_accuracy === 'boolean_only'
              ? 'Available'
              : `In Stock${activeQty != null ? ` (${activeQty})` : ''}`
            : product.stock_accuracy === 'boolean_only'
            ? 'Unavailable'
            : 'Out of Stock'}
        </span>
      </div>

      <div className="p-3 flex flex-col gap-2 flex-1">
        <div
          className="text-xs font-semibold line-clamp-2 min-h-[2rem]"
          style={{ color: tokens.textPrimary }}
        >
          {product.title}
        </div>

        <div className="flex items-baseline gap-1.5 flex-wrap">
          <span className="text-sm font-bold" style={{ color: tokens.textPrimary }}>
            {currency}
            {Number(activePrice || 0).toLocaleString()}
          </span>
          {activeCompare && activeCompare > activePrice && (
            <span className="text-[11px] line-through" style={{ color: tokens.textMuted }}>
              {currency}
              {Number(activeCompare).toLocaleString()}
            </span>
          )}
        </div>

        {variants.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {variants.slice(0, 6).map((v) => {
              const active = selectedVariant?.id === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    setSelectedVariant(v);
                    onTrack('variant_switched', product.id, v.id);
                  }}
                  style={{
                    backgroundColor: active ? tokens.primary : tokens.mutedBg,
                    color: active ? tokens.onPrimary : tokens.textPrimary,
                    borderColor: active ? tokens.primary : tokens.cardBorder,
                    borderRadius: Math.min(tokens.btnRadius, 8),
                  }}
                  className={`px-1.5 py-0.5 text-[10px] font-medium border transition cursor-pointer ${
                    !v.in_stock ? 'opacity-45 line-through' : ''
                  }`}
                >
                  {v.label}
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-auto pt-1">
          {safeUrl ? (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onTrack('add_to_cart_clicked', product.id, selectedVariant?.id)}
              style={{
                backgroundColor: tokens.primary,
                color: tokens.onPrimary,
                borderRadius: tokens.btnRadius,
              }}
              className="w-full inline-flex items-center justify-center gap-1 py-1.5 text-[11px] font-semibold transition hover:opacity-90"
            >
              <span>View Product</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          ) : (
            <span className="block text-center text-[10px] py-1" style={{ color: tokens.textMuted }}>
              {activeInStock ? 'Ready to order' : 'Currently unavailable'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

const RagentricMark: React.FC<{ className?: string; stroke?: string; dot?: string }> = ({
  className = 'w-5 h-5',
  stroke = '#15112B',
  dot = '#FF6B4A',
}) => (
  <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className={className}>
    <line x1="18" y1="14" x2="18" y2="50" stroke={stroke} strokeWidth="5.5" strokeLinecap="round" />
    <path
      d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18"
      stroke={stroke}
      strokeWidth="5.5"
      strokeLinecap="round"
    />
    <line x1="32" y1="43" x2="49" y2="52" stroke={stroke} strokeWidth="5.5" strokeLinecap="round" />
    <circle cx="18" cy="14" r="5" fill={stroke} />
    <circle cx="18" cy="50" r="5" fill={stroke} />
    <circle cx="50" cy="52" r="6" fill={dot} />
  </svg>
);

export const HostedChatPage: React.FC = () => {
  const { publicId } = useParams<{ publicId: string }>();
  const [config, setConfig] = useState<HostedConfig | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [welcomeMessage, setWelcomeMessage] = useState<string>('Hello! How can I assist you today?');
  const [messages, setMessages] = useState<HostedMessage[]>([]);
  const [input, setInput] = useState('');
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [termsExpanded, setTermsExpanded] = useState(false);
  const [termsAcceptedDate, setTermsAcceptedDate] = useState<string | null>(() => {
    try {
      return publicId ? sessionStorage.getItem(`ragentric_terms_${publicId}`) : null;
    } catch {
      return null;
    }
  });

  // Lead / updates form
  const [showLeadForm, setShowLeadForm] = useState(false);
  const [leadName, setLeadName] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const [leadNote, setLeadNote] = useState('');
  const [leadBusy, setLeadBusy] = useState(false);
  const [leadFeedback, setLeadFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const mainRef = useRef<HTMLElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastHumanIdRef = useRef<string | null>(null);
  const seenHumanIdsRef = useRef<Set<string>>(new Set());

  const theme = useMemo(() => normalizeWidgetTheme(config?.theme), [config?.theme]);
  const tokens = useMemo(() => computeThemeTokens(theme), [theme]);

  useEffect(() => {
    ensureFontLoaded(theme.font_style);
  }, [theme.font_style]);

  // Escape key closes lead form cleanly
  useEffect(() => {
    if (!showLeadForm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowLeadForm(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showLeadForm]);

  const initSession = useCallback(async (forceReset = false) => {
    if (!publicId) {
      setInitError('Invalid chat link.');
      setLoadingInit(false);
      return;
    }
    abortRef.current?.abort();
    setLoadingInit(true);
    setInitError(null);
    lastHumanIdRef.current = null;
    seenHumanIdsRef.current.clear();
    if (forceReset) {
      clearSavedHostedSession(publicId);
      setTermsAcceptedDate(null);
      try {
        sessionStorage.removeItem(`ragentric_terms_${publicId}`);
      } catch {
        // Ignore
      }
    }

    try {
      const cfgResp = await fetch(`${API_BASE}/widget/config/${encodeURIComponent(publicId)}`);
      if (!cfgResp.ok) {
        const errData = await cfgResp.json().catch(() => ({}));
        throw new Error(errData?.detail || 'This chat assistant is currently unavailable.');
      }
      const cfgData = (await cfgResp.json()) as HostedConfig;
      setConfig(cfgData);
      document.title = `${cfgData.agent_name} — Chat`;

      const saved = !forceReset ? readSavedHostedSession(publicId) : null;
      if (saved) {
        setSessionToken(saved.sessionToken);
        setWelcomeMessage(cfgData.welcome_message || saved.welcomeMessage);
        setMessages(saved.messages);
        setShowLeadForm(false);
        return;
      }

      const sessResp = await fetch(`${API_BASE}/widget/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ public_agent_id: publicId }),
      });
      if (!sessResp.ok) {
        const errData = await sessResp.json().catch(() => ({}));
        throw new Error(errData?.detail || 'Unable to start a chat session right now.');
      }
      const sessData = await sessResp.json();
      setSessionToken(sessData.session_token);
      if (sessData.theme) {
        setConfig((prev) => ({
          ...(prev || cfgData),
          company_name: sessData.company_name ?? prev?.company_name,
          company_logo: sessData.company_logo ?? prev?.company_logo,
          theme: sessData.theme,
          welcome_message: sessData.welcome_message || prev?.welcome_message,
          widget_logo: sessData.widget_logo ?? prev?.widget_logo,
          cover_photo: sessData.cover_photo ?? prev?.cover_photo,
          show_branding: sessData.show_branding ?? prev?.show_branding ?? true,
        }));
      }
      const nextWelcome = sessData.welcome_message || 'Hello! How can I assist you today?';
      setWelcomeMessage(nextWelcome);
      setMessages([]);
      setShowLeadForm(false);
      writeSavedHostedSession(publicId, {
        sessionToken: sessData.session_token,
        welcomeMessage: nextWelcome,
        messages: [],
      });
    } catch (err: any) {
      const msg = err?.message || '';
      setInitError(
        /fetch|network/i.test(msg)
          ? "We couldn't connect to the support service right now."
          : msg || "We couldn't connect to the support service right now."
      );
    } finally {
      setLoadingInit(false);
    }
  }, [publicId]);

  useEffect(() => {
    initSession(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [initSession]);

  // Persist messages for seamless refresh / back-navigation
  useEffect(() => {
    if (!publicId || !sessionToken || isSending) return;
    writeSavedHostedSession(publicId, { sessionToken, welcomeMessage, messages });
  }, [publicId, sessionToken, welcomeMessage, messages, isSending]);

  useEffect(() => {
    if (!showScrollBottom) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isSending, showLeadForm, showScrollBottom]);

  const handleMainScroll = () => {
    const el = mainRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > 120);
  };

  const scrollToBottom = () => {
    setShowScrollBottom(false);
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(msgId);
      window.setTimeout(() => setCopiedMsgId((prev) => (prev === msgId ? null : prev)), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleShareLink = async () => {
    const url = window.location.href;
    const title = config?.agent_name ? `Chat with ${config.agent_name}` : 'Chat Assistant';
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch {
        // Fallback to clipboard if dismissed or unavailable
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleStopGenerating = () => {
    abortRef.current?.abort();
    setIsSending(false);
  };

  // Poll for live human replies when an operator takes over in Conversations
  useEffect(() => {
    if (!sessionToken) return;
    const interval = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const params = new URLSearchParams({ session_token: sessionToken });
        if (lastHumanIdRef.current) params.set('after_id', lastHumanIdRef.current);
        const resp = await fetch(`${API_BASE}/widget/messages/poll?${params.toString()}`);
        if (!resp.ok) return;
        const data = await resp.json();
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          const incoming: HostedMessage[] = [];
          for (const m of data.messages) {
            if (m.id && !seenHumanIdsRef.current.has(m.id)) {
              seenHumanIdsRef.current.add(m.id);
              lastHumanIdRef.current = m.id;
              incoming.push({
                id: `human-${m.id}`,
                role: 'assistant',
                content: m.content || '',
                isHuman: true,
              });
            }
          }
          if (incoming.length > 0) {
            setMessages((prev) => [...prev, ...incoming]);
          }
        }
      } catch {
        // Silent poll failure
      }
    }, 4000);
    return () => window.clearInterval(interval);
  }, [sessionToken]);

  const trackEvent = useCallback(
    async (eventType: string, productId?: string, variantId?: string) => {
      if (!sessionToken) return;
      try {
        await fetch(`${API_BASE}/widget/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_token: sessionToken,
            event_type: eventType,
            product_id: productId || null,
            variant_id: variantId || null,
          }),
        });
      } catch {
        // Non-blocking analytics
      }
    },
    [sessionToken]
  );

  const handleFeedback = async (localId: string, messageId: string | undefined, rating: 1 | -1) => {
    const existing = messages.find((m) => m.id === localId);
    if (!sessionToken || !messageId || existing?.feedback != null) return;
    setMessages((prev) => prev.map((m) => (m.id === localId ? { ...m, feedback: rating } : m)));
    try {
      await fetch(`${API_BASE}/widget/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_token: sessionToken,
          message_id: messageId,
          rating,
        }),
      });
    } catch {
      // Ignore silently
    }
  };

  const handleLeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken) return;
    if (!leadEmail.trim() && !leadPhone.trim()) {
      setLeadFeedback({ type: 'error', text: 'Please provide an email address or phone number.' });
      return;
    }
    setLeadBusy(true);
    setLeadFeedback(null);
    try {
      const resp = await fetch(`${API_BASE}/widget/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_token: sessionToken,
          name: leadName.trim() || null,
          email: leadEmail.trim() || null,
          phone: leadPhone.trim() || null,
          note: leadNote.trim() || null,
          reason: 'user_requested',
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.detail || 'Could not submit your details.');
      setLeadFeedback({ type: 'success', text: data.message || 'Thanks! Our team will follow up shortly.' });
      setLeadName('');
      setLeadEmail('');
      setLeadPhone('');
      setLeadNote('');
    } catch (err: any) {
      setLeadFeedback({ type: 'error', text: err?.message || 'Could not submit your details.' });
    } finally {
      setLeadBusy(false);
    }
  };

  const sendMessageText = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || !sessionToken || isSending) return;

      setInput('');
      setIsSending(true);
      const userLocalId = `u-${Date.now()}`;
      const botLocalId = `a-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        { id: userLocalId, role: 'user', content: text },
        { id: botLocalId, role: 'assistant', content: '', products: [] },
      ]);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const resp = await fetch(`${API_BASE}/widget/messages/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, session_token: sessionToken }),
          signal: controller.signal,
        });

        if (!resp.ok || !resp.body) {
          throw new Error("We couldn't connect to the support service right now.");
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data: ')) continue;
            let payload: any;
            try {
              payload = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (payload.type === 'delta' && payload.text) {
              setMessages((prev) =>
                prev.map((m) => (m.id === botLocalId ? { ...m, content: m.content + payload.text } : m))
              );
            } else if (payload.type === 'replace') {
              setMessages((prev) =>
                prev.map((m) => (m.id === botLocalId ? { ...m, content: payload.text || '' } : m))
              );
            } else if (payload.type === 'products' && Array.isArray(payload.items)) {
              setMessages((prev) =>
                prev.map((m) => (m.id === botLocalId ? { ...m, products: payload.items } : m))
              );
            } else if (payload.type === 'done') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === botLocalId
                    ? {
                        ...m,
                        messageId: payload.message_id || m.messageId,
                        content: m.content || (payload.human_takeover ? 'A team member will reply shortly.' : m.content),
                      }
                    : m
                )
              );
            } else if (payload.type === 'error') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === botLocalId
                    ? {
                        ...m,
                        content: m.content || payload.message || "We couldn't connect to the support service right now.",
                      }
                    : m
                )
              );
            }
          }
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === botLocalId && !m.content
              ? {
                  ...m,
                  content: "We couldn't connect to the support service right now.",
                  isError: true,
                  retryPrompt: text,
                }
              : m
          )
        );
      } finally {
        setIsSending(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
      }
    },
    [sessionToken, isSending]
  );

  const handleSend = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    sendMessageText(input);
  };

  if (loadingInit) {
    return (
      <div className="h-[100dvh] bg-[#F4F5F9] flex items-center justify-center p-4 font-sans">
        <div className="w-full max-w-2xl h-full max-h-[820px] bg-white sm:rounded-3xl border border-[#E3E4EA] shadow-sm flex flex-col overflow-hidden animate-pulse">
          <div className="h-18 bg-[#15112B]" />
          <div className="flex-1 p-6 space-y-4">
            <div className="h-28 w-full rounded-2xl bg-[#ECEDF3]" />
            <div className="h-11 w-2/3 rounded-2xl bg-[#ECEDF3]" />
          </div>
        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="min-h-screen bg-[#F4F5F9] flex items-center justify-center p-4 font-sans">
        <div className="max-w-md w-full bg-white rounded-3xl border border-[#E3E4EA] p-8 text-center shadow-sm space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-50 border border-red-200 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6 text-red-600" />
          </div>
          <h1 className="text-lg font-bold text-[#15112B]">Chat Unavailable</h1>
          <p className="text-xs text-[#5B586F] leading-relaxed">{initError}</p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => initSession(false)}
              className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] cursor-pointer"
            >
              Try Again
            </button>
            <Link
              to="/"
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-semibold text-[#5B586F] hover:text-[#15112B]"
            >
              Go Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const safeLogo = safeLogoUrl(config?.widget_logo);
  const safeCompanyLogo = safeLogoUrl(config?.company_logo);
  const safeCover = safeCoverPhotoUrl(config?.cover_photo);
  const safeTermsUrl = safeHttpUrl(theme.terms_url);
  const isConcierge = tokens.isConcierge;
  const termsPending = theme.require_terms && !termsAcceptedDate;
  const termsMessage =
    theme.terms_label ||
    `Hi! I'm ${config?.agent_name || 'your assistant'}. Before I can assist you or answer any questions, please accept our Terms of Use.`;
  const handleAcceptTerms = () => {
    const label = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date());
    setTermsAcceptedDate(label);
    if (publicId) {
      try {
        sessionStorage.setItem(`ragentric_terms_${publicId}`, label);
      } catch {
        // Ignore
      }
    }
  };
  const renderBotAvatar = (sizeClass = 'w-6 h-6') => (
    <div
      className={`${sizeClass} rounded-[4px] flex items-center justify-center overflow-hidden shrink-0`}
      style={{
        backgroundColor: safeLogo ? 'transparent' : tokens.primary,
        padding: safeLogo ? 0 : 4,
      }}
    >
      {safeLogo ? (
        <img src={safeLogo} alt={config?.agent_name || 'Assistant'} className="w-full h-full object-contain" />
      ) : (
        <RagentricMark className="w-full h-full" stroke={tokens.onPrimary} dot={tokens.accent} />
      )}
    </div>
  );
  const starterPrompts =
    theme.starter_prompts.length > 0
      ? theme.starter_prompts
      : ['What can you help me with?', 'Show popular items', 'Shipping & return policy'];

  return (
    <div
      className={`h-[100dvh] flex justify-center transition-colors ${isConcierge ? 'p-0' : 'items-center sm:p-5'}`}
      style={{
        background: tokens.pageBg,
        fontFamily: tokens.bodyFont,
      }}
    >
      <style>{`
        @keyframes rg-rise {
          from { opacity: 0; transform: translateY(8px) scale(0.99); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .rg-rise { animation: rg-rise 0.28s cubic-bezier(0.22, 1, 0.36, 1) both; }
      `}</style>

      <div
        className={`w-full h-full flex flex-col overflow-hidden ${
          isConcierge
            ? 'max-w-[480px] rounded-none border-x'
            : 'max-w-2xl sm:max-h-[850px] rounded-none sm:rounded-[var(--rg-shell-radius)]'
        }`}
        style={{
          ['--rg-shell-radius' as any]: `${tokens.shellRadius}px`,
          backgroundColor: tokens.shellBg,
          borderColor: tokens.isDark ? 'rgba(255,255,255,0.10)' : 'rgba(21,17,43,0.08)',
          border: isConcierge ? undefined : `1px solid ${tokens.isDark ? 'rgba(255,255,255,0.10)' : 'rgba(21,17,43,0.08)'}`,
          boxShadow: tokens.isDark
            ? '0 24px 64px rgba(0,0,0,0.55)'
            : `0 18px 48px ${hexToRgba(tokens.primary, isConcierge ? 0.08 : 0.14)}`,
        }}
      >
        {/* Header */}
        <header
          className="px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{
            background: tokens.headerBg,
            color: tokens.headerText,
            borderBottom: `1px solid ${tokens.headerBorder}`,
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 flex items-center justify-center overflow-hidden shrink-0 shadow-xs"
              style={{
                backgroundColor: isConcierge && !safeLogo ? tokens.primary : '#FFFFFF',
                borderRadius: isConcierge ? 9999 : Math.min(tokens.cardRadius, 14),
                padding: safeLogo ? 0 : 6,
                border: `1px solid ${hexToRgba('#000000', 0.08)}`,
              }}
            >
              {safeLogo ? (
                <img
                  src={safeLogo}
                  alt={config?.agent_name || 'Assistant'}
                  className="w-full h-full object-cover"
                />
              ) : (
                <RagentricMark
                  className="w-full h-full"
                  stroke={isConcierge ? tokens.onPrimary : '#15112B'}
                  dot={tokens.accent}
                />
              )}
            </div>
            <div className="min-w-0">
              <h1
                className="text-[15px] font-semibold truncate leading-tight"
                style={{ fontFamily: tokens.headingFont }}
              >
                {config?.agent_name || 'AI Support'}
              </h1>
              {!isConcierge && (
                <div
                  className="flex items-center gap-1.5 text-[11px] mt-0.5"
                  style={{ color: tokens.headerSubText }}
                >
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                  </span>
                  <span>Online &amp; ready to help</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isConcierge && config?.company_name && (
              <div
                className="hidden sm:flex items-center gap-1.5 pr-2 mr-1"
                style={{ borderRight: `1px solid ${tokens.headerBorder}` }}
              >
                {safeCompanyLogo && (
                  <img
                    src={safeCompanyLogo}
                    alt={config.company_name}
                    className="w-5 h-5 rounded-full object-cover border"
                    style={{ borderColor: tokens.headerBorder }}
                  />
                )}
                <span
                  className="text-[11px] font-semibold uppercase tracking-wider max-w-[120px] truncate"
                  style={{ color: tokens.headerSubText }}
                >
                  {config.company_name}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setShowLeadForm((v) => !v);
                setLeadFeedback(null);
              }}
              style={{
                backgroundColor: tokens.headerBtnBg,
                border: `1px solid ${tokens.headerBtnBorder}`,
                color: tokens.headerText,
                borderRadius: 999,
              }}
              className="px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer hover:opacity-85"
            >
              Get updates
            </button>
            <button
              type="button"
              onClick={handleShareLink}
              aria-label="Share chat link"
              title={copiedShare ? 'Link copied!' : 'Share chat link'}
              style={{ color: tokens.headerSubText }}
              className="p-2 rounded-full transition cursor-pointer hover:opacity-100"
            >
              {copiedShare ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => initSession(true)}
              aria-label="Restart chat"
              title="Restart chat"
              style={{ color: tokens.headerSubText }}
              className="p-2 rounded-full transition cursor-pointer hover:opacity-100"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Conversation Body */}
        <main
          ref={mainRef}
          onScroll={handleMainScroll}
          aria-live="polite"
          className="relative flex-1 overflow-y-auto p-4 sm:p-6 space-y-4"
          style={{ backgroundColor: tokens.bodyBg }}
        >
          {/* Welcome Hero */}
          {isConcierge ? (
            <div className={`rg-rise text-center ${safeCover ? 'overflow-hidden rounded-2xl border' : 'pt-1 pb-2 space-y-2.5'}`} style={safeCover ? { borderColor: tokens.cardBorder } : undefined}>
              {safeCover && (
                <div className="relative w-full h-32 sm:h-40 overflow-hidden bg-[#15112B]">
                  <img src={safeCover} alt="" className="w-full h-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-black/25 pointer-events-none" />
                </div>
              )}
              <div className={safeCover ? 'px-5 pb-4 space-y-2' : 'space-y-2'}>
                <div
                  className={`relative z-10 mx-auto w-16 h-16 rounded-full flex items-center justify-center overflow-hidden shadow-sm ${
                    safeCover ? '-mt-9' : ''
                  }`}
                  style={{
                    backgroundColor: safeLogo ? '#FFFFFF' : tokens.primary,
                    padding: safeLogo ? 0 : 12,
                    border: `4px solid ${tokens.isDark ? '#0B1120' : '#FFFFFF'}`,
                    boxShadow: `0 6px 20px ${hexToRgba(tokens.primary, 0.14)}`,
                  }}
                >
                  {safeLogo ? (
                    <img src={safeLogo} alt={config?.agent_name || 'Assistant'} className="w-full h-full object-cover" />
                  ) : (
                    <RagentricMark className="w-full h-full" stroke={tokens.onPrimary} dot={tokens.accent} />
                  )}
                </div>
                <h2
                  className="text-xl font-semibold tracking-tight"
                  style={{ fontFamily: tokens.headingFont, color: tokens.textPrimary }}
                >
                  {config?.agent_name || 'Welcome'}
                </h2>
                {theme.tagline && (
                  <p className="text-xs font-medium max-w-sm mx-auto" style={{ color: tokens.textSecondary }}>
                    {theme.tagline}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div
              className={`rg-rise text-center ${safeCover ? 'overflow-hidden' : 'p-5 sm:p-6 space-y-3'}`}
              style={{
                background: tokens.isDark
                  ? `linear-gradient(155deg, ${hexToRgba(tokens.primary, 0.72)}, ${hexToRgba(tokens.accent, 0.14)})`
                  : `linear-gradient(155deg, #FFFFFF 0%, ${hexToRgba(tokens.accent, 0.06)} 100%)`,
                border: `1px solid ${tokens.cardBorder}`,
                borderRadius: tokens.cardRadius + 4,
                boxShadow: tokens.isDark
                  ? '0 10px 28px rgba(0,0,0,0.22)'
                  : `0 6px 24px ${hexToRgba(tokens.primary, 0.05)}`,
              }}
            >
              {safeCover && (
                <div className="relative w-full h-32 sm:h-40 overflow-hidden bg-[#15112B]">
                  <img
                    src={safeCover}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-black/25 pointer-events-none" />
                </div>
              )}

              <div className={safeCover ? 'px-5 sm:px-6 pb-5 sm:pb-6 space-y-3' : 'space-y-3'}>
                <div
                  className={`relative z-10 mx-auto flex items-center justify-center overflow-hidden shadow-md ${
                    safeCover ? 'w-16 h-16 -mt-9 sm:-mt-10 rounded-full' : 'w-14 h-14'
                  }`}
                  style={{
                    backgroundColor: '#FFFFFF',
                    borderRadius: safeCover ? 9999 : Math.min(tokens.cardRadius + 2, 20),
                    padding: safeLogo ? 0 : safeCover ? 12 : 10,
                    border: safeCover
                      ? `4px solid ${tokens.isDark ? '#162033' : '#FFFFFF'}`
                      : `2px solid ${hexToRgba(tokens.accent, 0.35)}`,
                  }}
                >
                  {safeLogo ? (
                    <img src={safeLogo} alt={config?.agent_name || 'Assistant'} className="w-full h-full object-cover" />
                  ) : (
                    <RagentricMark className="w-full h-full" stroke={tokens.primary} dot={tokens.accent} />
                  )}
                </div>

                <div className="space-y-1">
                  <div
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider"
                    style={{
                      backgroundColor: hexToRgba(tokens.accent, tokens.isDark ? 0.22 : 0.12),
                      color: tokens.isDark ? tokens.accent : tokens.primary,
                    }}
                  >
                    <Sparkles className="w-3 h-3" style={{ color: tokens.accent }} />
                    <span>Instant Assistant</span>
                  </div>
                  <h2
                    className="text-xl sm:text-2xl font-bold tracking-tight"
                    style={{ fontFamily: tokens.headingFont, color: tokens.textPrimary }}
                  >
                    {config?.agent_name || 'Welcome'}
                  </h2>
                  {theme.tagline && (
                    <p className="text-xs sm:text-[13px] font-medium" style={{ color: tokens.textSecondary }}>
                      {theme.tagline}
                    </p>
                  )}
                </div>

                {!termsPending && (
                  <p
                    className="text-[13px] leading-relaxed max-w-md mx-auto"
                    style={{ color: tokens.textSecondary }}
                  >
                    {welcomeMessage}
                  </p>
                )}

                {/* Starter Prompt Chips */}
                {messages.length === 0 && !termsPending && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    {starterPrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={isSending}
                        onClick={() => sendMessageText(prompt)}
                        style={{
                          backgroundColor: tokens.cardBg,
                          color: tokens.textPrimary,
                          borderColor: tokens.cardBorder,
                          borderRadius: tokens.inputRadius,
                        }}
                        className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-medium border transition cursor-pointer hover:opacity-85 shadow-2xs disabled:opacity-50"
                      >
                        <span>{prompt}</span>
                        <ArrowUpRight className="w-3 h-3 opacity-60" style={{ color: tokens.accent }} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Optional Terms Acceptance Flow */}
          {theme.require_terms && (
            <div className="rg-rise space-y-3">
              <div className={isConcierge ? 'flex items-end gap-2.5' : 'flex justify-start'}>
                {isConcierge && renderBotAvatar()}
                <div
                  className="max-w-[85%] px-4 py-3 text-[13.5px] leading-relaxed"
                  style={
                    isConcierge
                      ? {
                          backgroundColor: tokens.conciergeFill,
                          color: tokens.textPrimary,
                          borderRadius: '4px',
                        }
                      : {
                          backgroundColor: tokens.cardBg,
                          border: `1px solid ${tokens.cardBorder}`,
                          color: tokens.textPrimary,
                          borderRadius: `${tokens.bubbleRadius}px ${tokens.bubbleRadius}px ${tokens.bubbleRadius}px 6px`,
                        }
                  }
                >
                  {termsMessage}
                </div>
              </div>

              {termsAcceptedDate ? (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setTermsExpanded((v) => !v)}
                    className="w-full px-3.5 py-2.5 rounded-[4px] text-xs font-medium flex items-center justify-between gap-2 border cursor-pointer transition"
                    style={{
                      backgroundColor: tokens.cardBg,
                      borderColor: tokens.cardBorder,
                      color: tokens.textSecondary,
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 shrink-0" style={{ color: tokens.conciergeTint }} />
                      <span>Terms accepted on {termsAcceptedDate}</span>
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 opacity-70 transition-transform ${termsExpanded ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {termsExpanded && (
                    <div
                      className="px-3.5 py-2.5 rounded-[4px] text-[11.5px] leading-relaxed"
                      style={{ backgroundColor: tokens.mutedBg, color: tokens.textSecondary }}
                    >
                      {termsMessage}{' '}
                      {safeTermsUrl && (
                        <a
                          href={safeTermsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline font-medium"
                          style={{ color: tokens.textPrimary }}
                        >
                          Review Terms
                        </a>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={handleAcceptTerms}
                    style={{
                      backgroundColor: tokens.primary,
                      color: tokens.onPrimary,
                      borderRadius: tokens.btnRadius,
                    }}
                    className="px-5 py-2.5 text-xs font-semibold shadow-xs hover:opacity-90 transition cursor-pointer"
                  >
                    Accept Terms of Use
                  </button>
                </div>
              )}

              {!termsAcceptedDate && safeTermsUrl && (
                <div className="text-center text-[11px]" style={{ color: tokens.textMuted }}>
                  To review terms,{' '}
                  <a
                    href={safeTermsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-medium"
                    style={{ color: tokens.textSecondary }}
                  >
                    click here
                  </a>
                  .
                </div>
              )}
            </div>
          )}

          {/* Concierge Welcome Bubble + Starters (shown once terms accepted or disabled) */}
          {isConcierge && !termsPending && (
            <div className="rg-rise space-y-3">
              <div className="flex items-end gap-2.5">
                {renderBotAvatar()}
                <div
                  className="max-w-[85%] px-4 py-3 text-[13.5px] leading-relaxed"
                  style={{
                    backgroundColor: tokens.conciergeFill,
                    color: tokens.textPrimary,
                    borderRadius: '4px',
                  }}
                >
                  {welcomeMessage}
                </div>
              </div>
              {messages.length === 0 && (
                <div className="flex flex-wrap gap-2 pl-9">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={isSending}
                      onClick={() => sendMessageText(prompt)}
                      style={{
                        backgroundColor: tokens.cardBg,
                        color: tokens.textPrimary,
                        borderColor: tokens.conciergeBorder,
                        borderRadius: tokens.inputRadius,
                      }}
                      className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium border transition cursor-pointer hover:opacity-85 disabled:opacity-50"
                    >
                      <span>{prompt}</span>
                      <ArrowUpRight className="w-3 h-3 opacity-65" style={{ color: tokens.conciergeTint }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Messages */}
          {messages.map((msg) => (
            <div key={msg.id} className="rg-rise space-y-2.5">
              <div className={`flex ${msg.role === 'user' ? 'justify-end' : isConcierge ? 'justify-start items-end gap-2.5' : 'justify-start'}`}>
                {isConcierge && msg.role === 'assistant' && renderBotAvatar()}
                <div
                  className={`max-w-[85%] px-4 py-2.5 text-[13.5px] leading-relaxed ${
                    msg.role === 'user' ? 'whitespace-pre-wrap' : ''
                  }`}
                  style={
                    msg.role === 'user'
                      ? {
                          background: tokens.primary,
                          color: tokens.onPrimary,
                          borderRadius: isConcierge
                            ? '4px'
                            : `${tokens.bubbleRadius}px ${tokens.bubbleRadius}px 6px ${tokens.bubbleRadius}px`,
                          boxShadow: isConcierge ? 'none' : `0 4px 14px ${hexToRgba(tokens.primary, 0.16)}`,
                        }
                      : isConcierge
                      ? {
                          backgroundColor: tokens.conciergeFill,
                          color: tokens.textPrimary,
                          borderRadius: '4px',
                        }
                      : {
                          backgroundColor: tokens.cardBg,
                          border: `1px solid ${tokens.cardBorder}`,
                          color: tokens.textPrimary,
                          borderRadius: `${tokens.bubbleRadius}px ${tokens.bubbleRadius}px ${tokens.bubbleRadius}px 6px`,
                          boxShadow: tokens.isDark
                            ? '0 4px 16px rgba(0,0,0,0.22)'
                            : '0 2px 10px rgba(21,17,43,0.04)',
                        }
                  }
                >
                  {msg.isHuman && (
                    <span
                      className="inline-block text-[9.5px] font-bold uppercase tracking-wider px-2 py-0.5 mb-1.5 rounded-full border"
                      style={{
                        backgroundColor: hexToRgba(tokens.accent, 0.12),
                        color: tokens.accent,
                        borderColor: hexToRgba(tokens.accent, 0.3),
                      }}
                    >
                      Team Reply
                    </span>
                  )}
                  {msg.role === 'assistant' ? (
                    msg.content ? (
                      <SafeMarkdown content={msg.content} tokens={tokens} />
                    ) : (
                      <div className="flex items-center gap-1.5 py-1">
                        <span
                          className="w-1.5 h-1.5 rounded-full animate-bounce"
                          style={{ backgroundColor: tokens.accent }}
                        />
                        <span
                          className="w-1.5 h-1.5 rounded-full animate-bounce [animation-delay:120ms]"
                          style={{ backgroundColor: tokens.accent }}
                        />
                        <span
                          className="w-1.5 h-1.5 rounded-full animate-bounce [animation-delay:240ms]"
                          style={{ backgroundColor: tokens.accent }}
                        />
                      </div>
                    )
                  ) : (
                    msg.content
                  )}

                  {msg.role === 'assistant' && msg.messageId && !msg.isHuman && msg.content && (
                    <div
                      className="mt-2 pt-2 flex items-center gap-2 text-[11px]"
                      style={{
                        borderTop: `1px solid ${tokens.cardBorder}`,
                        color: tokens.textMuted,
                      }}
                    >
                      <span>Helpful?</span>
                      <button
                        type="button"
                        aria-label="Helpful"
                        aria-pressed={msg.feedback === 1}
                        title="Helpful"
                        disabled={msg.feedback != null}
                        onClick={() => handleFeedback(msg.id, msg.messageId, 1)}
                        className={`w-6 h-6 inline-flex items-center justify-center rounded-md border transition ${
                          msg.feedback != null ? 'cursor-default' : 'cursor-pointer'
                        } ${msg.feedback != null && msg.feedback !== 1 ? 'opacity-30' : ''}`}
                        style={
                          msg.feedback === 1
                            ? tokens.isDark
                              ? {
                                  backgroundColor: 'rgba(255,255,255,0.12)',
                                  borderColor: 'rgba(255,255,255,0.28)',
                                  color: tokens.textPrimary,
                                }
                              : {
                                  backgroundColor: 'rgba(21,17,43,0.08)',
                                  borderColor: 'rgba(21,17,43,0.26)',
                                  color: tokens.textPrimary,
                                }
                            : {
                                backgroundColor: 'transparent',
                                borderColor: tokens.cardBorder,
                                color: tokens.textMuted,
                              }
                        }
                      >
                        <ThumbsUp
                          className="w-3 h-3"
                          strokeWidth={1.85}
                          fill={msg.feedback === 1 ? 'currentColor' : 'none'}
                        />
                      </button>
                      <button
                        type="button"
                        aria-label="Not helpful"
                        aria-pressed={msg.feedback === -1}
                        title="Not helpful"
                        disabled={msg.feedback != null}
                        onClick={() => handleFeedback(msg.id, msg.messageId, -1)}
                        className={`w-6 h-6 inline-flex items-center justify-center rounded-md border transition ${
                          msg.feedback != null ? 'cursor-default' : 'cursor-pointer'
                        } ${msg.feedback != null && msg.feedback !== -1 ? 'opacity-30' : ''}`}
                        style={
                          msg.feedback === -1
                            ? tokens.isDark
                              ? {
                                  backgroundColor: 'rgba(255,255,255,0.12)',
                                  borderColor: 'rgba(255,255,255,0.28)',
                                  color: tokens.textPrimary,
                                }
                              : {
                                  backgroundColor: 'rgba(21,17,43,0.08)',
                                  borderColor: 'rgba(21,17,43,0.26)',
                                  color: tokens.textPrimary,
                                }
                            : {
                                backgroundColor: 'transparent',
                                borderColor: tokens.cardBorder,
                                color: tokens.textMuted,
                              }
                        }
                      >
                        <ThumbsDown
                          className="w-3 h-3"
                          strokeWidth={1.85}
                          fill={msg.feedback === -1 ? 'currentColor' : 'none'}
                        />
                      </button>
                      <button
                        type="button"
                        aria-label="Copy reply"
                        title={copiedMsgId === msg.id ? 'Copied!' : 'Copy reply'}
                        onClick={() => handleCopyMessage(msg.id, msg.content)}
                        className="ml-auto w-6 h-6 inline-flex items-center justify-center rounded-md border transition cursor-pointer"
                        style={{
                          backgroundColor: 'transparent',
                          borderColor: tokens.cardBorder,
                          color: copiedMsgId === msg.id ? tokens.textPrimary : tokens.textMuted,
                        }}
                      >
                        {copiedMsgId === msg.id ? (
                          <Check className="w-3 h-3" strokeWidth={2} />
                        ) : (
                          <Copy className="w-3 h-3" strokeWidth={1.85} />
                        )}
                      </button>
                    </div>
                  )}

                  {msg.role === 'assistant' && msg.isError && msg.retryPrompt && (
                    <div className="mt-2 pt-2 flex items-center" style={{ borderTop: `1px solid ${tokens.cardBorder}` }}>
                      <button
                        type="button"
                        disabled={isSending}
                        onClick={() => sendMessageText(msg.retryPrompt!)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer transition hover:opacity-85 disabled:opacity-45"
                        style={{
                          borderColor: tokens.cardBorder,
                          color: tokens.textPrimary,
                          backgroundColor: tokens.mutedBg,
                        }}
                      >
                        <RotateCcw className="w-3 h-3" />
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {msg.products && msg.products.length > 0 && (
                <div className="flex gap-3 overflow-x-auto pb-2 pr-2">
                  {msg.products.map((prod) => (
                    <HostedProductCard
                      key={prod.id}
                      product={prod}
                      tokens={tokens}
                      onTrack={trackEvent}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}

          {showLeadForm && (
            <form
              onSubmit={handleLeadSubmit}
              className="rg-rise p-4 space-y-2.5"
              style={{
                backgroundColor: tokens.cardBg,
                border: `1px solid ${tokens.cardBorder}`,
                borderRadius: tokens.cardRadius,
              }}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold" style={{ color: tokens.textPrimary }}>
                  Fill form to get updates
                </h2>
                <button
                  type="button"
                  onClick={() => setShowLeadForm(false)}
                  aria-label="Close form"
                  className="p-1 rounded-md cursor-pointer"
                  style={{ color: tokens.textMuted }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {leadFeedback && (
                <div
                  className={`p-2.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border ${
                    leadFeedback.type === 'success'
                      ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                      : 'bg-red-50 border-red-200 text-red-600'
                  }`}
                >
                  {leadFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{leadFeedback.text}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={leadName}
                  onChange={(e) => setLeadName(e.target.value)}
                  placeholder="Your name"
                  style={{
                    backgroundColor: tokens.mutedBg,
                    borderColor: tokens.cardBorder,
                    color: tokens.textPrimary,
                    borderRadius: Math.min(tokens.btnRadius, 10),
                  }}
                  className="px-3 py-2 border text-xs focus:outline-none"
                />
                <input
                  type="email"
                  value={leadEmail}
                  onChange={(e) => setLeadEmail(e.target.value)}
                  placeholder="Email address"
                  style={{
                    backgroundColor: tokens.mutedBg,
                    borderColor: tokens.cardBorder,
                    color: tokens.textPrimary,
                    borderRadius: Math.min(tokens.btnRadius, 10),
                  }}
                  className="px-3 py-2 border text-xs focus:outline-none"
                />
              </div>
              <input
                type="text"
                value={leadPhone}
                onChange={(e) => setLeadPhone(e.target.value)}
                placeholder="Phone / WhatsApp (optional)"
                style={{
                  backgroundColor: tokens.mutedBg,
                  borderColor: tokens.cardBorder,
                  color: tokens.textPrimary,
                  borderRadius: Math.min(tokens.btnRadius, 10),
                }}
                className="w-full px-3 py-2 border text-xs focus:outline-none"
              />
              <input
                type="text"
                value={leadNote}
                onChange={(e) => setLeadNote(e.target.value)}
                placeholder="How can we help? (optional)"
                style={{
                  backgroundColor: tokens.mutedBg,
                  borderColor: tokens.cardBorder,
                  color: tokens.textPrimary,
                  borderRadius: Math.min(tokens.btnRadius, 10),
                }}
                className="w-full px-3 py-2 border text-xs focus:outline-none"
              />
              <button
                type="submit"
                disabled={leadBusy}
                style={{
                  backgroundColor: tokens.primary,
                  color: tokens.onPrimary,
                  borderRadius: tokens.btnRadius,
                }}
                className="w-full py-2 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {leadBusy ? 'Submitting...' : 'Submit'}
              </button>
            </form>
          )}

          <div ref={endRef} />
        </main>

        {/* Composer */}
        <footer
          className="relative px-4 pt-3 pb-3 shrink-0"
          style={{
            backgroundColor: tokens.shellBg,
            borderTop: isConcierge ? 'none' : `1px solid ${tokens.cardBorder}`,
          }}
        >
          {showScrollBottom && (
            <button
              type="button"
              onClick={scrollToBottom}
              aria-label="Scroll to latest message"
              style={{
                backgroundColor: tokens.cardBg,
                color: tokens.textPrimary,
                borderColor: tokens.cardBorder,
              }}
              className="absolute -top-11 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 px-3 py-1.5 rounded-full border shadow-md text-[11px] font-semibold cursor-pointer hover:opacity-90 transition"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              Latest
            </button>
          )}
          {isConcierge ? (
            <form
              onSubmit={handleSend}
              className="flex items-center gap-2 px-3 py-1.5 transition"
              style={{
                backgroundColor: tokens.isDark ? '#162033' : '#FFFFFF',
                border: `1.5px solid ${tokens.conciergeBorder}`,
                borderRadius: '4px',
              }}
            >
              <textarea
                ref={textareaRef}
                rows={1}
                disabled={termsPending}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 112)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!isSending && !termsPending && input.trim()) {
                      handleSend();
                    }
                  }
                }}
                placeholder={
                  termsPending
                    ? 'Please accept Terms of Use to continue...'
                    : theme.starter_prompts[0]
                    ? `Try '${theme.starter_prompts[0].slice(0, 28)}'`
                    : 'Type a message...'
                }
                style={{ color: tokens.textPrimary }}
                className="flex-1 bg-transparent py-1.5 text-sm focus:outline-none resize-none leading-snug max-h-28 overflow-y-auto disabled:opacity-60"
              />
              {isSending ? (
                <button
                  type="button"
                  onClick={handleStopGenerating}
                  aria-label="Stop generating"
                  style={{ color: tokens.conciergeTint }}
                  className="w-8 h-8 rounded-[4px] inline-flex items-center justify-center transition cursor-pointer hover:opacity-80 shrink-0"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={termsPending || !input.trim()}
                  aria-label="Send message"
                  style={{ color: tokens.conciergeTint }}
                  className="w-8 h-8 rounded-[4px] inline-flex items-center justify-center transition cursor-pointer disabled:opacity-35 hover:opacity-80 shrink-0"
                >
                  <Send className="w-4 h-4 fill-current" />
                </button>
              )}
            </form>
          ) : (
            <form onSubmit={handleSend} className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={1}
                disabled={termsPending}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 112)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!isSending && !termsPending && input.trim()) {
                      handleSend();
                    }
                  }
                }}
                placeholder={
                  termsPending ? 'Please accept Terms of Use to continue...' : 'Ask anything... (Shift+Enter for new line)'
                }
                style={{
                  backgroundColor: tokens.mutedBg,
                  borderColor: tokens.cardBorder,
                  color: tokens.textPrimary,
                  borderRadius: Math.min(tokens.inputRadius, 22),
                }}
                className="flex-1 px-4 py-2.5 border text-sm focus:outline-none transition resize-none leading-snug max-h-28 overflow-y-auto disabled:opacity-60"
              />
              {isSending ? (
                <button
                  type="button"
                  onClick={handleStopGenerating}
                  aria-label="Stop generating"
                  style={{
                    backgroundColor: tokens.primary,
                    color: tokens.onPrimary,
                    borderRadius: tokens.inputRadius,
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold transition cursor-pointer shadow-xs hover:opacity-90 shrink-0"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span className="hidden sm:inline">Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={termsPending || !input.trim()}
                  aria-label="Send message"
                  style={{
                    backgroundColor: tokens.accent,
                    color: tokens.onAccent,
                    borderRadius: tokens.inputRadius,
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-4 sm:px-5 py-2.5 text-sm font-semibold transition cursor-pointer disabled:opacity-45 shadow-xs hover:opacity-90 shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              )}
            </form>
          )}

          {(config?.show_branding || theme.show_ai_disclaimer || safeTermsUrl) && (
            <div
              className={`pt-2.5 flex flex-col items-center justify-center gap-0.5 text-[10.5px] ${
                isConcierge ? 'leading-snug' : ''
              }`}
              style={{ color: tokens.textMuted }}
            >
              {theme.show_ai_disclaimer && (
                <span>
                  {isConcierge
                    ? 'This is an AI-powered assistant'
                    : `${config?.agent_name || 'AI'} can make mistakes`}
                </span>
              )}
              {(safeTermsUrl || config?.show_branding) && (
                <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
                  {safeTermsUrl && (
                    <a
                      href={safeTermsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline transition hover:opacity-90"
                      style={{ color: tokens.textMuted }}
                    >
                      Terms
                    </a>
                  )}
                  {safeTermsUrl && config?.show_branding && (
                    <span aria-hidden="true" className="opacity-50">|</span>
                  )}
                  {config?.show_branding && (
                    <a
                      href="https://ragentric.com/?ref=hosted-chat"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 transition hover:opacity-90"
                      style={{ color: tokens.textMuted }}
                    >
                      <RagentricMark
                        className="w-3 h-3"
                        stroke={tokens.isDark ? '#CBD5E1' : '#15112B'}
                        dot={tokens.accent}
                      />
                      <span>Powered by Ragentric</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </footer>
      </div>
    </div>
  );
};
