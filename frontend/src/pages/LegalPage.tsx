import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { Footer } from '../components/Footer';

export type LegalDocKind = 'terms' | 'privacy' | 'refund' | 'security' | 'data-deletion';

const DOCS: Record<
  LegalDocKind,
  { title: string; updated: string; intro: string; sections: Array<{ heading: string; body: string }> }
> = {
  terms: {
    title: 'Terms of Service',
    updated: 'December 24, 2026',
    intro:
      'These Terms govern your access to and use of Ragentric’s AI agent workspace, APIs, embeddable chat widgets, and catalog sync services.',
    sections: [
      {
        heading: '1. Accounts & Workspaces',
        body: 'You are responsible for maintaining the confidentiality of your credentials, API keys, and webhook secrets. You may only invite authorized team members to your workspace and must promptly revoke compromised keys.',
      },
      {
        heading: '2. Acceptable Use',
        body: 'You may not use Ragentric for unlawful, deceptive, abusive, or spam activity, attempt to bypass rate limits or tenant boundaries, or upload content you do not have legal rights to process.',
      },
      {
        heading: '3. AI Responses & Grounding',
        body: 'Ragentric enforces strict grounding against your uploaded knowledge and synced catalog. However, you remain responsible for verifying critical legal, medical, financial, or pricing disclosures before relying on automated outputs.',
      },
      {
        heading: '4. Billing & Quotas',
        body: 'Paid plans (Pro and Growth) are billed monthly with shared workspace message quotas, agent caps, and team seat limits. Overdue or cancelled subscriptions automatically revert to the Free plan at the end of the active billing period.',
      },
      {
        heading: '5. Termination & Data Deletion',
        body: 'Workspace owners may export their data or permanently delete their workspace at any time from workspace settings. We may suspend accounts that materially violate these Terms or endanger platform availability.',
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    updated: 'December 24, 2026',
    intro:
      'Ragentric respects your privacy and processes business knowledge, catalog data, and end-user chat messages strictly to deliver and secure the service.',
    sections: [
      {
        heading: '1. Data We Process',
        body: 'We collect account details (name, email, workspace profile), uploaded documents/FAQs, synced product catalog records, conversation logs, lead contact submissions, CSAT ratings, and operational telemetry (latency, token counts, cache hit status).',
      },
      {
        heading: '2. Tenant Isolation & AI Providers',
        body: 'Every database query, vector search, and cache key is strictly scoped by workspace and agent ID. Relevant text snippets are transmitted over TLS to configured LLM providers (such as Google Gemini or OpenAI) solely to generate responses.',
      },
      {
        heading: '3. Subprocessors & Payments',
        body: 'Payments are processed by Razorpay; Ragentric never stores raw card numbers or UPI PINs. Authentication is managed via Supabase Auth, and optional transactional notifications are delivered via Resend.',
      },
      {
        heading: '4. Retention, Export & Erasure (GDPR / DPDP)',
        body: 'Workspace owners can export workspace records via JSON export or permanently delete their workspace and stored documents at any time. For privacy requests, contact privacy@ragentric.com.',
      },
    ],
  },
  refund: {
    title: 'Cancellation & Refund Policy',
    updated: 'December 24, 2026',
    intro:
      'We keep billing transparent and predictable for every workspace.',
    sections: [
      {
        heading: '1. Cancellation Anytime',
        body: 'You may downgrade or cancel a paid subscription anytime from AI Usage & Billing. Your workspace retains paid capacity until the end of the current paid period unless you choose immediate downgrade.',
      },
      {
        heading: '2. Duplicate or Erroneous Charges',
        body: 'If you experience a duplicate payment or accidental billing error, contact support@ragentric.com within 7 days with your payment ID for a full refund review.',
      },
      {
        heading: '3. Partial-Month Usage',
        body: 'Because AI compute and quota capacity are provisioned immediately upon activation, completed monthly periods are generally non-refundable except where required by applicable law.',
      },
    ],
  },
  security: {
    title: 'Security Overview',
    updated: 'December 24, 2026',
    intro:
      'Ragentric is engineered with multi-tenant isolation, strict grounding guardrails, and modern cryptographic controls.',
    sections: [
      {
        heading: '1. Encryption & Secrets',
        body: 'All traffic runs over HTTPS/TLS in production. Store access tokens, webhook secrets, and WhatsApp credentials are encrypted at rest. API keys and invite tokens are stored only as cryptographic hashes.',
      },
      {
        heading: '2. Abuse & SSRF Protection',
        body: 'Public widget, chat, and handoff endpoints enforce rate limiting and short-lived scoped JWT session tokens. Outbound custom feed fetches and webhooks enforce HTTPS and block private/loopback IP ranges.',
      },
      {
        heading: '3. Responsible Disclosure',
        body: 'If you discover a security vulnerability, please email security@ragentric.com with reproduction details before public disclosure.',
      },
    ],
  },
  'data-deletion': {
    title: 'User Data Deletion',
    updated: 'December 26, 2026',
    intro:
      'You can remove your connected Instagram or Meta account and delete associated integration data from Ragentric at any time.',
    sections: [
      {
        heading: '1. Disconnect Directly from Ragentric',
        body: 'Open your agent in the Ragentric dashboard, click Connect Instagram, and select Disconnect Instagram. This immediately deletes your stored Instagram account ID and encrypted access token.',
      },
      {
        heading: '2. Remove Access from Instagram or Facebook',
        body: 'Open Instagram or Facebook Settings → Apps and Websites → find Ragentric → click Remove. Meta notifies our deauthorization callback and we revoke the stored access token automatically.',
      },
      {
        heading: '3. Full Account / Workspace Erasure',
        body: 'Workspace owners can permanently delete their entire workspace, uploaded documents, conversations, and leads from Workspace Settings → Danger Zone, or email privacy@ragentric.com for assistance.',
      },
    ],
  },
};

export const LegalPage: React.FC<{ kind: LegalDocKind }> = ({ kind }) => {
  const [searchParams] = useSearchParams();
  const deletionCode = kind === 'data-deletion' ? searchParams.get('code') : null;
  const doc = DOCS[kind];
  return (
    <div className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col font-sans">
      <header className="bg-white border-b border-[#E3E4EA] sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center">
            <BrandLogo />
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B586F] hover:text-[#15112B] transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-6 py-12">
        <div className="rounded-3xl bg-white border border-[#E3E4EA] p-8 sm:p-12 shadow-sm space-y-8">
          <div className="border-b border-[#E3E4EA] pb-6">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#FF5A36] bg-[#FFF6F3] border border-[#F6CFC3] px-3 py-1 rounded-full mb-3">
              <ShieldCheck className="w-3.5 h-3.5" />
              Legal &amp; Compliance
            </div>
            <h1 className="text-3xl font-bold font-heading tracking-tight text-[#15112B]">
              {doc.title}
            </h1>
            <p className="text-xs text-[#8A879D] mt-2">Last updated: {doc.updated}</p>
            <p className="text-sm text-[#5B586F] mt-4 leading-relaxed">{doc.intro}</p>
          </div>

          {deletionCode && (
            <div className="p-4 rounded-2xl bg-[#EAF6EE] border border-[#B8E3CA] text-xs text-[#178A5B] space-y-1">
              <div className="font-semibold">Data Deletion Request Processed</div>
              <p>
                Confirmation code: <code className="font-mono font-bold text-[#15112B]">{deletionCode}</code>
              </p>
              <p className="text-[11px] text-[#178A5B]/90">
                Any stored Instagram integration tokens linked to your Meta user ID have been removed.
              </p>
            </div>
          )}

          <div className="space-y-6">
            {doc.sections.map((section) => (
              <section key={section.heading} className="space-y-2">
                <h2 className="text-base font-semibold font-heading text-[#15112B]">
                  {section.heading}
                </h2>
                <p className="text-sm text-[#5B586F] leading-relaxed">{section.body}</p>
              </section>
            ))}
          </div>

          <div className="pt-6 border-t border-[#E3E4EA] flex flex-wrap gap-4 text-xs font-semibold">
            <Link to="/terms" className="text-[#5B586F] hover:text-[#FF5A36]">Terms</Link>
            <Link to="/privacy" className="text-[#5B586F] hover:text-[#FF5A36]">Privacy</Link>
            <Link to="/refund" className="text-[#5B586F] hover:text-[#FF5A36]">Refund Policy</Link>
            <Link to="/security" className="text-[#5B586F] hover:text-[#FF5A36]">Security</Link>
            <Link to="/data-deletion" className="text-[#5B586F] hover:text-[#FF5A36]">Data Deletion</Link>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
};
