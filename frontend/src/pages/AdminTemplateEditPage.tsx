import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Save, AlertCircle } from 'lucide-react';
import { Layout } from '../components/Layout';
import { apiRequest, AgentTemplate } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const AdminTemplateEditPage: React.FC = () => {
  const { templateId } = useParams<{ templateId: string }>();
  const isEditing = Boolean(templateId);
  const { user } = useAuth();
  const navigate = useNavigate();

  const [existingTemplate, setExistingTemplate] = useState<AgentTemplate | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [category, setCategory] = useState('Customer Support');
  const [shortDesc, setShortDesc] = useState('');
  const [detailedDesc, setDetailedDesc] = useState('');
  const [icon, setIcon] = useState('Bot');
  const [features, setFeatures] = useState('');
  const [defaultInstructions, setDefaultInstructions] = useState('');
  const [defaultFallback, setDefaultFallback] = useState(
    "I couldn't verify that information from the available company knowledge. Please contact our support team directly for confirmation."
  );
  const [runtimeType, setRuntimeType] = useState('support_forge');
  const [version, setVersion] = useState('1.0.0');
  const [publicationStatus, setPublicationStatus] = useState<
    'draft' | 'published' | 'unpublished' | 'archived' | 'coming_soon'
  >('draft');

  const [isLoading, setIsLoading] = useState(isEditing);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isEditing && templateId) {
      const fetchTemplate = async () => {
        try {
          const tpl = await apiRequest<AgentTemplate>(`/admin/templates/${templateId}`);
          setExistingTemplate(tpl);
          setName(tpl.name);
          setSlug(tpl.slug);
          setSlugManuallyEdited(true);
          setCategory(tpl.category);
          setShortDesc(tpl.short_description);
          setDetailedDesc(tpl.detailed_description);
          setIcon(tpl.icon || 'Bot');
          setFeatures(tpl.features?.join('\n') || '');
          setDefaultInstructions(tpl.default_instructions || '');
          setDefaultFallback(tpl.default_fallback_message);
          setRuntimeType(tpl.runtime_type);
          setVersion(tpl.version || '1.0.0');
          setPublicationStatus(tpl.publication_status);
        } catch (err: any) {
          setError(err.message || 'Failed to load template.');
        } finally {
          setIsLoading(false);
        }
      };
      fetchTemplate();
    }
  }, [isEditing, templateId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);

    const featuresList = features
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);

    const defaultCapabilities =
      runtimeType === 'agentic_forge'
        ? ['knowledge_search', 'catalog_search', 'live_inventory_sync', 'web_search', 'human_escalation']
        : ['knowledge_search', 'catalog_search', 'live_inventory_sync', 'human_escalation'];

    const payload = {
      name: name.trim(),
      slug: slug.trim(),
      category: category.trim(),
      short_description: shortDesc.trim(),
      detailed_description: detailedDesc.trim(),
      icon,
      features: featuresList,
      example_use_cases: existingTemplate?.example_use_cases ?? ['General business customer support'],
      required_setup_fields: existingTemplate?.required_setup_fields ?? [],
      required_knowledge_sources: existingTemplate?.required_knowledge_sources ?? ['Documents (PDF/TXT/MD), FAQs'],
      default_instructions: defaultInstructions.trim(),
      default_fallback_message: defaultFallback.trim(),
      allowed_capabilities: existingTemplate?.allowed_capabilities ?? defaultCapabilities,
      runtime_type: runtimeType,
      version: version.trim() || '1.0.0',
      publication_status: publicationStatus,
    };

    try {
      if (isEditing && templateId) {
        await apiRequest(`/admin/templates/${templateId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/admin/templates', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      navigate('/admin');
    } catch (err: any) {
      setError(err.message || 'Failed to save template.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!user?.is_platform_admin) {
    return (
      <Layout>
        <div className="max-w-md mx-auto p-12 text-center">
          <AlertCircle className="w-12 h-12 text-[#E5532F] mx-auto mb-3" />
          <h2 className="text-xl font-semibold text-[#15112B]">Access Denied</h2>
        </div>
      </Layout>
    );
  }

  if (isLoading) {
    return (
      <Layout>
        <div className="p-8 text-center text-xs text-[#5B586F] animate-pulse">
          Loading template details...
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="max-w-4xl mx-auto space-y-6 font-sans">
        <div>
          <Link
            to="/admin"
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Template Manager
          </Link>
          <h1 className="text-2xl font-semibold text-[#15112B]">
            {isEditing ? `Edit Template: ${name}` : 'Create New Agent Template'}
          </h1>
          <p className="text-xs text-[#5B586F] mt-1">
            Configure metadata, prompt grounding rules, runtime capability, and marketplace availability.
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#E3E4EA] p-6 sm:p-8 shadow-xs">
          {error && (
            <div className="mb-6 p-3.5 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Template Name <span className="text-[#FF6B4A]">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setName(val);
                    if (!isEditing && !slugManuallyEdited) {
                      setSlug(val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
                    }
                  }}
                  placeholder="e.g. Ragentric Support Pro"
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Unique Slug <span className="text-[#FF6B4A]">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => {
                    setSlugManuallyEdited(true);
                    setSlug(e.target.value);
                  }}
                  placeholder="e.g. support-forge"
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Category</label>
                <input
                  type="text"
                  required
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="e.g. Customer Support"
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Icon</label>
                  <select
                    value={icon}
                    onChange={(e) => setIcon(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
                  >
                    <option value="Headphones">Headphones</option>
                    <option value="ShoppingBag">ShoppingBag</option>
                    <option value="Sparkles">Sparkles</option>
                    <option value="Bot">Bot</option>
                    <option value="TrendingUp">TrendingUp</option>
                    <option value="Calendar">Calendar</option>
                    <option value="Smile">Smile</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Version</label>
                  <input
                    type="text"
                    required
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    placeholder="1.0.0"
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono transition"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Runtime Type
                </label>
                <select
                  value={runtimeType}
                  onChange={(e) => setRuntimeType(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono text-[11px] transition"
                >
                  <option value="support_forge">support_forge (Knowledge Support + Live Catalog &amp; Store Sync)</option>
                  <option value="agentic_forge">agentic_forge (Agentic Research + Knowledge + Catalog Sync)</option>
                  <option value="sales_forge">sales_forge (Coming Soon runtime)</option>
                  <option value="booking_forge">booking_forge (Coming Soon runtime)</option>
                  <option value="survey_forge">survey_forge (Coming Soon runtime)</option>
                </select>
                <span className="text-[11px] text-[#5B586F] mt-1 block">
                  Only templates with supported runtime handlers can be published live.
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Publication Status
                </label>
                <select
                  value={publicationStatus}
                  onChange={(e: any) => setPublicationStatus(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-semibold transition"
                >
                  <option value="draft">Draft (Hidden from Marketplace)</option>
                  <option value="published">Published (Live on Marketplace)</option>
                  <option value="coming_soon">Coming Soon (Preview only on Marketplace)</option>
                  <option value="unpublished">Unpublished</option>
                  <option value="archived">Archived</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Short Description (Card summary)
              </label>
              <input
                type="text"
                required
                value={shortDesc}
                onChange={(e) => setShortDesc(e.target.value)}
                placeholder="Brief 1-2 sentence description shown in marketplace cards."
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Detailed Description (Details page)
              </label>
              <textarea
                rows={3}
                required
                value={detailedDesc}
                onChange={(e) => setDetailedDesc(e.target.value)}
                placeholder="Comprehensive description of the agent's capabilities..."
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Features (One per line)
              </label>
              <textarea
                rows={4}
                value={features}
                onChange={(e) => setFeatures(e.target.value)}
                placeholder="Grounded answers strictly from approved documents&#10;Polite fallback when uncertain&#10;Configurable customer support email instructions"
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono text-[11px] transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Default Instructions (System prompt)
              </label>
              <textarea
                rows={3}
                value={defaultInstructions}
                onChange={(e) => setDefaultInstructions(e.target.value)}
                placeholder="You are Ragentric Support Pro, the dedicated AI Customer Support Agent for this business..."
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono text-[11px] transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Default Fallback Message
              </label>
              <input
                type="text"
                required
                value={defaultFallback}
                onChange={(e) => setDefaultFallback(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] transition"
              />
            </div>

            <div className="pt-4 flex justify-end gap-3 border-t border-[#E3E4EA]">
              <Link
                to="/admin"
                className="px-4 py-2.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition"
              >
                Cancel
              </Link>
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-xs cursor-pointer disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {isSubmitting ? 'Saving...' : 'Save & Persist Template'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Layout>
  );
};
