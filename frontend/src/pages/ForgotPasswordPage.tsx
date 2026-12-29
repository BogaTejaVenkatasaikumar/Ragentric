import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Mail, AlertCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { BrandLogo } from '../components/BrandLogo';

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedEmail = email.trim();
    if (!normalizedEmail) return;

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw new Error(error.message);
      setEmail(normalizedEmail);
      setSent(true);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to send reset email. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (sent) {
    return (
      <div
        className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8"
        style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
      >
        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center bg-white p-8 sm:p-10 rounded-xl border border-[#E3E4EA] shadow-sm">
          <div className="w-14 h-14 rounded-full bg-[#FFF6F3] border border-[#F6CFC3] flex items-center justify-center mx-auto mb-5">
            <Mail className="w-6 h-6 text-[#FF6B4A]" />
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-[#15112B] mb-2">Check your inbox</h2>
          <p className="text-sm text-[#5B586F] leading-relaxed">
            We sent a password reset link to <span className="font-semibold text-[#15112B]">{email}</span>.<br />
            Click the link in that email to set a new password.
          </p>
          <p className="mt-4 text-xs text-[#5B586F]">Didn't get it? Check your spam folder or try again.</p>
          <button
            type="button"
            onClick={() => {
              setSent(false);
              setErrorMsg(null);
            }}
            className="mt-6 text-xs font-semibold text-[#FF6B4A] hover:underline cursor-pointer"
          >
            Try a different email
          </button>
          <div className="mt-6 pt-4 border-t border-[#E3E4EA]">
            <Link to="/login" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15112B] hover:text-[#FF6B4A] transition">
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign in
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8"
      style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
    >
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <Link to="/" className="inline-flex items-center gap-2 mb-6">
          <BrandLogo variant="light" />
        </Link>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 sm:px-10 rounded-xl border border-[#E3E4EA] shadow-sm">
          <div className="mb-6">
            <h2 className="text-2xl font-semibold tracking-tight text-[#15112B]">Reset your password</h2>
            <p className="mt-1 text-sm text-[#5B586F]">
              Enter your email and we'll send you a secure reset link.
            </p>
          </div>

          {errorMsg && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form className="space-y-4" onSubmit={handleRequestReset}>
            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Email Address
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

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full mt-4 flex items-center justify-center gap-2 py-3 px-4 rounded-md bg-[#15112B] text-white text-sm font-semibold hover:bg-[#2D2750] transition disabled:opacity-50 cursor-pointer shadow-sm"
            >
              {isSubmitting ? 'Sending link...' : 'Send Reset Link'}
            </button>
          </form>

          <div className="mt-6 pt-4 border-t border-[#E3E4EA] text-center">
            <Link
              to="/login"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B586F] hover:text-[#15112B] transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign in
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};
