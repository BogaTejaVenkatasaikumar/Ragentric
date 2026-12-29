import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import './LandingPage.css';

type HeroDocKey = 'pricing' | 'catalog' | 'policy';
type HeroRoleKey = 'sales' | 'support';
type PersonaKey = 'sales' | 'support' | 'concierge' | 'policy';
type StudioTabKey = 'instagram' | 'website' | 'api';

interface KnowledgeFact {
  title: string;
  fact: string;
}

interface VerifiedAnswer {
  reply: string;
  source_document: string;
  page_number: number;
  excerpt: string;
  verified: boolean;
}

interface WaMessage {
  id: string;
  sender: 'customer' | 'agent' | 'system';
  text: string;
  time?: string;
  source?: string;
  page?: number;
  verified?: boolean;
}

interface WebMessage {
  id: string;
  sender: 'customer' | 'agent';
  text: string;
  citationLabel?: string;
  excerpt?: string;
  expanded?: boolean;
}

const HERO_BRIDGE_DATA: Record<
  HeroDocKey,
  {
    question: string;
    sales: React.ReactNode;
    support: React.ReactNode;
    citation: string;
    excerpt: string;
  }
> = {
  pricing: {
    question: '"What are your subscription tiers and team discounts?"',
    sales: (
      <>
        We offer <strong>Starter</strong> at $0/mo (up to 3 agents) and <strong>Business Pro</strong> at $29/mo (up to 25 agents with Instagram DM &amp; API access). Teams of 10+ seats receive an automatic 15% volume discount.
      </>
    ),
    support: (
      <>
        Your workspace can start on <strong>Starter</strong> ($0/mo for 3 agents) and upgrade anytime to <strong>Business Pro</strong> ($29/mo for 25 agents). Teams of 10 or more seats automatically receive 15% off.
      </>
    ),
    citation: 'Pricing_2026.pdf • Page 4',
    excerpt:
      '"Section 3.2 — Commercial Plans: Starter ($0/mo, 3 agents) and Business Pro ($29/mo, 25 agents, Instagram DM & API enabled). Organizations onboarding 10 or more seats receive a 15% volume discount."',
  },
  catalog: {
    question: '"Does the Pro Series X200 include a commercial warranty?"',
    sales: (
      <>
        Yes! The <strong>Pro Series X200</strong> includes a full 3-year commercial replacement warranty and qualifies for same-day dispatch when ordered before 3:00 PM.
      </>
    ),
    support: (
      <>
        The <strong>Pro Series X200</strong> is covered by our 3-year commercial replacement warranty, with 24-hour replacement dispatch for active business accounts.
      </>
    ),
    citation: 'Product_Catalog.pdf • Page 14',
    excerpt:
      '"Page 14 — Pro Series X200 Specifications: Covered by a 3-year commercial replacement warranty. Orders confirmed prior to 3:00 PM ship same business day."',
  },
  policy: {
    question: '"What is your return window and customer support schedule?"',
    sales: (
      <>
        Every order is backed by our <strong>30-day return window</strong> with prepaid return labels. Our specialist team is available Monday–Saturday, 9:00 AM to 8:00 PM.
      </>
    ),
    support: (
      <>
        You can return any item within <strong>30 days of delivery</strong> using a prepaid pickup label. Live support operates Monday–Saturday, 9:00 AM to 8:00 PM.
      </>
    ),
    citation: 'Return_Policy.pdf • Page 2',
    excerpt:
      '"Page 2 — Returns & Hours: Items may be returned within 30 days of delivery with prepaid pickup labels. Customer support operates Mon–Sat, 9:00 AM – 8:00 PM."',
  },
};

const PERSONA_META: Record<
  PersonaKey,
  { label: string; desc: string; prefix: string }
> = {
  sales: {
    label: 'Sales & Pricing Advisor',
    desc: 'Clear, consultative answers highlighting plan tiers, volume discounts, and fast onboarding steps.',
    prefix: '',
  },
  support: {
    label: 'Customer Support Agent',
    desc: 'Warm, reassuring replies focused on policies, return windows, and clear step-by-step guidance.',
    prefix: 'Happy to help! ',
  },
  concierge: {
    label: 'Product Concierge',
    desc: 'Detail-oriented recommendations comparing product models, specs, and warranty coverage.',
    prefix: 'Here are the exact product details: ',
  },
  policy: {
    label: 'Policy & Returns Desk',
    desc: 'Direct, transparent answers citing official store terms, delivery windows, and return steps.',
    prefix: 'Per our official store policy: ',
  },
};

const RagentricLogoSvg: React.FC<{ className?: string }> = ({ className = 'h-7 w-auto' }) => (
  <svg className={className} viewBox="0 0 236 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <line x1="16" y1="12" x2="16" y2="52" stroke="#11131E" strokeWidth="5.2" strokeLinecap="round" />
    <path
      d="M16 12H33C42.3888 12 50 18.7157 50 27C50 35.2843 42.3888 42 33 42H16"
      stroke="#11131E"
      strokeWidth="5.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <line x1="31" y1="42" x2="50" y2="54" stroke="#11131E" strokeWidth="5.2" strokeLinecap="round" />
    <circle cx="16" cy="12" r="5.5" fill="#11131E" />
    <circle cx="16" cy="52" r="5.5" fill="#11131E" />
    <circle cx="51" cy="54" r="6.2" fill="#FF5A36" />
    <text
      x="65"
      y="48"
      fill="#11131E"
      fontFamily="'Plus Jakarta Sans', sans-serif"
      fontWeight="800"
      fontSize="35"
      letterSpacing="-1.2"
    >
      agentric
    </text>
  </svg>
);

