import React from 'react';
import { Link } from 'react-router-dom';
import { Mail } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

export const Footer: React.FC = () => {
  return (
    <footer className="bg-[#15112B] text-[#B8B5C8] border-t border-white/10 font-sans">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-20">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-12 mb-16">
          {/* Brand info */}
          <div className="lg:col-span-2 space-y-5">
            <Link to="/" className="inline-flex items-center gap-3" aria-label="Ragentric Home">
              <BrandLogo variant="dark" />
            </Link>
            <p className="text-sm leading-relaxed text-[#B8B5C8] max-w-sm">
              Grounded AI shopping and customer support agents anchored in your approved documents and live store catalog—built for accurate, instant replies.
            </p>
            <div className="flex items-center gap-3 pt-2">
              <a
                href="mailto:support@ragentric.com"
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-white/[0.06] border border-white/10 text-xs font-medium text-white hover:border-[#FF6B4A]/60 hover:text-[#FF6B4A] transition-colors"
              >
                <Mail className="w-3.5 h-3.5 text-[#FF6B4A]" />
                support@ragentric.com
              </a>
            </div>
          </div>

          {/* Column: Capabilities */}
          <div>
            <h4 className="text-xs font-semibold text-white tracking-[0.14em] uppercase mb-4 font-heading">
              Capabilities
            </h4>
            <ul className="space-y-3 text-sm">
              <li><Link to="/#workflow" className="hover:text-white transition-colors">Document Grounding</Link></li>
              <li><Link to="/#agent-roles" className="hover:text-white transition-colors">Support &amp; Agentic Agents</Link></li>
              <li><Link to="/#live-studio" className="hover:text-white transition-colors">Live Catalog Sync</Link></li>
              <li><Link to="/agents" className="hover:text-white transition-colors">Agent Marketplace</Link></li>
              <li><Link to="/api-architecture" className="hover:text-white transition-colors">API Architecture</Link></li>
            </ul>
          </div>

          {/* Column: Platform */}
          <div>
            <h4 className="text-xs font-semibold text-white tracking-[0.14em] uppercase mb-4 font-heading">
              Platform
            </h4>
            <ul className="space-y-3 text-sm">
              <li><Link to="/signup" className="hover:text-white transition-colors">Create Workspace</Link></li>
              <li><Link to="/login" className="hover:text-white transition-colors">Sign In</Link></li>
              <li><Link to="/dashboard/usage" className="hover:text-white transition-colors">Pricing &amp; Plans</Link></li>
              <li><Link to="/security" className="hover:text-white transition-colors">Security Overview</Link></li>
            </ul>
          </div>

          {/* Column: Trust & Compliance */}
          <div>
            <h4 className="text-xs font-semibold text-white tracking-[0.14em] uppercase mb-4 font-heading">
              Trust &amp; Grounding
            </h4>
            <ul className="space-y-3 text-sm">
              <li className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B4A]" />
                Zero-Hallucination Guardrails
              </li>
              <li className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B4A]" />
                Strict Tenant Isolation
              </li>
              <li className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B4A]" />
                Sub-Second Streaming SSE
              </li>
              <li className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B4A]" />
                GDPR / DPDP Ready
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Sub-bar */}
        <div className="pt-8 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#9E9AB0]">
          <p>© {new Date().getFullYear()} Ragentric. All rights reserved.</p>
          <div className="flex flex-wrap items-center gap-6">
            <Link to="/privacy" className="hover:text-white transition-colors">Privacy Policy</Link>
            <Link to="/terms" className="hover:text-white transition-colors">Terms of Service</Link>
            <Link to="/refund" className="hover:text-white transition-colors">Refund Policy</Link>
            <Link to="/security" className="hover:text-white transition-colors">Security</Link>
          </div>
        </div>
      </div>
    </footer>
  );
};
