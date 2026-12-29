import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowRight, AlertCircle } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EMAIL_PATTERN, isValidSupportEmail, SUPPORT_EMAIL_ERROR } from '../lib/validation';
import { BrandLogo } from '../components/BrandLogo';

export const OnboardingPage: React.FC = () => {
  const { setCompany } = useAuth();
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('E-commerce & Retail');
  const [website, setWebsite] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [coreOfferings, setCoreOfferings] = useState('');
  const [keyPolicies, setKeyPolicies] = useState('');
  const [tone, setTone] = useState('Friendly and professional (Recommended)');
  const [primaryGoal, setPrimaryGoal] = useState('24/7 Customer Support');
  const [preferredLanguage, setPreferredLanguage] = useState('English');
  const [escalationContact, setEscalationContact] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const industries = [
    'E-commerce & Retail',
    'Health, Medical & Dental Clinics',
    'SaaS & Software Technology',
    'Hospitality & Real Estate',
    'Coaching, Fitness & Education',
    'Professional Services & Consulting',
    'Other'
  ];

  const goals = [
    '24/7 Customer Support',
    'Product & Technical Documentation Q&A',
    'Lead Qualification & Sales Inquiries',
    'Appointment & Booking Assistance',
    'Internal Team Knowledge Assistant'
  ];

  const tones = [
    'Friendly and professional (Recommended)',
    'Warm and empathetic (Healthcare & Wellness)',
    'Crisp, technical, and authoritative (SaaS & B2B)',
    'Consultative and executive (Consulting & Real Estate)'
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (step < 2) {
      if (!name.trim()) {
        setError('Please enter your business name.');
        return;
      }
      setError(null);
      setStep(2);
      return;
    }

    if (!isValidSupportEmail(escalationContact)) {
      setError(SUPPORT_EMAIL_ERROR);
      return;
    }

    setIsSubmitting(true);
    setError(null);

    const combinedDescription = [
      targetAudience ? `Target Audience: ${targetAudience.trim()}` : '',
      coreOfferings ? `Core Offerings: ${coreOfferings.trim()}` : '',
      keyPolicies ? `Key Policies: ${keyPolicies.trim()}` : '',
      tone ? `Brand Tone: ${tone}` : ''
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const comp = await apiRequest('/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          industry,
          website: website.trim() || undefined,
          description: combinedDescription || undefined,
          tone_of_voice: tone,
          primary_goal: primaryGoal,
          preferred_language: preferredLanguage,
          escalation_contact: escalationContact.trim() || undefined,
        }),
      });
      setCompany(comp);
      navigate('/agents/new');
    } catch (err: any) {
      setError(err.message || 'Failed to setup workspace.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 font-sans selection:bg-[#FF6B4A]/20 selection:text-[#15112B]"
      style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
    >
      <div className="max-w-2xl mx-auto w-full">
        {/* Brand header */}
        <div className="text-center mb-8">
          <Link to="/" className="inline-block mb-3">
            <BrandLogo variant="light" />
          </Link>
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#15112B] mt-2">
            Configure Your Business Workspace
          </h2>
          <p className="text-sm text-[#5B586F] mt-1">
            Step {step} of 2 &bull; Tells your AI agents exactly how to represent your company
          </p>

          {/* Progress bar */}
          <div className="mt-4 flex gap-2 justify-center">
            <div className={`h-1.5 w-24 rounded-full transition-all ${step >= 1 ? 'bg-[#15112B]' : 'bg-[#E3E4EA]'}`} />
            <div className={`h-1.5 w-24 rounded-full transition-all ${step >= 2 ? 'bg-[#15112B]' : 'bg-[#E3E4EA]'}`} />
          </div>
        </div>

        {/* Card */}
        <div className="bg-white rounded-xl border border-[#E3E4EA] p-8 sm:p-10 shadow-sm">
          {error && (
            <div className="mb-6 p-3.5 rounded-lg bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            {step === 1 && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    What is your business name? <span className="text-[#FF6B4A]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Apex Dental Clinic, Lumina Apparel, FlowSaaS"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                  <span className="text-xs text-[#5B586F] mt-1 block">
                    This is how your agents identify your brand to customers.
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      What industry are you in?
                    </label>
                    <select
                      value={industry}
                      onChange={(e) => setIndustry(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                    >
                      {industries.map((ind) => (
                        <option key={ind} value={ind}>
                          {ind}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      Primary Automation Goal
                    </label>
                    <select
                      value={primaryGoal}
                      onChange={(e) => setPrimaryGoal(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                    >
                      {goals.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    Website URL (optional)
                  </label>
                  <input
                    type="text"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    placeholder="https://yourcompany.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    Who is your primary customer / audience?
                  </label>
                  <input
                    type="text"
                    value={targetAudience}
                    onChange={(e) => setTargetAudience(e.target.value)}
                    placeholder="e.g. Local patients seeking cosmetic dental care, B2B software engineers"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    What are your core products, services, or procedures?
                  </label>
                  <textarea
                    rows={2}
                    value={coreOfferings}
                    onChange={(e) => setCoreOfferings(e.target.value)}
                    placeholder="e.g. Teeth whitening, root canals, Invisalign, pediatric dental exams"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    Key Company Policies (returns, cancellations, booking rules)
                  </label>
                  <textarea
                    rows={2}
                    value={keyPolicies}
                    onChange={(e) => setKeyPolicies(e.target.value)}
                    placeholder="e.g. 24-hour cancellation notice required; emergency appointments accepted; 30-day refund window"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      Brand Tone of Voice
                    </label>
                    <select
                      value={tone}
                      onChange={(e) => setTone(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                    >
                      {tones.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                      Preferred Default Language
                    </label>
                    <select
                      value={preferredLanguage}
                      onChange={(e) => setPreferredLanguage(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                    >
                      <option value="English">English</option>
                      <option value="Hindi">Hindi</option>
                      <option value="Spanish">Spanish</option>
                      <option value="French">French</option>
                      <option value="German">German</option>
                      <option value="Multilingual">Multilingual</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                    Customer Support Email
                  </label>
                  <input
                    type="email"
                    pattern={EMAIL_PATTERN}
                    title="Enter a valid email address (e.g. support@yourcompany.com)"
                    value={escalationContact}
                    onChange={(e) => setEscalationContact(e.target.value)}
                    placeholder="e.g. support@yourcompany.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                  />
                  <span className="text-xs text-[#5B586F] mt-1 block">
                    Your agent strictly falls back to this contact whenever an answer is outside its approved knowledge.
                  </span>
                </div>
              </>
            )}

            <div className="pt-4 flex items-center justify-between border-t border-[#E3E4EA]">
              {step > 1 ? (
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-4 py-2.5 rounded-md border border-[#E3E4EA] text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
                >
                  Back
                </button>
              ) : (
                <div />
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-md bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer disabled:opacity-50 shadow-sm"
              >
                {isSubmitting ? (
                  'Configuring Workspace...'
                ) : step === 1 ? (
                  <>
                    Next Step <ArrowRight className="w-3.5 h-3.5" />
                  </>
                ) : (
                  'Complete Setup & Build Agent'
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
