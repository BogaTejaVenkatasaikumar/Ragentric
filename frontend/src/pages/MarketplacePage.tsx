import React, { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  Bot,
  Headphones,
  TrendingUp,
  Calendar,
  Smile,
  CheckCircle2,
  ArrowRight,
  Sparkles,
  AlertCircle,
  ShoppingBag
} from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { Footer } from '../components/Footer';
import { StatusBadge } from '../components/StatusBadge';
import { apiGetCached, apiRequest, AgentTemplate } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const MarketplacePage: React.FC = () => {
  const cachedTemplates = apiGetCached<AgentTemplate[]>('/templates');
  const [templates, setTemplates] = useState<AgentTemplate[]>(() => cachedTemplates || []);
  const [isLoading, setIsLoading] = useState<boolean>(() => !cachedTemplates);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const { user } = useAuth();
  const navigate = useNavigate();

  const fetchTemplates = useCallback(async (forceSpinner = false) => {
    if (forceSpinner || !apiGetCached<AgentTemplate[]>('/templates')) {
      setIsLoading(true);
    }
    setLoadError(null);
    try {
      const data = await apiRequest<AgentTemplate[]>('/templates');
      setTemplates(data || []);
    } catch (err: any) {
      console.error('Failed to load marketplace templates:', err);
      if (!apiGetCached<AgentTemplate[]>('/templates')) {
        setLoadError(err.message || 'Unable to load agent catalog.');
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTemplates();
  }, [fetchTemplates]);

  const categories = ['All', 'Customer Support', 'Web Research & Knowledge', 'Sales & Leads', 'Scheduling', 'Feedback'];

  const filtered = templates.filter((t) => {
    const cat = (t.category || '').toLowerCase();
    const name = (t.name || '').toLowerCase();
    const desc = (t.short_description || '').toLowerCase();
    const query = searchQuery.toLowerCase();

    const matchesCategory = selectedCategory === 'All' || cat.includes(selectedCategory.toLowerCase());
    const matchesSearch = name.includes(query) || desc.includes(query);
    return matchesCategory && matchesSearch;
  });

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

  const handleUseAgent = (template: AgentTemplate) => {
    if (!user) {
      navigate(`/login?redirect=/agents/new?template=${template.id}`);
    } else {
      navigate(`/agents/new?template=${template.id}`);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F5F8] text-[#15112B] font-sans selection:bg-[#FF6B4A]/20 selection:text-[#15112B]">
      <Navbar variant="light" />

      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-20 w-full">
        {/* Header */}
        <div className="max-w-3xl mb-10">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-[#E3E4EA] text-xs font-semibold text-[#15112B] mb-4 shadow-xs">
            <Sparkles className="w-3.5 h-3.5 text-[#FF6B4A]" />
            Production-Ready AI Agent Catalog
          </div>
          <h1 className="text-3xl sm:text-5xl font-bold font-heading tracking-tight text-[#15112B]">
            Pre-Engineered AI Agents.
          </h1>
          <p className="mt-3 text-[#5B586F] text-base leading-relaxed">
            Select a verified agent blueprint tailored for your business workflow. Personalize its tone, attach your company knowledge, and deploy instantly.
          </p>
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mb-10 p-3 rounded-2xl border border-[#E3E4EA] bg-white shadow-xs">
          <div className="flex items-center gap-2 overflow-x-auto w-full sm:w-auto pb-2 sm:pb-0">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-[#15112B] text-white shadow-xs'
                    : 'text-[#5B586F] hover:bg-[#F5F5F8] hover:text-[#15112B]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-[#8A879D] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search agent catalog..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] placeholder:text-[#8A879D] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition"
            />
          </div>
        </div>

        {/* Templates Grid */}
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((i) => (
              <div key={i} className="rounded-2xl p-6 border border-[#E3E4EA] bg-white animate-pulse h-72 shadow-xs" />
            ))}
          </div>
        ) : loadError ? (
          <div className="rounded-2xl p-12 text-center border border-[#F6CFC3] bg-white max-w-md mx-auto my-12 shadow-xs">
            <AlertCircle className="w-12 h-12 text-[#E5532F] mx-auto mb-3" />
            <h3 className="text-base font-semibold font-heading text-[#15112B]">Failed to load catalog</h3>
            <p className="text-xs text-[#5B586F] mt-1 mb-5">{loadError}</p>
            <button
              onClick={() => fetchTemplates(true)}
              className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl p-12 text-center border border-[#E3E4EA] bg-white max-w-md mx-auto my-12 shadow-xs">
            <Bot className="w-12 h-12 text-[#8A879D] mx-auto mb-3" />
            <h3 className="text-base font-semibold font-heading text-[#15112B]">No agents matched</h3>
            <p className="text-xs text-[#5B586F] mt-1 font-sans">
              Try adjusting your search criteria or selecting a different category.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((tpl) => {
              const Icon = getIcon(tpl.icon);
              const isAvailable = tpl.publication_status === 'published';

              return (
                <div
                  key={tpl.id}
                  className={`rounded-2xl border transition-all duration-300 flex flex-col justify-between overflow-hidden bg-white shadow-xs ${
                    isAvailable
                      ? 'border-[#E3E4EA] hover:border-[#15112B] hover:-translate-y-0.5 hover:shadow-md'
                      : 'border-[#E3E4EA] opacity-80'
                  }`}
                >
                  <div className="p-7">
                    <div className="flex items-center justify-between mb-4">
                      <div
                        className={`w-12 h-12 rounded-xl flex items-center justify-center ${
                          isAvailable
                            ? 'bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA]'
                            : 'bg-[#F5F5F8] text-[#8A879D] border border-[#E3E4EA]'
                        }`}
                      >
                        <Icon className="w-6 h-6" />
                      </div>
                      <StatusBadge status={tpl.publication_status} />
                    </div>

                    <span className="text-[11px] font-semibold text-[#FF6B4A] tracking-wider uppercase">
                      {tpl.category}
                    </span>

                    <h3 className="text-lg font-semibold font-heading text-[#15112B] mt-1.5">{tpl.name}</h3>
                    <p className="text-xs text-[#5B586F] mt-2 leading-relaxed line-clamp-3 font-sans">
                      {tpl.short_description}
                    </p>

                    {tpl.features && tpl.features.length > 0 && (
                      <div className="mt-5 pt-4 border-t border-[#E3E4EA] space-y-2">
                        {tpl.features.slice(0, 3).map((feat, idx) => (
                          <div key={idx} className="flex items-center gap-2 text-xs text-[#5B586F]">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#178A5B] shrink-0" />
                            <span className="truncate">{typeof feat === 'string' ? feat : String(feat)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="p-4 bg-[#F5F5F8] border-t border-[#E3E4EA] flex items-center justify-between gap-3">
                    <Link
                      to={`/agents/${tpl.slug}`}
                      className="text-xs font-semibold text-[#5B586F] hover:text-[#15112B] transition"
                    >
                      Specifications
                    </Link>

                    {isAvailable ? (
                      <button
                        onClick={() => handleUseAgent(tpl)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs cursor-pointer"
                      >
                        Configure Agent
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <span className="inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-medium text-[#C47D00] bg-[#FFF6E5] border border-[#FFE3A8]">
                        Coming Soon
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
};
