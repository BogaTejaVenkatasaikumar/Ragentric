import React, { useEffect, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Headphones,
  TrendingUp,
  Calendar,
  Smile,
  CheckCircle2,
  FileText,
  AlertCircle,
  Sparkles,
  ShoppingBag
} from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { Footer } from '../components/Footer';
import { StatusBadge } from '../components/StatusBadge';
import { apiGetCached, apiRequest, AgentTemplate } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const AgentDetailsPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const initialTemplate = (() => {
    if (!slug) return null;
    const direct = apiGetCached<AgentTemplate>(`/templates/${slug}`);
    if (direct) return direct;
    const list = apiGetCached<AgentTemplate[]>('/templates');
    return list?.find((t) => t.slug === slug) || null;
  })();
  const [template, setTemplate] = useState<AgentTemplate | null>(() => initialTemplate);
  const [isLoading, setIsLoading] = useState<boolean>(() => !initialTemplate);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const fetchTemplate = async () => {
      try {
        const data = await apiRequest<AgentTemplate>(`/templates/${slug}`);
        setTemplate(data);
        setError(null);
      } catch (err: any) {
        if (!initialTemplate) setError(err.message || 'Template not found');
      } finally {
        setIsLoading(false);
      }
    };
    if (slug) fetchTemplate();
  }, [slug]);

  const getIcon = (iconName?: string) => {
    switch ((iconName || '').toLowerCase()) {
      case 'headphones':
        return Headphones;
      case 'sparkles':
        return Sparkles;
      case 'shoppingbag':
        return ShoppingBag;
      case 'trendingup':
        return TrendingUp;
      case 'calendar':
        return Calendar;
      case 'smile':
        return Smile;
      default:
        return Bot;
    }
  };

  const handleUseAgent = () => {
    if (!template) return;
    if (!user) {
      navigate(`/login?redirect=/agents/new?template=${template.id}`);
    } else {
      navigate(`/agents/new?template=${template.id}`);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F5F5F8] text-[#15112B] font-sans">
        <Navbar variant="light" />
        <div className="flex-1 max-w-4xl mx-auto px-4 py-20 text-center text-[#5B586F] text-sm font-medium animate-pulse">
          Loading agent details...
        </div>
        <Footer />
      </div>
    );
  }

  if (error || !template) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F5F5F8] text-[#15112B] font-sans">
        <Navbar variant="light" />
        <div className="flex-1 max-w-md mx-auto px-4 py-20 text-center">
          <AlertCircle className="w-12 h-12 text-[#FF6B4A] mx-auto mb-3" />
          <h2 className="text-xl font-semibold text-[#15112B]">Agent Not Found</h2>
          <p className="text-sm text-[#5B586F] mt-2 mb-6">
            The agent template you requested could not be found or is not yet published.
          </p>
          <Link
            to="/agents"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Marketplace
          </Link>
        </div>
        <Footer />
      </div>
    );
  }

  const isAvailable = template.publication_status === 'published';
  const Icon = getIcon(template.icon);
  const features = template.features || [];

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F5F8] text-[#15112B] font-sans selection:bg-[#FF6B4A]/20 selection:text-[#15112B]">
      <Navbar variant="light" />

      <main className="flex-1 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 w-full">
        {/* Back Link */}
        <Link
          to="/agents"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] transition mb-6"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Agent Marketplace
        </Link>

        {/* Hero Card */}
        <div className="bg-white rounded-2xl border border-[#E3E4EA] p-8 sm:p-10 shadow-xs mb-8">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 pb-8 border-b border-[#E3E4EA]">
            <div className="flex items-center gap-5">
              <div className="w-16 h-16 rounded-2xl bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA] flex items-center justify-center shrink-0">
                <Icon className="w-8 h-8 text-[#15112B]" />
              </div>
              <div>
                <div className="flex items-center gap-2.5 mb-1.5">
                  <span className="text-xs font-semibold text-[#FF6B4A] uppercase tracking-wider">
                    {template.category}
                  </span>
                  <StatusBadge status={template.publication_status} />
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold font-heading text-[#15112B]">
                  {template.name}
                </h1>
              </div>
            </div>

            {isAvailable ? (
              <button
                onClick={handleUseAgent}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#15112B] text-white font-semibold text-xs hover:bg-[#2D2750] transition shadow-xs cursor-pointer"
              >
                Use This Agent
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <span className="px-4 py-2 rounded-xl bg-[#FFF6E5] border border-[#FFE3A8] text-[#C47D00] font-semibold text-xs">
                Coming Soon
              </span>
            )}
          </div>

          {/* Detailed Description */}
          <div className="pt-6">
            <h3 className="text-xs font-semibold text-[#15112B] uppercase tracking-wider mb-2">
              Overview
            </h3>
            <p className="text-sm text-[#5B586F] leading-relaxed max-w-3xl">
              {template.detailed_description}
            </p>
          </div>
        </div>

        {/* 2-Column Info Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Key Capabilities */}
          <div className="bg-white rounded-2xl border border-[#E3E4EA] p-8 shadow-xs">
            <h3 className="text-xs font-semibold text-[#15112B] uppercase tracking-wider mb-5 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FF6B4A]" />
              What This Agent Does
            </h3>
            <div className="space-y-3.5">
              {features.length > 0 ? (
                features.map((feat, idx) => (
                  <div key={idx} className="flex items-start gap-2.5 text-xs text-[#5B586F]">
                    <CheckCircle2 className="w-4 h-4 text-[#178A5B] shrink-0 mt-0.5" />
                    <span>{typeof feat === 'string' ? feat : String(feat)}</span>
                  </div>
                ))
              ) : (
                <p className="text-xs text-[#5B586F]">
                  Answers customer inquiries strictly from your verified company knowledge base.
                </p>
              )}
            </div>
          </div>

          {/* Deployment & Setup Requirements */}
          <div className="bg-white rounded-2xl border border-[#E3E4EA] p-8 shadow-xs">
            <h3 className="text-xs font-semibold text-[#15112B] uppercase tracking-wider mb-5 flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#15112B]" />
              What You Need to Get Started
            </h3>
            <div className="space-y-4 text-xs text-[#5B586F]">
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                <span className="font-semibold text-[#15112B] block mb-1">Company Knowledge</span>
                Upload your service documents, return policy, or pricing sheets (PDF, TXT, MD, CSV, XLSX), or enter common customer FAQs.
              </div>
              <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                <span className="font-semibold text-[#15112B] block mb-1">Deployment Methods</span>
                Instant floating website chat script (no-code), 1-click Instagram DM automation, or secure SSE/JSON REST API.
              </div>
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
};