export const LandingPage: React.FC = () => {
  // Mobile Nav
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Toast
  const [toast, setToast] = useState<{ title: string; message: string; visible: boolean }>({
    title: 'Updated',
    message: 'Action completed.',
    visible: false,
  });
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (title: string, message: string) => {
    setToast({ title, message, visible: true });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => ({ ...prev, visible: false }));
    }, 3000);
  };

  // Hero Bridge State
  const [heroDoc, setHeroDoc] = useState<HeroDocKey>('pricing');
  const [heroRole, setHeroRole] = useState<HeroRoleKey>('sales');
  const [citationOpen, setCitationOpen] = useState(false);
  const [wirePulse, setWirePulse] = useState(false);
  const [replyAnimKey, setReplyAnimKey] = useState(0);

  const triggerHeroUpdate = (nextDoc?: HeroDocKey, nextRole?: HeroRoleKey) => {
    if (nextDoc) setHeroDoc(nextDoc);
    if (nextRole) setHeroRole(nextRole);
    setWirePulse(true);
    setReplyAnimKey((k) => k + 1);
    window.setTimeout(() => setWirePulse(false), 450);
  };

  // Section 2 Workflow State
  const [sharedFacts, setSharedFacts] = useState<KnowledgeFact[]>([]);
  const [factInput, setFactInput] = useState('');
  const [selectedPersona, setSelectedPersona] = useState<PersonaKey>('sales');
  const [groundingMode, setGroundingMode] = useState<'approved' | 'offtopic'>('approved');

  // Section 3 Studio State
  const [studioTab, setStudioTab] = useState<StudioTabKey>('instagram');

  // Instagram DM Simulator State
  const [igMessages, setIgMessages] = useState<WaMessage[]>([
    {
      id: 'ig-sys-1',
      sender: 'system',
      text: 'Connected Instagram Business Account • Cited Replies',
    },
    {
      id: 'ig-init-1',
      sender: 'customer',
      text: 'Hi! What are your Pro plan rates?',
      time: 'Seen',
    },
    {
      id: 'ig-init-2',
      sender: 'agent',
      text: 'Business Pro is $29/month and includes up to 25 specialist agents, automated Instagram DM replies, website chat, and full API access. Teams with 10+ seats receive a 15% discount.',
      time: '09:41',
      source: 'Pricing_2026.pdf',
      page: 4,
      verified: true,
    },
  ]);
  const [igTyping, setIgTyping] = useState(false);
  const [igInput, setIgInput] = useState('');
  const igFeedRef = useRef<HTMLDivElement | null>(null);

  // Website Widget State
  const [webMessages, setWebMessages] = useState<WebMessage[]>([
    {
      id: 'web-init-1',
      sender: 'agent',
      text: 'Hi there! Ask me anything about our products, shipping, or policies.',
      citationLabel: '✓ Approved Knowledge Active',
      excerpt: 'Catalog Overview — All answers are strictly verified against your uploaded PDFs.',
      expanded: false,
    },
  ]);
  const [webInput, setWebInput] = useState('');
  const webFeedRef = useRef<HTMLDivElement | null>(null);

  // Direct API State
  const [apiInquiry, setApiInquiry] = useState('What are your Pro plan rates?');
  const [apiSending, setApiSending] = useState(false);
  const [apiResponseJson, setApiResponseJson] = useState(
    JSON.stringify(
      {
        reply:
          'Business Pro is $29/month and includes up to 25 specialist agents, automated Instagram DM replies, website chat, and full API access. Teams with 10+ seats receive a 15% discount.',
        source_document: 'Pricing_2026.pdf',
        page_number: 4,
      },
      null,
      2
    )
  );

  // 3-Step Launch Modal State
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState<1 | 2 | 3>(1);
  const [launchDoc, setLaunchDoc] = useState('Pricing_2026.pdf');
  const [launchRole, setLaunchRole] = useState('Sales & Pricing Advisor');
  const [launchChannel, setLaunchChannel] = useState<'instagram' | 'api'>('instagram');

  // Scroll Reveal Observer & Tilt Cards
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
          }
        });
      },
      { threshold: 0.12 }
    );
    const items = document.querySelectorAll('.ragentric-landing .reveal-item');
    items.forEach((el) => observer.observe(el));

    const cards = document.querySelectorAll<HTMLElement>('.ragentric-landing .tilt-card');
    const cleanups: (() => void)[] = [];
    cards.forEach((card) => {
      const onMove = (e: MouseEvent) => {
        if (window.innerWidth < 1024) return;
        const rect = card.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        card.style.transform = `perspective(1000px) rotateX(${(-y * 3.5).toFixed(2)}deg) rotateY(${(x * 3.5).toFixed(2)}deg) translateY(-3px)`;
      };
      const onLeave = () => {
        card.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg) translateY(0px)';
      };
      card.addEventListener('mousemove', onMove);
      card.addEventListener('mouseleave', onLeave);
      cleanups.push(() => {
        card.removeEventListener('mousemove', onMove);
        card.removeEventListener('mouseleave', onLeave);
      });
    });

    return () => {
      observer.disconnect();
      cleanups.forEach((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (igFeedRef.current) {
      igFeedRef.current.scrollTop = igFeedRef.current.scrollHeight;
    }
  }, [igMessages, igTyping]);

  useEffect(() => {
    if (webFeedRef.current) {
      webFeedRef.current.scrollTop = webFeedRef.current.scrollHeight;
    }
  }, [webMessages]);

  // Unified Grounded Answer Engine
  const generateVerifiedAnswer = (inquiry: string): VerifiedAnswer => {
    const q = inquiry.toLowerCase();
    const prefix = PERSONA_META[selectedPersona]?.prefix || '';

    if (sharedFacts.length > 0) {
      const matchedCustom = sharedFacts.find((item) => {
        const titleClean = item.title.toLowerCase().replace('.pdf', '').replace('_', ' ');
        const keywords = item.fact
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length > 4);
        return q.includes(titleClean) || keywords.some((kw) => q.includes(kw));
      });

      if (matchedCustom || q.includes('custom') || q.includes('fact') || q.includes('delivery')) {
        const entry = matchedCustom || sharedFacts[sharedFacts.length - 1];
        return {
          reply: `${prefix}${entry.fact}`,
          source_document: entry.title,
          page_number: 1,
          excerpt: `Approved Entry (${entry.title}): "${entry.fact}"`,
          verified: true,
        };
      }
    }

    if (
      q.includes('price') ||
      q.includes('pricing') ||
      q.includes('pro') ||
      q.includes('plan') ||
      q.includes('rate') ||
      q.includes('discount')
    ) {
      return {
        reply: `${prefix}Business Pro is $29/month and includes up to 25 specialist agents, automated Instagram DM replies, website chat, and full API access. Teams with 10+ seats receive a 15% discount.`,
        source_document: 'Pricing_2026.pdf',
        page_number: 4,
        excerpt:
          'Section 3.2 — Commercial Plans: Starter ($0/mo, 3 agents) and Business Pro ($29/mo, 25 agents, Instagram DM & API enabled).',
        verified: true,
      };
    }

    if (q.includes('ship') || q.includes('shipping') || q.includes('delivery') || q.includes('dispatch')) {
      return {
        reply: `${prefix}Standard shipping takes 2–3 business days ($5 flat rate), and all orders above $75 qualify for complimentary express delivery. Orders placed before 3:00 PM dispatch the same day.`,
        source_document: 'Shipping_Rates.pdf',
        page_number: 1,
        excerpt:
          'Page 1 — Delivery Schedule: 2–3 business days standard ($5 flat rate); free express shipping on orders over $75.',
        verified: true,
      };
    }

    if (q.includes('warranty') || q.includes('x200') || q.includes('product') || q.includes('catalog')) {
      return {
        reply: `${prefix}The Pro Series X200 includes a full 3-year commercial replacement warranty, weather-sealed housing, and 24-hour replacement dispatch.`,
        source_document: 'Product_Catalog.pdf',
        page_number: 14,
        excerpt:
          'Page 14 — Pro Series X200 Specifications: Covered by a 3-year commercial replacement warranty.',
        verified: true,
      };
    }

    if (q.includes('return') || q.includes('refund') || q.includes('policy') || q.includes('hour')) {
      return {
        reply: `${prefix}We offer a 30-day return window with prepaid pickup labels for damaged deliveries. Customer support is available Monday–Saturday, 9:00 AM to 8:00 PM.`,
        source_document: 'Return_Policy.pdf',
        page_number: 2,
        excerpt:
          'Page 2 — Returns & Hours: Items may be returned within 30 days of delivery with prepaid pickup labels.',
        verified: true,
      };
    }

    return {
      reply:
        'I answer strictly from your approved business files (Pricing, Product Catalog, Return Policy, or custom facts added in Step 01). Try asking about Pro plan rates, shipping times, or return policies.',
      source_document: 'Approved_Knowledge_Guardrail',
      page_number: 1,
      excerpt: 'Strict Source Grounding: Questions outside approved business documents are politely declined.',
      verified: false,
    };
  };

  const addKnowledgeEntry = (title: string, factText: string) => {
    if (sharedFacts.some((item) => item.title === title && item.fact === factText)) {
      showToast('Already Added', `${title} is already synced with your agent.`);
      return;
    }
    setSharedFacts((prev) => [...prev, { title, fact: factText }]);
    showToast('Synced to Live Studio', `${title} is now active across Instagram, Web & API.`);
  };

  const handleFactSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = factInput.trim();
    if (!val) return;
    setFactInput('');
    addKnowledgeEntry('Custom_Policy_Note', val);
  };

  const sendInstagramMessage = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const msgId = `ig-u-${Date.now()}`;
    setIgMessages((prev) => [
      ...prev,
      { id: msgId, sender: 'customer', text: clean, time: 'Seen' },
    ]);
    setIgTyping(true);

    window.setTimeout(() => {
      setIgTyping(false);
      const res = generateVerifiedAnswer(clean);
      setIgMessages((prev) => [
        ...prev,
        {
          id: `ig-b-${Date.now()}`,
          sender: 'agent',
          text: res.reply,
          source: res.source_document,
          page: res.page_number,
          verified: res.verified,
        },
      ]);
    }, 540);
  };

  const sendWebMessage = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setWebMessages((prev) => [
      ...prev,
      { id: `web-u-${Date.now()}`, sender: 'customer', text: clean },
    ]);
    window.setTimeout(() => {
      const res = generateVerifiedAnswer(clean);
      setWebMessages((prev) => [
        ...prev,
        {
          id: `web-b-${Date.now()}`,
          sender: 'agent',
          text: res.reply,
          citationLabel: `✓ ${res.source_document} • Page ${res.page_number}`,
          excerpt: res.excerpt,
          expanded: false,
        },
      ]);
    }, 360);
  };

  const handleApiTest = () => {
    const inquiry = apiInquiry.trim() || 'What are your Pro plan rates?';
    setApiSending(true);
    window.setTimeout(() => {
      setApiSending(false);
      const res = generateVerifiedAnswer(inquiry);
      setApiResponseJson(
        JSON.stringify(
          {
            reply: res.reply,
            source_document: res.source_document,
            page_number: res.page_number,
          },
          null,
          2
        )
      );
      showToast('API Reply Received', `Cited from ${res.source_document} (Page ${res.page_number}).`);
    }, 340);
  };

  const copyText = (text: string, title: string, message: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(title, message);
  };

  const openLaunchModal = () => {
    setModalStep(1);
    setLaunchModalOpen(true);
  };

  const getRoleSlug = (role: string) => {
    const lower = role.toLowerCase();
    if (lower.includes('support')) return 'support';
    if (lower.includes('concierge')) return 'concierge';
    if (lower.includes('policy')) return 'policy';
    return 'sales';
  };

  const generatedSlug = getRoleSlug(launchRole);
  const generatedAgentId = `agt_${generatedSlug}_8429`;
  const generatedLink =
    launchChannel === 'instagram'
      ? `https://ig.me/m/ragentric.store`
      : `https://api.ragentric.com/v1/agents/${generatedAgentId}/reply`;

  const launchIntoStudio = () => {
    const personaKey = getRoleSlug(launchRole) as PersonaKey;
    setSelectedPersona(personaKey);
    setStudioTab(launchChannel);
    setLaunchModalOpen(false);
    document.getElementById('live-studio')?.scrollIntoView({ behavior: 'smooth' });
    showToast('Agent Launched', `${launchRole} is active in the Live Studio.`);
  };

  const activeHeroData = HERO_BRIDGE_DATA[heroDoc];
  const apiCurlSnippet = `curl -X POST https://api.ragentric.com/v1/agents/reply \\
  -H "Authorization: Bearer rg_live_98a7f2c1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "agent_id": "agt_sales_advisor",
    "channel": "api",
    "inquiry": "What are your Pro plan rates?"
  }'`;

  return (
    <div className="ragentric-landing bg-porcelain text-midnight antialiased selection:bg-[#FF5A36]/20 selection:text-midnight">
      {/* Non-blocking Notification Toast */}
      <div
        className={`pointer-events-none fixed bottom-6 right-6 z-50 transition-all duration-300 ${
          toast.visible ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0'
        }`}
      >
        <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-midnight/10 bg-white px-4 py-3 shadow-2xl">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#FF5A36]/12 text-[#FF5A36]">
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </span>
          <div>
            <p className="font-heading text-xs font-bold text-midnight">{toast.title}</p>
            <p className="text-xs text-slateInk">{toast.message}</p>
          </div>
        </div>
      </div>

      {/* FLOATING GLASSMORPHIC PILL HEADER */}
      <header className="fixed top-4 left-0 right-0 z-40 px-4 sm:px-6">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between rounded-full border border-midnight/8 bg-white/80 px-4 py-2.5 shadow-[0_8px_30px_rgba(17,19,30,0.05)] backdrop-blur-xl sm:px-6">
          <a href="/" className="group inline-flex items-center focus:outline-none" aria-label="Ragentric Home">
            <RagentricLogoSvg className="h-7 w-auto transition-transform duration-300 group-hover:scale-[1.02] sm:h-8" />
          </a>

          <nav className="hidden items-center gap-8 md:flex" aria-label="Primary Navigation">
            <a href="#workflow" className="text-sm font-medium text-slateInk transition-colors hover:text-midnight">
              Workflow
            </a>
            <a href="#agent-roles" className="text-sm font-medium text-slateInk transition-colors hover:text-midnight">
              Agent Roles
            </a>
            <a href="#live-studio" className="text-sm font-medium text-slateInk transition-colors hover:text-midnight">
              Live Studio
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              to="/login"
              className="group inline-flex items-center gap-2 rounded-full bg-midnight px-4 py-2 text-xs font-semibold text-white transition hover:bg-midnight/90 sm:px-5 sm:py-2.5 sm:text-sm"
            >
              <span>Launch Agent</span>
              <span className="text-[#FF5A36] transition-transform duration-300 group-hover:translate-x-0.5">&rarr;</span>
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Open Navigation"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-midnight/10 bg-porcelain text-midnight md:hidden"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 17h16" />
              </svg>
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="mx-auto mt-2 max-w-[1200px] rounded-3xl border border-midnight/10 bg-white/95 p-5 shadow-xl backdrop-blur-xl md:hidden">
            <div className="flex flex-col space-y-3">
              <a href="#workflow" onClick={() => setMobileMenuOpen(false)} className="text-sm font-semibold text-midnight">
                Workflow
              </a>
              <a href="#agent-roles" onClick={() => setMobileMenuOpen(false)} className="text-sm font-semibold text-midnight">
                Agent Roles
              </a>
              <a href="#live-studio" onClick={() => setMobileMenuOpen(false)} className="text-sm font-semibold text-midnight">
                Live Studio
              </a>
            </div>
          </div>
        )}
      </header>

      {/* SECTION 1: HERO & INTERACTIVE "KNOWLEDGE-TO-REPLY" LIVE BRIDGE */}
      <section className="porcelain-grid relative pt-32 pb-24 sm:pt-40 sm:pb-32">
        <div className="pointer-events-none absolute top-24 left-1/2 -z-10 h-[380px] w-[680px] -translate-x-1/2 rounded-full bg-[#FF5A36]/[0.05] blur-3xl" />

        <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="inline-flex items-center gap-2.5 rounded-full border border-midnight/10 bg-white px-4 py-1.5 shadow-2xs">
              <span className="beacon-dot h-2 w-2 rounded-full bg-[#FF5A36]" />
              <span className="font-mono text-[11px] font-medium tracking-wider text-midnight">
                INSTAGRAM DMS &bull; WEBSITE CHAT &bull; API
              </span>
            </div>

            <h1 className="mt-7 text-4xl font-extrabold tracking-[-0.03em] text-midnight sm:text-[58px] sm:leading-[1.06] lg:text-[64px]">
              Upload your knowledge.
              <br className="hidden sm:inline" /> Launch an agent that replies everywhere.
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slateInk sm:text-lg">
              Turn your PDFs, catalogs, and policies into a specialist agent that answers customer inquiries on Instagram DMs, your website, or via API—backed by exact page citations.
            </p>

            <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
              <a
                href="#live-studio"
                className="inline-flex items-center gap-2 rounded-full border border-midnight/12 bg-white px-7 py-3.5 text-sm font-semibold text-midnight transition hover:border-midnight/25 hover:bg-porcelain"
              >
                <span>Try Live Instagram Demo</span>
              </a>
            </div>
          </div>

          {/* INTERACTIVE 3-STAGE VISUAL BRIDGE */}
          <div className="mt-16 sm:mt-20">
            <div className="mb-4 flex items-center justify-center gap-2 text-xs font-medium text-slateInk">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#FF5A36]" />
              <span>Select a business file or switch specialist roles to watch the live signal path update</span>
            </div>

            <div className="grid grid-cols-1 items-center gap-5 lg:grid-cols-12 lg:gap-0">
              {/* NODE 1: YOUR KNOWLEDGE */}
              <div className="studio-card tilt-card rounded-3xl p-6 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slateInk">
                    01 &bull; Your Knowledge
                  </span>
                  <span className="rounded-full border border-midnight/8 bg-porcelain px-2.5 py-0.5 font-mono text-[11px] font-medium text-midnight">
                    Approved PDFs
                  </span>
                </div>

                <div className="mt-4 space-y-2.5" role="tablist" aria-label="Select business PDF">
                  {[
                    { key: 'pricing' as HeroDocKey, title: 'Pricing_2026.pdf', sub: 'Subscription tiers & volume rates' },
                    { key: 'catalog' as HeroDocKey, title: 'Product_Catalog.pdf', sub: 'Models, specs & 3-year warranty' },
                    { key: 'policy' as HeroDocKey, title: 'Return_Policy.pdf', sub: '30-day returns & support hours' },
                  ].map((doc) => {
                    const active = heroDoc === doc.key;
                    return (
                      <button
                        key={doc.key}
                        type="button"
                        onClick={() => triggerHeroUpdate(doc.key, undefined)}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition ${
                          active
                            ? 'border-[#FF5A36] bg-[#FF5A36]/[0.05]'
                            : 'border-midnight/8 bg-porcelain hover:border-midnight/20 hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <span
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border bg-white shadow-2xs ${
                              active ? 'border-[#FF5A36]/20 text-[#FF5A36]' : 'border-midnight/8 text-midnight'
                            }`}
                          >
                            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                              />
                            </svg>
                          </span>
                          <div>
                            <p className="font-heading text-sm font-bold text-midnight">{doc.title}</p>
                            <p className="text-xs text-slateInk">{doc.sub}</p>
                          </div>
                        </div>
                        <span className={`rounded-full ${active ? 'h-2.5 w-2.5 bg-[#FF5A36]' : 'h-2 w-2 bg-midnight/15'}`} />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* BEZIER CONNECTOR 1 */}
              <div className="hidden items-center justify-center lg:col-span-1 lg:flex" aria-hidden="true">
                <svg className="h-12 w-full overflow-visible" viewBox="0 0 72 40" fill="none">
                  <path d="M0 20 C24 6, 48 34, 72 20" stroke="rgba(17,19,30,0.12)" strokeWidth="1.5" />
                  <path
                    d="M0 20 C24 6, 48 34, 72 20"
                    stroke="#FF5A36"
                    strokeWidth={wirePulse ? '3.6' : '2.2'}
                    strokeLinecap="round"
                    className="signal-wire"
                  />
                  <circle cx="0" cy="20" r="3.5" fill="#11131E" />
                  <circle cx="72" cy="20" r="4" fill="#FF5A36" />
                </svg>
              </div>

              {/* NODE 2: SPECIALIST AGENT */}
              <div className="hero-float studio-card flex flex-col items-center rounded-3xl p-5 text-center lg:col-span-2">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-midnight/10 bg-porcelain shadow-2xs">
                  <svg className="h-8 w-8" viewBox="0 0 64 64" fill="none">
                    <line x1="18" y1="14" x2="18" y2="50" stroke="#11131E" strokeWidth="5" strokeLinecap="round" />
                    <path
                      d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18"
                      stroke="#11131E"
                      strokeWidth="5"
                      strokeLinecap="round"
                    />
                    <line x1="32" y1="43" x2="49" y2="52" stroke="#11131E" strokeWidth="5" strokeLinecap="round" />
                    <circle cx="18" cy="14" r="5" fill="#11131E" />
                    <circle cx="18" cy="50" r="5" fill="#11131E" />
                    <circle cx="50" cy="52" r="6" fill="#FF5A36" />
                  </svg>
                </div>

                <span className="mt-3 font-mono text-[10px] font-semibold uppercase tracking-wider text-slateInk">
                  02 &bull; Specialist
                </span>

                <div className="mt-2.5 flex w-full flex-col gap-1 rounded-2xl border border-midnight/6 bg-porcelain p-1">
                  <button
                    type="button"
                    onClick={() => triggerHeroUpdate(undefined, 'sales')}
                    className={`rounded-xl px-2.5 py-1.5 font-heading text-[11px] transition ${
                      heroRole === 'sales'
                        ? 'bg-white font-bold text-midnight shadow-2xs'
                        : 'font-semibold text-slateInk hover:text-midnight'
                    }`}
                  >
                    Sales Advisor
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerHeroUpdate(undefined, 'support')}
                    className={`rounded-xl px-2.5 py-1.5 font-heading text-[11px] transition ${
                      heroRole === 'support'
                        ? 'bg-white font-bold text-midnight shadow-2xs'
                        : 'font-semibold text-slateInk hover:text-midnight'
                    }`}
                  >
                    Support Specialist
                  </button>
                </div>

                <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/10 px-2.5 py-1 text-[10px] font-semibold text-[#10B981]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                  Strict Source Grounding
                </span>
              </div>

              {/* BEZIER CONNECTOR 2 */}
              <div className="hidden items-center justify-center lg:col-span-1 lg:flex" aria-hidden="true">
                <svg className="h-12 w-full overflow-visible" viewBox="0 0 72 40" fill="none">
                  <path d="M0 20 C24 34, 48 6, 72 20" stroke="rgba(17,19,30,0.12)" strokeWidth="1.5" />
                  <path
                    d="M0 20 C24 34, 48 6, 72 20"
                    stroke="#10B981"
                    strokeWidth={wirePulse ? '3.6' : '2.2'}
                    strokeLinecap="round"
                    className="signal-wire"
                  />
                  <circle cx="0" cy="20" r="3.5" fill="#11131E" />
                  <circle cx="72" cy="20" r="4" fill="#10B981" />
                </svg>
              </div>

              {/* NODE 3: VERIFIED CUSTOMER REPLY */}
              <div className="studio-card tilt-card rounded-3xl p-6 lg:col-span-4">
                <div className="flex items-center justify-between border-b border-midnight/8 pb-3">
                  <div className="flex items-center gap-2">
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-full text-white"
                      style={{
                        background:
                          'linear-gradient(135deg, #F58529 0%, #DD2A7B 50%, #8134AF 100%)',
                      }}
                    >
                      <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24">
                        <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
                        <circle cx="12" cy="12" r="4.2" />
                        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                      </svg>
                    </span>
                    <span className="font-heading text-xs font-bold text-midnight">03 &bull; Verified Customer Reply</span>
                  </div>
                  <span className="font-mono text-[11px] font-medium text-[#DD2A7B]">Instagram Live</span>
                </div>

                <div key={replyAnimKey} className="animate-reply mt-4 space-y-3">
                  <div className="flex justify-end">
                    <div className="max-w-[88%] rounded-2xl rounded-tr-xs border border-midnight/6 bg-porcelain px-3.5 py-2 text-xs font-medium text-midnight">
                      <p>{activeHeroData.question}</p>
                    </div>
                  </div>

                  <div className="rounded-2xl rounded-tl-xs border border-midnight/8 bg-white p-3.5 shadow-2xs">
                    <p className="text-xs leading-relaxed text-midnight">{activeHeroData[heroRole]}</p>

                    <div className="mt-3 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setCitationOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/[0.08] px-3 py-1 font-mono text-[11px] font-medium text-midnight transition hover:border-[#10B981]"
                      >
                        <svg className="h-3.5 w-3.5 text-[#10B981]" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                        <span>{activeHeroData.citation}</span>
                      </button>
                      <span className="text-[10px] text-slateInk">Click to inspect</span>
                    </div>

                    {citationOpen && (
                      <div className="mt-2.5 rounded-xl border border-midnight/8 bg-porcelain p-2.5 text-[11px] leading-relaxed text-slateInk">
                        {activeHeroData.excerpt}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: CLEAN 3-STEP INTERACTIVE WORKFLOW */}
      <section id="workflow" className="reveal-item border-t border-midnight/8 bg-white py-24 sm:py-32">
        <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <span className="font-mono text-xs font-semibold uppercase tracking-widest text-[#FF5A36]">
                From PDF to Live Replies
              </span>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-midnight sm:text-5xl">
                Three steps. Zero complex setup.
              </h2>
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-slateInk">
              Try each step right here—any business document or custom rule you add syncs straight into the Live Studio below.
            </p>
          </div>

          <div className="mt-14 grid grid-cols-1 gap-8 lg:grid-cols-3">
            {/* CARD 01 */}
            <div className="studio-card tilt-card flex flex-col justify-between rounded-3xl p-7">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-heading text-4xl font-extrabold tracking-tight text-midnight/15">01</span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-midnight/8 bg-porcelain px-3 py-1 font-mono text-[11px] font-medium text-midnight">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#FF5A36]" />
                    Instant Sync
                  </span>
                </div>

                <h3 className="mt-5 text-xl font-bold text-midnight">Upload Your Knowledge</h3>
                <p className="mt-2 text-sm leading-relaxed text-slateInk">
                  Click preset business files or add a custom rule below. Updating a file immediately updates every connected channel.
                </p>

                <div className="mt-5 rounded-2xl border border-dashed border-midnight/18 bg-porcelain/70 p-3.5">
                  <p className="font-mono text-[11px] font-medium text-slateInk">Click to add preset files:</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {[
                      {
                        file: 'Shipping_Rates.pdf',
                        fact: 'Standard shipping takes 2–3 business days ($5 flat rate); orders over $75 ship free.',
                      },
                      {
                        file: 'Warranty_Terms.pdf',
                        fact: 'All hardware units carry a full 3-year commercial replacement warranty with 24-hour dispatch.',
                      },
                    ].map((preset) => {
                      const added = sharedFacts.some((f) => f.title === preset.file);
                      return (
                        <button
                          key={preset.file}
                          type="button"
                          onClick={() => addKnowledgeEntry(preset.file, preset.fact)}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-midnight shadow-2xs transition hover:border-[#FF5A36] ${
                            added ? 'border-[#10B981] bg-[#10B981]/10' : 'border-midnight/10 bg-white'
                          }`}
                        >
                          <span className="text-[#FF5A36]">+</span> {preset.file}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <form onSubmit={handleFactSubmit} className="mt-4">
                  <label htmlFor="workflow-fact-input" className="block text-xs font-semibold text-midnight">
                    Or add a quick business fact:
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="workflow-fact-input"
                      type="text"
                      value={factInput}
                      onChange={(e) => setFactInput(e.target.value)}
                      placeholder="e.g., Free express delivery on orders above $75"
                      className="w-full rounded-xl border border-midnight/12 bg-porcelain px-3 py-2 text-xs text-midnight placeholder-slateInk/65 focus:border-[#FF5A36] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="shrink-0 rounded-xl bg-midnight px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-midnight/90"
                    >
                      Add to Knowledge
                    </button>
                  </div>
                </form>
              </div>

              <div className="mt-5 border-t border-midnight/8 pt-4">
                <div className="flex items-center justify-between text-[11px] text-slateInk">
                  <span>Active in Studio:</span>
                  <span className="font-mono font-semibold text-midnight">
                    {sharedFacts.length > 0 ? `${3 + sharedFacts.length} Sources Ready` : '3 Files Ready'}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {sharedFacts.map((item, idx) => (
                    <span
                      key={`${item.title}-${idx}`}
                      className="inline-flex items-center gap-1 rounded-full border border-[#FF5A36]/30 bg-[#FF5A36]/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-midnight"
                    >
                      + {item.title}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* CARD 02 */}
            <div id="agent-roles" className="studio-card tilt-card flex flex-col justify-between rounded-3xl p-7">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-heading text-4xl font-extrabold tracking-tight text-midnight/15">02</span>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/10 px-3 py-1 font-mono text-[11px] font-medium text-[#10B981]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                    Knowledge Synced
                  </span>
                </div>

                <h3 className="mt-5 text-xl font-bold text-midnight">Select Your Agent Role</h3>
                <p className="mt-2 text-sm leading-relaxed text-slateInk">
                  Choose the specialist persona that fits your team. Each role adapts its tone while staying anchored to your approved files.
                </p>

                <div className="mt-5 space-y-2" role="group" aria-label="Select Specialist Persona">
                  {(Object.keys(PERSONA_META) as PersonaKey[]).map((key) => {
                    const active = selectedPersona === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedPersona(key)}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-2.5 text-left transition ${
                          active
                            ? 'border-[#FF5A36] bg-[#FF5A36]/[0.05]'
                            : 'border-midnight/8 bg-porcelain hover:border-midnight/20 hover:bg-white'
                        }`}
                      >
                        <span className={`font-heading text-xs text-midnight ${active ? 'font-bold' : 'font-semibold'}`}>
                          {PERSONA_META[key].label}
                        </span>
                        <span className={`h-2 w-2 rounded-full ${active ? 'bg-[#FF5A36]' : 'bg-midnight/15'}`} />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5 rounded-2xl border border-midnight/8 bg-porcelain p-3.5">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slateInk">Response Style</p>
                <p className="mt-1 text-xs leading-relaxed text-midnight">{PERSONA_META[selectedPersona].desc}</p>
              </div>
            </div>

            {/* CARD 03 */}
            <div className="studio-card tilt-card flex flex-col justify-between rounded-3xl p-7">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-heading text-4xl font-extrabold tracking-tight text-midnight/15">03</span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-midnight/8 bg-porcelain px-3 py-1 font-mono text-[11px] font-medium text-midnight">
                    Zero Guesswork
                  </span>
                </div>

                <h3 className="mt-5 text-xl font-bold text-midnight">Verify Grounding Before Launch</h3>
                <p className="mt-2 text-sm leading-relaxed text-slateInk">
                  Toggle between an approved question and an off-topic question to see how Ragentric protects your brand accuracy.
                </p>

                <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-2xl border border-midnight/8 bg-porcelain p-1">
                  <button
                    type="button"
                    onClick={() => setGroundingMode('approved')}
                    className={`rounded-xl py-2 font-heading text-xs transition ${
                      groundingMode === 'approved'
                        ? 'bg-white font-bold text-midnight shadow-2xs'
                        : 'font-semibold text-slateInk hover:text-midnight'
                    }`}
                  >
                    Approved Question
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroundingMode('offtopic')}
                    className={`rounded-xl py-2 font-heading text-xs transition ${
                      groundingMode === 'offtopic'
                        ? 'bg-white font-bold text-midnight shadow-2xs'
                        : 'font-semibold text-slateInk hover:text-midnight'
                    }`}
                  >
                    Off-Topic Question
                  </button>
                </div>

                <div className="mt-4 rounded-2xl border border-midnight/8 bg-porcelain p-4">
                  <p className="text-[11px] font-semibold text-slateInk">Customer asks:</p>
                  <p className="mt-0.5 text-xs font-bold text-midnight">
                    {groundingMode === 'approved'
                      ? '"Do you offer discounts for 10+ team seats?"'
                      : '"What is the weather forecast in Tokyo tomorrow?"'}
                  </p>

                  <div className="mt-3 rounded-xl border border-midnight/8 bg-white p-3">
                    <p className="text-xs leading-relaxed text-midnight">
                      {groundingMode === 'approved'
                        ? 'Yes—organizations onboarding 10 or more seats receive an automatic 15% volume discount on Business Pro.'
                        : 'I only answer questions covered in your approved company documents—such as plans, products, shipping, and return policies.'}
                    </p>
                    <div className="mt-2.5">
                      {groundingMode === 'approved' ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/12 px-2.5 py-1 font-mono text-[11px] font-medium text-[#10B981]">
                          <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                          Pricing_2026.pdf &bull; Page 4
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF5A36]/12 px-2.5 py-1 font-mono text-[11px] font-medium text-[#FF5A36]">
                          Politely Declined &bull; Outside Approved Files
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-between border-t border-midnight/8 pt-4 text-xs">
                <span className="text-slateInk">Ready for customers?</span>
                <a href="#live-studio" className="font-semibold text-[#FF5A36] hover:underline">
                  Test in Live Studio &rarr;
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: DEEP OBSIDIAN "INTERACTIVE OMNICHANNEL STUDIO" */}
      <section id="live-studio" className="obsidian-grid relative bg-obsidian py-24 text-white sm:py-32">
        <div className="pointer-events-none absolute top-0 left-1/2 -z-0 h-[320px] w-[720px] -translate-x-1/2 rounded-full bg-[#FF5A36]/[0.07] blur-3xl" />

        <div className="relative z-10 mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.05] px-3.5 py-1 font-mono text-[11px] font-medium tracking-wider text-white/80">
              <span className="h-2 w-2 rounded-full bg-[#FF5A36]" />
              INTERACTIVE OMNICHANNEL STUDIO
            </span>
            <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
              One verified brain. Three ways to deploy.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-white/65 sm:text-base">
              Switch channels below to see how your selected specialist replies with exact page citations across Instagram DMs, your website, and your API.
            </p>

            <div
              className="mt-8 inline-flex flex-wrap justify-center gap-1 rounded-full border border-white/12 bg-white/[0.05] p-1.5"
              role="tablist"
              aria-label="Deployment Channels"
            >
              {[
                { key: 'instagram' as StudioTabKey, label: 'Instagram DMs' },
                { key: 'website' as StudioTabKey, label: 'Website Chat Widget' },
                { key: 'api' as StudioTabKey, label: 'Direct API' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setStudioTab(t.key)}
                  className={`rounded-full px-5 py-2 font-heading text-xs transition sm:text-sm ${
                    studioTab === t.key
                      ? 'bg-[#FF5A36] font-bold text-white shadow-md'
                      : 'font-semibold text-white/70 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* TAB 1: INSTAGRAM DM SIMULATOR */}
          {studioTab === 'instagram' && (
            <div className="mt-12 grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
              <div className="obsidian-panel rounded-3xl p-6 sm:p-7 lg:col-span-5">
                <div className="flex items-center justify-between border-b border-white/10 pb-4">
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-wider text-white/55">Active Agent Profile</p>
                    <p className="mt-0.5 font-heading text-base font-bold text-white">
                      {PERSONA_META[selectedPersona].label}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/15 px-3 py-1 font-mono text-[11px] font-medium text-[#10B981]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                    Connected
                  </span>
                </div>

                <div className="mt-5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-white/55">Approved Knowledge Sources</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {['Pricing_2026.pdf', 'Product_Catalog.pdf', 'Return_Policy.pdf'].map((src) => (
                      <span
                        key={src}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white/90"
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                        {src}
                      </span>
                    ))}
                    {sharedFacts.map((item, idx) => (
                      <span
                        key={`${item.title}-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF5A36]/40 bg-[#FF5A36]/15 px-3 py-1.5 text-xs font-medium text-white"
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-[#FF5A36]" />
                        {item.title}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-6">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-white/55">One-Click Customer Inquiries</p>
                  <div className="mt-3 space-y-2">
                    {[
                      'What are your Pro plan rates?',
                      'How long does shipping take?',
                      'What is your return policy?',
                    ].map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => sendInstagramMessage(q)}
                        className="flex w-full items-center justify-between rounded-2xl border border-white/12 bg-white/[0.04] px-4 py-3 text-left text-xs font-medium text-white transition hover:border-[#FF5A36] hover:bg-white/[0.08]"
                      >
                        <span>"{q}"</span>
                        <span className="text-[#FF5A36]">&rarr;</span>
                      </button>
                    ))}
                    {sharedFacts.map((item, idx) => {
                      const shortQuery = item.title.endsWith('.pdf')
                        ? `What does ${item.title.replace('.pdf', '').replace('_', ' ')} cover?`
                        : `Tell me about: ${item.fact.slice(0, 42)}${item.fact.length > 42 ? '...' : ''}`;
                      return (
                        <button
                          key={`dyn-${idx}`}
                          type="button"
                          onClick={() => sendInstagramMessage(shortQuery)}
                          className="flex w-full items-center justify-between rounded-2xl border border-[#FF5A36]/45 bg-[#FF5A36]/15 px-4 py-3 text-left text-xs font-medium text-white transition hover:bg-[#FF5A36]/25"
                        >
                          <span>"{shortQuery}"</span>
                          <span className="text-[#FF5A36]">&rarr;</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <p className="mt-5 text-xs leading-relaxed text-white/50">
                  Tip: Add a custom business fact in Step 01 above and a one-click inquiry button will appear right here automatically.
                </p>
              </div>

              {/* Instagram DM Smartphone Frame */}
              <div className="flex justify-center lg:col-span-7">
                <div className="w-full max-w-[440px] rounded-[2.6rem] border-[6px] border-white/15 bg-[#12151E] p-2.5 shadow-[0_30px_90px_rgba(0,0,0,0.65)]">
                  <div className="overflow-hidden rounded-[2.1rem] bg-white text-midnight">
                    <div className="flex items-center justify-between bg-white px-5 pt-2.5 pb-1 text-[11px] font-semibold text-midnight">
                      <span>9:41</span>
                      <span className="h-3.5 w-20 rounded-full bg-midnight/90" />
                      <span>5G &bull; 100%</span>
                    </div>

                    <div className="flex items-center justify-between border-b border-midnight/8 bg-white px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div
                          className="rounded-full p-[2px]"
                          style={{
                            background:
                              'linear-gradient(135deg, #F58529 0%, #DD2A7B 50%, #8134AF 100%)',
                          }}
                        >
                          <div className="flex h-9 w-9 items-center justify-center rounded-full border-2 border-white bg-midnight font-heading text-xs font-extrabold text-white">
                            R<span className="text-[#FF5A36]">.</span>
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-heading text-sm font-bold text-midnight">ragentric_store</span>
                            <svg className="h-4 w-4 text-[#0095F6]" fill="currentColor" viewBox="0 0 24 24" aria-label="Verified Account">
                              <path d="M12 2L14.8 4.4L18.5 4.1L19.6 7.6L22.6 9.8L21.5 13.3L22.6 16.8L19.6 19L18.5 22.5L14.8 22.2L12 24.6L9.2 22.2L5.5 22.5L4.4 19L1.4 16.8L2.5 13.3L1.4 9.8L4.4 7.6L5.5 4.1L9.2 4.4L12 2ZM10.5 16.5L17 10L15.6 8.6L10.5 13.7L8.4 11.6L7 13L10.5 16.5Z" />
                            </svg>
                          </div>
                          <p className="text-[11px] text-slateInk">{igTyping ? 'typing...' : 'Business chat'}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setIgMessages([
                            {
                              id: `ig-clr-${Date.now()}`,
                              sender: 'system',
                              text: 'Chat cleared. Ask any question from your approved knowledge.',
                            },
                          ])
                        }
                        className="rounded-full border border-midnight/10 bg-porcelain px-3 py-1 text-[11px] font-medium text-midnight transition hover:bg-midnight/5"
                      >
                        Clear
                      </button>
                    </div>

                    <div ref={igFeedRef} className="h-[340px] space-y-3 overflow-y-auto bg-white p-4">
                      {igMessages.map((msg) => {
                        if (msg.sender === 'system') {
                          return (
                            <div
                              key={msg.id}
                              className="mx-auto w-fit rounded-full bg-porcelain px-3 py-1 text-[10px] font-medium text-slateInk"
                            >
                              {msg.text}
                            </div>
                          );
                        }
                        if (msg.sender === 'customer') {
                          return (
                            <div key={msg.id} className="animate-reply flex flex-col items-end">
                              <div
                                className="max-w-[82%] rounded-[20px] rounded-br-md px-3.5 py-2.5 text-xs leading-relaxed text-white shadow-xs"
                                style={{
                                  background:
                                    'linear-gradient(135deg, #6366F1 0%, #A855F7 55%, #EC4899 100%)',
                                }}
                              >
                                <p>{msg.text}</p>
                              </div>
                              {msg.time && (
                                <span className="mt-1 pr-1 text-[10px] text-slateInk/70">{msg.time}</span>
                              )}
                            </div>
                          );
                        }
                        return (
                          <div key={msg.id} className="animate-reply flex items-end gap-2 justify-start">
                            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-midnight font-heading text-[10px] font-extrabold text-white">
                              R<span className="text-[#FF5A36]">.</span>
                            </div>
                            <div className="max-w-[82%] rounded-[20px] rounded-bl-md bg-[#F1F2F6] px-3.5 py-2.5 text-xs leading-relaxed text-midnight">
                              <p>{msg.text}</p>
                              {msg.source && (
                                <div
                                  className={`mt-2 flex items-center gap-1.5 border-t border-midnight/8 pt-1.5 font-mono text-[10px] font-medium ${
                                    msg.verified ? 'text-[#10B981]' : 'text-[#FF5A36]'
                                  }`}
                                >
                                  <span>
                                    {msg.verified
                                      ? `✓ Verified: ${msg.source} • Page ${msg.page}`
                                      : `• ${msg.source}`}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {igTyping && (
                        <div className="flex items-end gap-2 justify-start">
                          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-midnight font-heading text-[10px] font-extrabold text-white">
                            R<span className="text-[#FF5A36]">.</span>
                          </div>
                          <div className="inline-flex items-center gap-1.5 rounded-[20px] rounded-bl-md bg-[#F1F2F6] px-4 py-3">
                            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slateInk" />
                            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slateInk" />
                            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slateInk" />
                          </div>
                        </div>
                      )}
                    </div>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = igInput;
                        setIgInput('');
                        sendInstagramMessage(v);
                      }}
                      className="flex items-center gap-2 border-t border-midnight/8 bg-white p-3"
                    >
                      <div className="flex flex-1 items-center rounded-full border border-midnight/12 bg-porcelain/70 px-4 py-1.5">
                        <input
                          type="text"
                          value={igInput}
                          onChange={(e) => setIgInput(e.target.value)}
                          placeholder="Message ragentric_store..."
                          className="w-full bg-transparent py-1 text-xs text-midnight placeholder-slateInk focus:outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        aria-label="Send Instagram Message"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition hover:opacity-90"
                        style={{
                          background:
                            'linear-gradient(135deg, #6366F1 0%, #DD2A7B 100%)',
                        }}
                      >
                        <svg className="h-4 w-4 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24">
                          <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                        </svg>
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: WEBSITE CHAT WIDGET PREVIEW */}
          {studioTab === 'website' && (
            <div className="mt-12">
              <div className="overflow-hidden rounded-3xl border border-white/15 bg-white text-midnight shadow-2xl">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-midnight/10 bg-porcelain px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 rounded-full bg-[#FF5A36]/75" />
                    <span className="h-3 w-3 rounded-full bg-amber-400/75" />
                    <span className="h-3 w-3 rounded-full bg-[#10B981]/75" />
                    <div className="ml-3 flex items-center gap-2 rounded-full border border-midnight/10 bg-white px-4 py-1 font-mono text-xs text-midnight">
                      <svg className="h-3.5 w-3.5 text-[#10B981]" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                        />
                      </svg>
                      <span>https://yourbrand.com</span>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/12 px-3 py-1 font-mono text-xs font-medium text-[#10B981]">
                    Verified Domain: yourbrand.com
                  </span>
                </div>

                <div className="relative grid min-h-[440px] grid-cols-1 gap-8 bg-porcelain/60 p-6 sm:p-10 lg:grid-cols-12">
                  <div className="flex flex-col justify-center lg:col-span-6">
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slateInk">
                      Your Storefront Experience
                    </span>
                    <h3 className="mt-2 text-2xl font-extrabold text-midnight sm:text-3xl">
                      Embedded right on your website with one script line.
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-slateInk">
                      Visitors get instant, accurate answers without leaving your page. Every response links directly to the source page in your approved documents.
                    </p>

                    <div className="mt-6 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => sendWebMessage('What warranty comes with the Pro Series X200?')}
                        className="rounded-full border border-midnight/12 bg-white px-4 py-2 text-xs font-semibold text-midnight shadow-2xs transition hover:border-[#FF5A36]"
                      >
                        Ask: "Pro Series X200 warranty?"
                      </button>
                      <button
                        type="button"
                        onClick={() => sendWebMessage('What is your return policy?')}
                        className="rounded-full border border-midnight/12 bg-white px-4 py-2 text-xs font-semibold text-midnight shadow-2xs transition hover:border-[#FF5A36]"
                      >
                        Ask: "Return policy?"
                      </button>
                    </div>
                  </div>

                  <div className="flex items-end justify-end lg:col-span-6">
                    <div className="w-full max-w-[390px] overflow-hidden rounded-3xl border border-midnight/12 bg-white shadow-2xl">
                      <div className="flex items-center justify-between bg-[#FF5A36] px-5 py-4 text-white">
                        <div className="flex items-center gap-3">
                          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white font-heading text-sm font-extrabold text-midnight">
                            R<span className="text-[#FF5A36]">.</span>
                          </div>
                          <div>
                            <p className="font-heading text-sm font-bold">YourBrand Assistant</p>
                            <p className="text-[11px] text-white/85">Verified Domain &bull; Instant Replies</p>
                          </div>
                        </div>
                        <span className="h-2.5 w-2.5 rounded-full bg-white" />
                      </div>

                      <div ref={webFeedRef} className="h-[240px] space-y-3 overflow-y-auto bg-porcelain/60 p-4">
                        {webMessages.map((m) =>
                          m.sender === 'customer' ? (
                            <div key={m.id} className="animate-reply flex justify-end">
                              <div className="max-w-[82%] rounded-2xl rounded-tr-xs bg-midnight px-3.5 py-2 text-xs text-white">
                                {m.text}
                              </div>
                            </div>
                          ) : (
                            <div key={m.id} className="animate-reply flex justify-start">
                              <div className="max-w-[88%] rounded-2xl rounded-tl-xs border border-midnight/8 bg-white p-3 text-xs leading-relaxed text-midnight shadow-2xs">
                                <p>{m.text}</p>
                                {m.citationLabel && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setWebMessages((prev) =>
                                        prev.map((item) =>
                                          item.id === m.id ? { ...item, expanded: !item.expanded } : item
                                        )
                                      )
                                    }
                                    className="mt-2 inline-flex items-center gap-1 rounded-full bg-[#10B981]/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#10B981]"
                                  >
                                    {m.citationLabel}
                                  </button>
                                )}
                                {m.expanded && m.excerpt && (
                                  <p className="mt-1.5 rounded-lg bg-porcelain p-2 text-[11px] text-slateInk">
                                    {m.excerpt}
                                  </p>
                                )}
                              </div>
                            </div>
                          )
                        )}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const v = webInput;
                          setWebInput('');
                          sendWebMessage(v);
                        }}
                        className="flex items-center gap-2 border-t border-midnight/8 bg-white p-3"
                      >
                        <input
                          type="text"
                          value={webInput}
                          onChange={(e) => setWebInput(e.target.value)}
                          placeholder="Ask a question..."
                          className="w-full rounded-full border border-midnight/12 bg-porcelain px-3.5 py-2 text-xs text-midnight placeholder-slateInk focus:border-[#FF5A36] focus:bg-white focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="shrink-0 rounded-full bg-midnight px-4 py-2 text-xs font-semibold text-white transition hover:bg-midnight/90"
                        >
                          Send
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: DIRECT API INTEGRATION */}
          {studioTab === 'api' && (
            <div className="mt-12">
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
                <div className="obsidian-panel flex flex-col justify-between rounded-3xl p-6 sm:p-8 lg:col-span-6">
                  <div>
                    <div className="flex items-center justify-between border-b border-white/10 pb-4">
                      <div className="flex items-center gap-2.5 font-mono text-xs">
                        <span className="rounded-md bg-[#FF5A36] px-2 py-0.5 font-bold text-white">POST</span>
                        <span className="text-white/90">https://api.ragentric.com/v1/agents/reply</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => copyText(apiCurlSnippet, 'Snippet Copied', 'Ready to paste into your terminal or app.')}
                        className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-xs font-medium text-white/80 transition hover:border-white/35 hover:text-white"
                      >
                        Copy
                      </button>
                    </div>

                    <pre className="mt-5 overflow-x-auto rounded-2xl border border-white/10 bg-black/40 p-4 font-mono text-xs leading-relaxed text-white/90">
                      {apiCurlSnippet}
                    </pre>
                  </div>

                  <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
                    <input
                      type="text"
                      value={apiInquiry}
                      onChange={(e) => setApiInquiry(e.target.value)}
                      className="w-full rounded-full border border-white/15 bg-white/[0.06] px-4 py-2.5 text-xs text-white placeholder-white/45 focus:border-[#FF5A36] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleApiTest}
                      className="shrink-0 rounded-full bg-[#FF5A36] px-6 py-2.5 font-heading text-xs font-bold text-white shadow-lg shadow-[#FF5A36]/25 transition hover:bg-[#ff6c4c]"
                    >
                      Send Test Inquiry
                    </button>
                  </div>
                </div>

                <div className="obsidian-panel flex flex-col justify-between rounded-3xl p-6 sm:p-8 lg:col-span-6">
                  <div>
                    <div className="flex items-center justify-between border-b border-white/10 pb-4">
                      <span className="font-mono text-xs uppercase tracking-wider text-white/60">Verified JSON Response</span>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/15 px-3 py-1 font-mono text-xs font-medium text-[#10B981]">
                        <span className={`h-1.5 w-1.5 rounded-full ${apiSending ? 'bg-[#FF5A36]' : 'bg-[#10B981]'}`} />
                        {apiSending ? 'Sending...' : '200 OK • Verified'}
                      </span>
                    </div>

                    <pre className="mt-5 overflow-x-auto rounded-2xl border border-white/10 bg-black/40 p-4 font-mono text-xs leading-relaxed text-emerald-300">
                      {apiResponseJson}
                    </pre>
                  </div>

                  <p className="mt-5 text-xs leading-relaxed text-white/55">
                    Connect verified answers directly inside your mobile app, customer portal, or internal support tools with a single request.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 4: EXECUTIVE LAUNCH BANNER & CLEAN FOOTER */}
      <section className="reveal-item bg-porcelain py-24 sm:py-32">
        <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
          <div className="relative overflow-hidden rounded-[2.25rem] bg-obsidian px-6 py-14 text-white shadow-2xl sm:px-14 sm:py-20">
            <div className="pointer-events-none absolute -right-24 -bottom-24 h-80 w-80 rounded-full bg-[#FF5A36]/20 blur-3xl" />

            <div className="relative z-10 flex flex-col justify-between gap-10 lg:flex-row lg:items-center">
              <div className="max-w-2xl">
                <h2 className="text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
                  Ready to automate your customer inquiries?
                </h2>

                <ul className="mt-7 space-y-3.5 text-sm text-white/85 sm:text-base">
                  {[
                    'No guesswork — strictly cited from your files',
                    'Connect Instagram DMs in one click',
                    'Update any PDF to refresh replies instantly',
                  ].map((item) => (
                    <li key={item} className="flex items-center gap-3">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 text-[#10B981]">
                        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="shrink-0">
                <button
                  type="button"
                  onClick={openLaunchModal}
                  className="group inline-flex items-center gap-3 rounded-full bg-[#FF5A36] px-8 py-4 font-heading text-sm font-bold text-white shadow-xl shadow-[#FF5A36]/25 transition hover:bg-[#ff6b4a] sm:text-base"
                >
                  <span>Create Your Agent</span>
                  <span className="transition-transform duration-300 group-hover:translate-x-1">&rarr;</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="relative overflow-hidden bg-[#050608] pt-16 text-white sm:pt-24">
        <div className="relative z-10 mx-auto max-w-[1200px] px-6 lg:px-8">
          <p className="max-w-md text-sm leading-relaxed text-white/55 sm:text-base">
            Deploy verified AI agents that answer strictly from your business knowledge.
          </p>

          <div className="mt-12 grid grid-cols-2 gap-x-8 gap-y-12 md:grid-cols-4">
            <div>
              <h4 className="font-heading text-xs font-semibold uppercase tracking-[0.16em] text-[#FF5A36]">
                Product
              </h4>
              <ul className="mt-5 space-y-3.5 text-sm font-medium text-white/85 sm:text-base">
                <li>
                  <a href="#workflow" className="transition-colors hover:text-white">
                    Workflow
                  </a>
                </li>
                <li>
                  <a href="#agent-roles" className="transition-colors hover:text-white">
                    Agent Roles
                  </a>
                </li>
                <li>
                  <a href="#live-studio" className="transition-colors hover:text-white">
                    Live Studio
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="font-heading text-xs font-semibold uppercase tracking-[0.16em] text-[#FF5A36]">
                Company
              </h4>
              <ul className="mt-5 space-y-3.5 text-sm font-medium text-white/85 sm:text-base">
                <li>
                  <Link to="/signup" className="transition-colors hover:text-white">
                    Get Started
                  </Link>
                </li>
                <li>
                  <a href="mailto:tejachintu05@gmail.com" className="transition-colors hover:text-white">
                    Contact
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="font-heading text-xs font-semibold uppercase tracking-[0.16em] text-[#FF5A36]">
                Support
              </h4>
              <ul className="mt-5 space-y-3.5 text-sm font-medium text-white/85 sm:text-base">
                <li>
                  <button
                    type="button"
                    onClick={openLaunchModal}
                    className="text-left transition-colors hover:text-white"
                  >
                    Launch Agent
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="font-heading text-xs font-semibold uppercase tracking-[0.16em] text-[#FF5A36]">
                Social
              </h4>
              <div className="mt-5 flex items-center gap-4 text-white/85">
                <a
                  href="#workflow"
                  aria-label="Instagram"
                  className="transition-colors hover:text-[#FF5A36]"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
                    <circle cx="12" cy="12" r="4.2" />
                    <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                  </svg>
                </a>
                <a
                  href="#agent-roles"
                  aria-label="LinkedIn"
                  className="transition-colors hover:text-[#FF5A36]"
                >
                  <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77Z" />
                  </svg>
                </a>
                <a
                  href="#live-studio"
                  aria-label="Website"
                  className="transition-colors hover:text-[#FF5A36]"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="9.5" />
                    <path d="M2.8 12h18.4M12 2.5a14.5 14.5 0 0 1 0 19M12 2.5a14.5 14.5 0 0 0 0 19" />
                  </svg>
                </a>
                <a
                  href="mailto:tejachintu05@gmail.com"
                  aria-label="Email"
                  className="transition-colors hover:text-[#FF5A36]"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                    <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="m4 6.5 8 6 8-6" />
                  </svg>
                </a>
              </div>
            </div>
          </div>

          <div className="mt-14 border-t border-white/15 pt-8 sm:mt-16">
            <p className="text-xs text-white/55 sm:text-sm">
              &copy; {new Date().getFullYear()} Ragentric. All rights reserved.
            </p>
            <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.2em] text-white/45 sm:text-xs">
              BUILT FOR VERIFIED BUSINESS REPLIES.
            </p>
          </div>
        </div>

        {/* Oversized glowing bottom wordmark */}
        <div className="relative mt-6 flex select-none justify-center overflow-hidden pt-2 sm:mt-10">
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#FF5A36]/45 via-[#FF5A36]/15 to-transparent blur-2xl sm:h-36" />
          <div
            aria-hidden="true"
            className="relative -mb-[0.14em] w-full text-center font-heading text-[18.5vw] font-extrabold leading-[0.82] tracking-[-0.045em] text-transparent sm:text-[15.8vw] xl:text-[13.5rem]"
            style={{
              backgroundImage:
                'linear-gradient(180deg, #FFB4A2 0%, #FF6B4A 38%, #FF5A36 68%, #7A1C0A 100%)',
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              filter: 'drop-shadow(0 0 28px rgba(255, 90, 54, 0.42))',
            }}
          >
            ragentric
          </div>
        </div>
      </footer>

      {/* INTERACTIVE 3-STEP "LAUNCH YOUR AGENT" MODAL */}
      {launchModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setLaunchModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/70 p-4 backdrop-blur-md"
        >
          <div className="relative w-full max-w-lg rounded-3xl border border-midnight/10 bg-white p-6 shadow-2xl sm:p-8">
            <div className="flex items-center justify-between border-b border-midnight/8 pb-4">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#FF5A36]" />
                <span className="font-mono text-xs font-semibold text-slateInk">STEP {modalStep} OF 3</span>
              </div>
              <button
                type="button"
                onClick={() => setLaunchModalOpen(false)}
                className="rounded-full px-3 py-1 text-xs font-semibold text-slateInk transition hover:bg-porcelain hover:text-midnight"
              >
                Close
              </button>
            </div>

            {modalStep === 1 && (
              <div className="mt-6">
                <h3 className="text-2xl font-extrabold text-midnight">1. Pick your business document</h3>
                <p className="mt-1.5 text-sm text-slateInk">Select a knowledge source to ground your agent's replies.</p>

                <div className="mt-5 space-y-2.5">
                  {[
                    { name: 'Pricing_2026.pdf', desc: 'Subscription plans, tiers & volume rates' },
                    { name: 'Product_Catalog.pdf', desc: 'Equipment models, specs & 3-year warranty' },
                    { name: 'Return_Policy.pdf', desc: '30-day returns, shipping & support hours' },
                  ].map((d) => (
                    <label
                      key={d.name}
                      className="flex cursor-pointer items-center justify-between rounded-2xl border border-midnight/12 bg-porcelain p-4 transition hover:border-[#FF5A36]"
                    >
                      <div>
                        <p className="font-heading text-sm font-bold text-midnight">{d.name}</p>
                        <p className="text-xs text-slateInk">{d.desc}</p>
                      </div>
                      <input
                        type="radio"
                        name="launch-doc"
                        value={d.name}
                        checked={launchDoc === d.name}
                        onChange={() => setLaunchDoc(d.name)}
                        className="h-4 w-4 accent-[#FF5A36]"
                      />
                    </label>
                  ))}
                </div>

                <div className="mt-6 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setModalStep(2)}
                    className="rounded-full bg-midnight px-6 py-3 font-heading text-xs font-bold text-white transition hover:bg-midnight/90"
                  >
                    Next: Choose Role &rarr;
                  </button>
                </div>
              </div>
            )}

            {modalStep === 2 && (
              <div className="mt-6">
                <h3 className="text-2xl font-extrabold text-midnight">2. Choose your specialist role</h3>
                <p className="mt-1.5 text-sm text-slateInk">Pick the persona that matches your customer conversations.</p>

                <div className="mt-5 space-y-2.5">
                  {[
                    'Sales & Pricing Advisor',
                    'Customer Support Agent',
                    'Product Concierge',
                    'Policy & Returns Desk',
                  ].map((role) => (
                    <label
                      key={role}
                      className="flex cursor-pointer items-center justify-between rounded-2xl border border-midnight/12 bg-porcelain p-3.5 transition hover:border-[#FF5A36]"
                    >
                      <span className="font-heading text-sm font-bold text-midnight">{role}</span>
                      <input
                        type="radio"
                        name="launch-role"
                        value={role}
                        checked={launchRole === role}
                        onChange={() => setLaunchRole(role)}
                        className="h-4 w-4 accent-[#FF5A36]"
                      />
                    </label>
                  ))}
                </div>

                <div className="mt-6 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setModalStep(1)}
                    className="text-xs font-semibold text-slateInk hover:text-midnight"
                  >
                    &larr; Back
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalStep(3)}
                    className="rounded-full bg-midnight px-6 py-3 font-heading text-xs font-bold text-white transition hover:bg-midnight/90"
                  >
                    Next: Select Channel &rarr;
                  </button>
                </div>
              </div>
            )}

            {modalStep === 3 && (
              <div className="mt-6">
                <h3 className="text-2xl font-extrabold text-midnight">3. Choose your deployment channel</h3>
                <p className="mt-1.5 text-sm text-slateInk">
                  Your Agent ID and ready-to-use connection link are generated automatically.
                </p>

                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  <label className="flex cursor-pointer items-center justify-between rounded-2xl border border-midnight/12 bg-porcelain p-3.5 transition hover:border-[#DD2A7B]">
                    <span className="font-heading text-xs font-bold text-midnight">Instagram DMs</span>
                    <input
                      type="radio"
                      name="launch-channel"
                      value="instagram"
                      checked={launchChannel === 'instagram'}
                      onChange={() => setLaunchChannel('instagram')}
                      className="h-4 w-4 accent-[#DD2A7B]"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between rounded-2xl border border-midnight/12 bg-porcelain p-3.5 transition hover:border-[#FF5A36]">
                    <span className="font-heading text-xs font-bold text-midnight">Direct API</span>
                    <input
                      type="radio"
                      name="launch-channel"
                      value="api"
                      checked={launchChannel === 'api'}
                      onChange={() => setLaunchChannel('api')}
                      className="h-4 w-4 accent-[#FF5A36]"
                    />
                  </label>
                </div>

                <div className="mt-5 rounded-2xl border border-midnight/10 bg-porcelain p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold uppercase text-slateInk">Generated Agent ID</span>
                    <span className="rounded-full bg-[#10B981]/12 px-2.5 py-0.5 font-mono text-xs font-semibold text-[#10B981]">
                      {generatedAgentId}
                    </span>
                  </div>

                  <label className="mt-3 block font-mono text-[11px] font-semibold uppercase text-slateInk">
                    Ready-to-Use Connection Link
                  </label>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={generatedLink}
                      className="w-full rounded-xl border border-midnight/10 bg-white px-3 py-2 font-mono text-xs text-midnight focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          generatedLink,
                          'Connection Link Copied',
                          'Your agent link is ready to share or integrate.'
                        )
                      }
                      className="shrink-0 rounded-xl bg-midnight px-3.5 py-2 font-heading text-xs font-bold text-white transition hover:bg-midnight/90"
                    >
                      Copy
                    </button>
                  </div>
                </div>

                <div className="mt-6 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setModalStep(2)}
                    className="text-xs font-semibold text-slateInk hover:text-midnight"
                  >
                    &larr; Back
                  </button>
                  <button
                    type="button"
                    onClick={launchIntoStudio}
                    className="inline-flex items-center gap-2 rounded-full bg-[#FF5A36] px-6 py-3 font-heading text-xs font-bold text-white shadow-md transition hover:bg-[#ff6c4c]"
                  >
                    <span>Test Live in Studio</span>
                    <span>&rarr;</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
