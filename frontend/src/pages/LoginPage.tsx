import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { BrandLogo } from '../components/BrandLogo';

export const LoginPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const rawRedirect = searchParams.get('redirect') || '';
  const redirectUrl =
    rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '/dashboard';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const authData = await login(email.trim(), password);
      if (authData?.company) {
        navigate(redirectUrl);
      } else {
        navigate('/onboarding');
      }
    } catch (err: any) {
      setError(err.message || 'Invalid email or password. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col md:flex-row font-sans selection:bg-[#FF6B4A]/20 selection:text-[#15112B]"
      style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
    >
      {/* Left Hero Panel */}
      <div className="hidden md:flex md:w-[42%] lg:w-[40%] relative flex-col justify-between p-12 lg:p-16 overflow-hidden bg-[#15112B] text-white">
        <div
          className="absolute inset-0 opacity-10 pointer-events-none"
          style={{
            backgroundImage: `radial-gradient(rgba(255, 255, 255, 0.4) 1px, transparent 1px)`,
            backgroundSize: '24px 24px',
          }}
        />

        <div className="relative z-10">
          <Link to="/" className="inline-flex items-center gap-3 group">
            <BrandLogo variant="dark" className="transition-transform group-hover:scale-105" />
          </Link>
        </div>

        <div className="relative z-10 my-auto py-12 max-w-sm">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 text-white text-xs font-medium mb-6 border border-white/10">
            <span className="w-2 h-2 rounded-full bg-[#FF6B4A]" />
            Ragentric 2.0 Platform
          </div>

          <h1 className="text-3xl sm:text-4xl lg:text-[40px] font-semibold tracking-tight leading-[1.12] text-white">
            Build your AI <br />
            agent backend <br />
            on Ragentric.
          </h1>
          <p className="mt-4 text-sm text-[#B8B5CC] leading-relaxed">
            Autonomous AI agents grounded in your documents and company knowledge with sub-second response delivery.
          </p>

          <div className="mt-10 grid grid-cols-3 gap-4 border-t border-white/15 pt-6">
            <div>
              <div className="text-xl font-bold text-white">&lt;1s</div>
              <div className="text-[11px] text-[#B8B5CC]">Response latency</div>
            </div>
            <div>
              <div className="text-xl font-bold text-[#FF6B4A]">100%</div>
              <div className="text-[11px] text-[#B8B5CC]">Doc grounded</div>
            </div>
            <div>
              <div className="text-xl font-bold text-white">0</div>
              <div className="text-[11px] text-[#B8B5CC]">Prompts needed</div>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-xs text-[#8E8B9F] flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#178A5B]" />
          <span>SHA-256 multi-tenant isolation active</span>
        </div>
      </div>

      {/* Right Authentication Form */}
      <div className="flex-1 flex flex-col justify-between p-6 sm:p-12 lg:p-16 max-w-xl mx-auto w-full bg-white">
        <div className="flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-xs font-medium text-[#5B586F] hover:text-[#15112B] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Link>
          <div className="md:hidden">
            <Link to="/" className="inline-flex items-center">
              <BrandLogo variant="light" />
            </Link>
          </div>
        </div>

        <div className="my-auto py-8 sm:py-12 max-w-sm w-full mx-auto">
          <div className="mb-8">
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#15112B]">
              Log in to your account
            </h2>
            <p className="mt-2 text-sm text-[#5B586F]">
              Enter your credentials to access your workspace.
            </p>
          </div>

          {error && (
            <div className="mb-6 p-3.5 rounded-lg bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
              <span>{error}</span>
            </div>
          )}

          <form className="space-y-4" onSubmit={handleSubmit}>
            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full px-3.5 py-2.5 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-semibold text-[#15112B]">
                  Password
                </label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-[#FF6B4A] hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5B586F] hover:text-[#15112B] transition cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full flex justify-center items-center gap-2 py-3 px-4 rounded-md text-sm font-semibold text-white bg-[#15112B] hover:bg-[#2D2750] transition disabled:opacity-50 cursor-pointer shadow-sm"
              >
                {isSubmitting ? 'Logging in...' : 'Continue'}
              </button>
            </div>
          </form>

          <p className="mt-6 text-xs text-[#5B586F] leading-relaxed">
            By logging in, you agree to our{' '}
            <Link to="/terms" className="underline hover:text-[#15112B]">Terms of Service</Link>{' '}
            and{' '}
            <Link to="/privacy" className="underline hover:text-[#15112B]">Privacy Policy</Link>.
          </p>

          <div className="mt-8 pt-6 border-t border-[#E3E4EA] text-sm text-[#5B586F]">
            Don't have an account?{' '}
            <Link to="/signup" className="font-semibold text-[#15112B] hover:text-[#FF6B4A] ml-1 transition underline">
              Sign up free
            </Link>
          </div>
        </div>

        <div />
      </div>
    </div>
  );
};
