import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  Headphones,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  UploadCloud,
  Sparkles,
  AlertCircle,
  Users,
  ShieldAlert,
  Clock,
  Mail,
  Briefcase,
  Globe,
  ShoppingBag
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { apiGetCached, apiRequest, AgentTemplate, Agent } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EMAIL_PATTERN, isValidSupportEmail, SUPPORT_EMAIL_ERROR } from '../lib/validation';

export const CreateAgentWizardPage: React.FC = () => {
  const { company } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [step, setStep] = useState(1);
  const [templates, setTemplates] = useState<AgentTemplate[]>(() => {
    const cached = apiGetCached<AgentTemplate[]>('/templates');
    return cached ? cached.filter((t) => t.publication_status === 'published') : [];
  });
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => {
    const cached = apiGetCached<AgentTemplate[]>('/templates');
    const published = cached ? cached.filter((t) => t.publication_status === 'published') : [];
    const urlTemplate = searchParams.get('template');
    if (urlTemplate && published.some((t) => t.id === urlTemplate)) return urlTemplate;
    return published[0]?.id || '';
  });

  // Business & Agent Persona Inputs
  const defaultAgentName = company?.name ? `${company.name} AI Specialist` : 'Customer Support Specialist';
  const [agentName, setAgentName] = useState(defaultAgentName);
  const [industry, setIndustry] = useState(company?.industry || 'Technology & SaaS');
  const [targetAudience, setTargetAudience] = useState('');
  const [coreOfferings, setCoreOfferings] = useState(company?.description || '');
  const [keyPolicies, setKeyPolicies] = useState('');

  // Voice, tone & escalation
  const [tone, setTone] = useState('Friendly, warm, and professional');
  const [language, setLanguage] = useState(company?.preferred_language || 'English');
  const [businessHours, setBusinessHours] = useState('Monday - Friday, 9:00 AM - 6:00 PM EST');
  const [fallbackMessage, setFallbackMessage] = useState(
    "I couldn't verify that information from our verified company knowledge. Please contact our team directly for confirmation."
  );
  const [escalationContact, setEscalationContact] = useState(company?.escalation_contact || '');

  // Knowledge step & idempotency guards
  const [faqQuestion, setFaqQuestion] = useState('');
  const [faqAnswer, setFaqAnswer] = useState('');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [docUploaded, setDocUploaded] = useState(false);
  const [faqCreated, setFaqCreated] = useState(false);

  const [createdAgentId, setCreatedAgentId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync defaults from company only once so background /auth/me refreshes never wipe user edits
  const hasSyncedCompanyRef = useRef(Boolean(company));
  useEffect(() => {
    if (!company || hasSyncedCompanyRef.current) return;
    hasSyncedCompanyRef.current = true;
    setAgentName(company.name ? `${company.name} AI Specialist` : 'Customer Support Specialist');
    setIndustry(company.industry || 'Technology & SaaS');
    setCoreOfferings(company.description || '');
    setLanguage(company.preferred_language || 'English');
    setEscalationContact(company.escalation_contact || '');
  }, [company]);

  useEffect(() => {
    const fetchTemplates = async () => {
      try {
        const data = await apiRequest<AgentTemplate[]>('/templates');
        const published = data.filter((t) => t.publication_status === 'published');
        setTemplates(published);

        const urlTemplate = searchParams.get('template');
        if (urlTemplate && published.some((t) => t.id === urlTemplate)) {
          setSelectedTemplateId(urlTemplate);
        } else if (published.length > 0) {
          setSelectedTemplateId(published[0].id);
        }
      } catch (err) {
        console.error('Failed to load templates:', err);
        setError('Unable to load agent templates. Please refresh and try again.');
      }
    };
    fetchTemplates();
  }, [searchParams]);

  // Pre-fill fields whenever the selected template changes
  useEffect(() => {
    if (!selectedTemplateId) return;
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) return;

    const tplAny = tpl as any;
    if (tplAny.default_tone) setTone(tplAny.default_tone);
    if (tplAny.fallback_message || tpl.default_fallback_message) {
      setFallbackMessage(tplAny.fallback_message || tpl.default_fallback_message);
    }
    if (tplAny.suggested_faqs && tplAny.suggested_faqs.length > 0) {
      setFaqQuestion(tplAny.suggested_faqs[0].question || '');
      setFaqAnswer(tplAny.suggested_faqs[0].answer || '');
      setFaqCreated(false);
    }
  }, [selectedTemplateId, templates]);

  const maxUploadMb = (company?.plan || 'free').toLowerCase() === 'free' ? 10 : 100;
  const maxFileBytes = maxUploadMb * 1024 * 1024;

  const handleFileSelect = (file: File | undefined) => {
    if (!file) return;
    if (file.size > maxFileBytes) {
      setError(`File exceeds the ${maxUploadMb} MB limit on your current plan. Please choose a smaller file or upgrade.`);
      return;
    }
    setError(null);
    setUploadedFile(file);
    setDocUploaded(false);
  };

  const handleNext = async () => {
    setError(null);
    if (step === 1 && !selectedTemplateId) {
      setError('Please choose an agent template to proceed.');
      return;
    }
    if (step === 2 && !agentName.trim()) {
      setError('Agent display name is required.');
      return;
    }
    if ((step === 3 || step === 4) && !isValidSupportEmail(escalationContact)) {
      setError(SUPPORT_EMAIL_ERROR);
      return;
    }

    if (step === 4) {
      if ((faqQuestion.trim() && !faqAnswer.trim()) || (!faqQuestion.trim() && faqAnswer.trim())) {
        setError('Please provide both a question and an answer for the FAQ, or leave both blank.');
        return;
      }

      setIsSubmitting(true);
      try {
        const payload = {
          name: agentName.trim(),
          template_id: selectedTemplateId || undefined,
          configuration: {
            industry,
            target_audience: targetAudience.trim(),
            core_offerings: coreOfferings.trim(),
            operating_policies: keyPolicies.trim(),
            tone_of_voice: tone,
            preferred_language: language,
            operating_hours: businessHours.trim(),
            escalation_contact: escalationContact.trim(),
            fallback_message: fallbackMessage.trim(),
          },
        };

        // Reuse existing agent ID if retrying after a partial upload/FAQ error
        let activeAgentId = createdAgentId;
        if (!activeAgentId) {
          const newAgent = await apiRequest<Agent>('/agents', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          activeAgentId = newAgent.id;
          setCreatedAgentId(activeAgentId);
        } else {
          await apiRequest<Agent>(`/agents/${activeAgentId}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
        }

        // Upload document using shared apiRequest (attaches agentforge_token and handles 401 refresh)
        if (uploadedFile && !docUploaded) {
          const formData = new FormData();
          formData.append('file', uploadedFile);
          await apiRequest(`/agents/${activeAgentId}/documents`, {
            method: 'POST',
            body: formData,
          });
          setDocUploaded(true);
        }

        // Add initial FAQ if provided
        if (faqQuestion.trim() && faqAnswer.trim() && !faqCreated) {
          await apiRequest(`/agents/${activeAgentId}/faqs`, {
            method: 'POST',
            body: JSON.stringify({
              question: faqQuestion.trim(),
              answer: faqAnswer.trim(),
            }),
          });
          setFaqCreated(true);
        }

        setStep(5);
      } catch (err: any) {
        setError(err.message || 'Failed to create agent. Please check your inputs.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    setStep(step + 1);
  };

  const handlePublish = async () => {
    if (!createdAgentId) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/agents/${createdAgentId}/publish`, { method: 'POST' });
      navigate(`/dashboard/agents/${createdAgentId}`);
    } catch (err: any) {
      setError(err.message || 'Failed to publish agent.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const steps = [
    'Choose Template',
    'Company & Industry',
    'Tone & Guardrails',
    'Add Knowledge',
    'Review & Launch',
  ];

  return (
    <Layout>
      <div className="max-w-4xl mx-auto space-y-8 font-sans">
        {/* Progress Header */}
        <div>
          <Link
            to="/dashboard"
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-3 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Dashboard
          </Link>
          <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">Create Your AI Agent</h1>
          <p className="text-xs text-[#5B586F] mt-1 font-normal">
            Configure your enterprise agent with custom industry guidelines, verified company knowledge, and strict factual boundaries.
          </p>

          {/* Stepper Tabs */}
          <div className="mt-6 flex items-center justify-between border-b border-[#E3E4EA] pb-4 overflow-x-auto gap-2">
            {steps.map((label, idx) => {
              const num = idx + 1;
              const isCurrent = step === num;
              const isPast = step > num;
              return (
                <div key={label} className="flex items-center gap-2 shrink-0">
                  <div
                    className={`w-7 h-7 rounded-full text-xs font-semibold flex items-center justify-center transition ${
                      isCurrent
                        ? 'bg-[#15112B] text-white shadow-sm'
                        : isPast
                        ? 'bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]'
                        : 'bg-[#F5F5F8] border border-[#E3E4EA] text-[#8A879D]'
                    }`}
                  >
                    {isPast ? <CheckCircle2 className="w-4 h-4" /> : num}
                  </div>
                  <span
                    className={`text-xs hidden sm:inline font-medium ${
                      isCurrent ? 'text-[#15112B] font-semibold' : isPast ? 'text-[#15112B]' : 'text-[#8A879D]'
                    }`}
                  >
                    {label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Card Content */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm">
          {error && (
            <div className="mb-6 p-4 rounded-xl bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
              <span>{error}</span>
            </div>
          )}

          {/* STEP 1: CHOOSE TEMPLATE */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-semibold font-heading text-[#15112B]">1. Select an Agent Blueprint</h3>
                <p className="text-xs text-[#5B586F] mt-0.5">
                  Choose the base agent personality and workflow for your business.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 pt-2">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    onClick={() => setSelectedTemplateId(tpl.id)}
                    className={`p-5 rounded-xl border flex items-start gap-4 cursor-pointer transition ${
                      selectedTemplateId === tpl.id
                        ? 'border-[#15112B] bg-[#F5F5F8] shadow-sm'
                        : 'border-[#E3E4EA] bg-white hover:border-[#15112B]/40'
                    }`}
                  >
                    <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA] flex items-center justify-center shrink-0">
                      {tpl.icon === 'ShoppingBag' ? (
                        <ShoppingBag className="w-6 h-6 text-[#15112B]" />
                      ) : tpl.icon === 'Sparkles' ? (
                        <Sparkles className="w-6 h-6 text-[#FF6B4A]" />
                      ) : (
                        <Headphones className="w-6 h-6 text-[#15112B]" />
                      )}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <h4 className="font-semibold text-sm text-[#15112B]">{tpl.name}</h4>
                        <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]">
                          {tpl.category}
                        </span>
                      </div>
                      <p className="text-xs text-[#5B586F] mt-1 leading-relaxed font-normal">
                        {tpl.short_description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* STEP 2: COMPANY & INDUSTRY DETAILS */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold font-heading text-[#15112B]">2. Business Profile &amp; Industry Tailoring</h3>
                <p className="text-xs text-[#5B586F] mt-0.5">
                  The LLM uses these inputs to craft an intelligent, domain-aware system prompt specific to your industry.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Agent Display Name *
                </label>
                <input
                  type="text"
                  required
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder="e.g. Acme Tech Support Specialist"
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                />
                <span className="text-[11px] text-[#5B586F] mt-1 block">
                  This identity is displayed to visitors in the live chat widget and citations header.
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-[#15112B]" />
                    Industry Domain
                  </label>
                  <select
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition cursor-pointer"
                  >
                    <option value="Technology & SaaS">Technology &amp; SaaS</option>
                    <option value="Healthcare & Medical Clinic">Healthcare &amp; Medical Clinic</option>
                    <option value="E-Commerce & Retail">E-Commerce &amp; Retail</option>
                    <option value="Real Estate & Property Management">Real Estate &amp; Property Management</option>
                    <option value="Hospitality & Hotels">Hospitality &amp; Hotels</option>
                    <option value="Financial Services & Insurance">Financial Services &amp; Insurance</option>
                    <option value="Coaching & Education">Coaching &amp; Education</option>
                    <option value="Professional Services & Agency">Professional Services &amp; Agency</option>
                    <option value="General Business">General Business</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#15112B]" />
                    Target Audience
                  </label>
                  <input
                    type="text"
                    value={targetAudience}
                    onChange={(e) => setTargetAudience(e.target.value)}
                    placeholder="e.g. Software engineers, trial leads, enterprise CTOs"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Core Offerings &amp; Key Services
                </label>
                <textarea
                  rows={3}
                  value={coreOfferings}
                  onChange={(e) => setCoreOfferings(e.target.value)}
                  placeholder="Describe what your business sells or provides..."
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#15112B]" />
                  Key Business Policies &amp; Rules
                </label>
                <textarea
                  rows={2}
                  value={keyPolicies}
                  onChange={(e) => setKeyPolicies(e.target.value)}
                  placeholder="e.g. 14-day refund policy; strictly informational (never provide medical diagnosis); cancel appointments 24h prior..."
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                />
                <span className="text-[11px] text-[#5B586F] mt-1 block">
                  These boundaries are injected directly into the LLM system prompt as non-negotiable operating rules.
                </span>
              </div>
            </div>
          )}

          {/* STEP 3: TONE, VOICE & GUARDRAILS */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold font-heading text-[#15112B]">3. Voice, Tone &amp; Factual Guardrails</h3>
                <p className="text-xs text-[#5B586F] mt-0.5">
                  Define the conversational personality and the exact message sent when inquiries fall outside approved documentation.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">Tone of Voice</label>
                  <select
                    value={tone}
                    onChange={(e) => setTone(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition cursor-pointer"
                  >
                    <option value="Friendly, warm, and professional">Friendly, warm, and professional (Recommended)</option>
                    <option value="Concise, technical, and precise">Concise, technical, and precise</option>
                    <option value="Empathetic, calm, and reassuring">Empathetic, calm, and reassuring</option>
                    <option value="Authoritative, executive, and direct">Authoritative, executive, and direct</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-[#15112B]" />
                    Primary Response Language
                  </label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition cursor-pointer"
                  >
                    <option value="English">English</option>
                    <option value="Hindi">Hindi</option>
                    <option value="Spanish">Spanish</option>
                    <option value="French">French</option>
                    <option value="German">German</option>
                    <option value="Multilingual (Match User)">Multilingual (Match User)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#15112B]" />
                    Business / Support Hours
                  </label>
                  <input
                    type="text"
                    value={businessHours}
                    onChange={(e) => setBusinessHours(e.target.value)}
                    placeholder="e.g. Monday - Friday, 9:00 AM - 6:00 PM EST"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#15112B] mb-1.5 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-[#15112B]" />
                    Customer Support Email
                  </label>
                  <input
                    type="email"
                    pattern={EMAIL_PATTERN}
                    title="Enter a valid email address (e.g. support@acme.com)"
                    value={escalationContact}
                    onChange={(e) => setEscalationContact(e.target.value)}
                    placeholder="e.g. support@acme.com"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                  Zero-Hallucination Fallback Statement
                </label>
                <textarea
                  rows={2}
                  value={fallbackMessage}
                  onChange={(e) => setFallbackMessage(e.target.value)}
                  className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                />
                <span className="text-[11px] text-[#5B586F] mt-1 block">
                  If the answer is not present in your knowledge base, the agent will reply with this exact statement instead of making up an answer.
                </span>
              </div>
            </div>
          )}

          {/* STEP 4: ADD COMPANY KNOWLEDGE */}
          {step === 4 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold font-heading text-[#15112B]">4. Upload Knowledge &amp; Approved FAQs</h3>
                <p className="text-xs text-[#5B586F] mt-0.5">
                  Your agent answers exclusively from this knowledge base. Upload initial documents or enter an FAQ pair.
                </p>
              </div>

              <div className="p-8 rounded-xl border-2 border-dashed border-[#E3E4EA] text-center hover:border-[#15112B] transition bg-[#F5F5F8]">
                <UploadCloud className="w-10 h-10 text-[#5B586F] mx-auto mb-2" />
                <label className="cursor-pointer">
                  <span className="text-xs font-semibold text-[#15112B] hover:underline">
                    Click to select a document from your computer
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.txt,.md,.csv,.xlsx,.xls"
                    className="hidden"
                    onChange={(e) => handleFileSelect(e.target.files?.[0])}
                  />
                </label>
                <p className="text-[11px] text-[#5B586F] mt-1 font-normal">Supports PDF, TXT, MD, CSV, XLSX up to {maxUploadMb}MB</p>
                {uploadedFile && (
                  <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#EAF6EE] text-[#178A5B] text-xs font-semibold border border-[#B8E3CA]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Selected: {uploadedFile.name} ({(uploadedFile.size / 1024).toFixed(1)} KB)
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#E3E4EA]">
                <span className="text-xs font-semibold text-[#15112B] block mb-2">
                  Or add an initial FAQ pair:
                </span>
                <div className="space-y-3">
                  <input
                    type="text"
                    value={faqQuestion}
                    onChange={(e) => {
                      setFaqQuestion(e.target.value);
                      setFaqCreated(false);
                    }}
                    placeholder="Question (e.g. What is your refund policy?)"
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                  />
                  <textarea
                    rows={3}
                    value={faqAnswer}
                    onChange={(e) => {
                      setFaqAnswer(e.target.value);
                      setFaqCreated(false);
                    }}
                    placeholder="Approved business answer to be indexed into vector retrieval..."
                    className="w-full px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium transition placeholder:text-[#8A879D]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: REVIEW & LAUNCH */}
          {step === 5 && (
            <div className="space-y-6">
              <div className="text-center py-4">
                <div className="w-14 h-14 rounded-2xl bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA] flex items-center justify-center mx-auto mb-3 shadow-sm">
                  <Sparkles className="w-7 h-7 text-[#FF6B4A]" />
                </div>
                <h3 className="text-xl font-semibold font-heading text-[#15112B]">Your Agent is Ready to Launch</h3>
                <p className="text-xs text-[#5B586F] mt-1 font-normal max-w-md mx-auto">
                  Domain guardrails, industry rules, and initial knowledge have been compiled into your agent runtime.
                </p>
              </div>

              <div className="p-5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] space-y-3 text-xs">
                <div className="flex justify-between items-center py-1 border-b border-[#E3E4EA]">
                  <span className="font-semibold text-[#15112B]">Agent Name:</span>
                  <span className="text-[#5B586F] font-mono">{agentName}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-[#E3E4EA]">
                  <span className="font-semibold text-[#15112B]">Industry Domain:</span>
                  <span className="text-[#15112B] font-semibold">{industry}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-[#E3E4EA]">
                  <span className="font-semibold text-[#15112B]">Audience:</span>
                  <span className="text-[#5B586F]">{targetAudience || 'General Customers'}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-[#E3E4EA]">
                  <span className="font-semibold text-[#15112B]">Tone &amp; Language:</span>
                  <span className="text-[#5B586F]">{tone} ({language})</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-[#E3E4EA]">
                  <span className="font-semibold text-[#15112B]">Hours:</span>
                  <span className="text-[#5B586F]">{businessHours}</span>
                </div>
                <div className="flex justify-between items-center py-1">
                  <span className="font-semibold text-[#15112B]">Customer Support Email:</span>
                  <span className="text-[#178A5B] font-semibold">{escalationContact || 'support@company.com'}</span>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => navigate(`/dashboard/agents/${createdAgentId}/catalog`)}
                  className="w-full sm:w-1/3 py-3 px-4 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer shadow-sm inline-flex items-center justify-center gap-1.5"
                >
                  <ShoppingBag className="w-3.5 h-3.5 text-[#FF6B4A]" />
                  Catalog &amp; Store Sync
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/dashboard/agents/${createdAgentId}/test`)}
                  className="w-full sm:w-1/3 py-3 px-4 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer shadow-sm"
                >
                  Test in Playground First
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handlePublish}
                  className="w-full sm:w-1/3 py-3 px-4 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Publishing...' : 'Publish Agent Now'}
                </button>
              </div>
            </div>
          )}

          {/* Stepper Navigation Buttons */}
          {step < 5 && (
            <div className="mt-8 pt-4 border-t border-[#E3E4EA] flex items-center justify-between">
              {step > 1 ? (
                <button
                  type="button"
                  onClick={() => setStep(step - 1)}
                  className="px-5 py-2.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
                >
                  Previous
                </button>
              ) : (
                <div />
              )}

              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleNext}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm disabled:opacity-50 cursor-pointer"
              >
                {isSubmitting ? 'Saving...' : 'Continue'}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
};
