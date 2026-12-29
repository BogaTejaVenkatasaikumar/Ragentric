import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { BrandLogo } from '../components/BrandLogo';

export const ResetPasswordPage: React.FC = () => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hasValidSession, setHasValidSession] = useState<boolean | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let isMounted = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return;
      if (event === 'PASSWORD_RECOVERY' || (session && event === 'SIGNED_IN')) {
        setHasValidSession(true);
      }
    });

    const verifyRecoverySession = async () => {
      try {
        const searchParams = new URLSearchParams(window.location.search);

        // 1. PKCE authorization code (?code=...)
        const code = searchParams.get('code');
        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (!isMounted) return;
          if (!error) {
            setHasValidSession(true);
            return;
          }
        }

        // 2. Token hash OTP verification (?token_hash=...&type=recovery)
        const tokenHash = searchParams.get('token_hash');
        if (tokenHash) {
          const type = (searchParams.get('type') as 'recovery' | 'email') || 'recovery';
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type,
          });
          if (!isMounted) return;
          if (!error) {
            setHasValidSession(true);
            return;
          }
        }

        // 3. Existing active session
        const { data: { session } } = await supabase.auth.getSession();
        if (!isMounted) return;
        if (session) {
          setHasValidSession(true);
          return;
        }

        // 4. Implicit hash fragment (#access_token=...&refresh_token=...)
        const hash = window.location.hash;
        if (hash && hash.includes('access_token')) {
          const params = new URLSearchParams(hash.replace(/^#/, ''));
          const accessToken = params.get('access_token');
          const refreshToken = params.get('refresh_token');
          if (accessToken) {
            const { error } = await supabase.auth.setSession({
              access_token: accessToken,
              refresh_token: refreshToken || '',
            });
            if (!isMounted) return;
            if (!error) {
              setHasValidSession(true);
              return;
            }
          }
        }

        // All checks completed with no valid recovery session
        if (isMounted) {
          setHasValidSession((prev) => (prev === true ? true : false));
        }
      } catch {
        if (isMounted) {
          setHasValidSession((prev) => (prev === true ? true : false));
        }
      }
    };

    verifyRecoverySession();

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        throw new Error(error.message);
      }

      setSuccess(true);
      setTimeout(() => {
        navigate('/login');
      }, 2500);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update password. Please try requesting a new link.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (success) {
    return (
      <div
        className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8"
        style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
      >
        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center bg-white p-8 sm:p-10 rounded-xl border border-[#E3E4EA] shadow-sm">
          <div className="w-14 h-14 rounded-full bg-[#EAF6EE] border border-[#B8E3CA] flex items-center justify-center mx-auto mb-5">
            <CheckCircle2 className="w-7 h-7 text-[#178A5B]" />
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-[#15112B] mb-2">Password Updated!</h2>
          <p className="text-sm text-[#5B586F] leading-relaxed">
            Your password has been successfully reset. Redirecting you to sign in...
          </p>
          <div className="mt-6 pt-4 border-t border-[#E3E4EA]">
            <Link
              to="/login"
              className="inline-flex items-center justify-center w-full py-2.5 px-4 rounded-md bg-[#15112B] text-white text-sm font-semibold hover:bg-[#2D2750] transition"
            >
              Sign In Now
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
            <h2 className="text-2xl font-semibold tracking-tight text-[#15112B]">Create New Password</h2>
            <p className="mt-1 text-sm text-[#5B586F]">
              Enter and confirm your new secure password.
            </p>
          </div>

          {hasValidSession === false && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs font-medium flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
                <span>Your reset link has expired or is invalid.</span>
              </div>
              <Link to="/forgot-password" className="underline font-semibold ml-6">
                Request a new password reset link &rarr;
              </Link>
            </div>
          )}

          {errorMsg && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FFF6F3] border border-[#F6CFC3] text-[#E5532F] text-xs font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E5532F]" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form className="space-y-4" onSubmit={handleResetPassword}>
            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                New Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5B586F] hover:text-[#15112B] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Confirm New Password
              </label>
              <div className="relative">
                <input
                  type={showConfirmPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm rounded-md border border-[#E3E4EA] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] transition"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5B586F] hover:text-[#15112B] cursor-pointer"
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting || hasValidSession === null}
              className="w-full mt-4 flex items-center justify-center gap-2 py-3 px-4 rounded-md bg-[#15112B] text-white text-sm font-semibold hover:bg-[#2D2750] transition disabled:opacity-50 cursor-pointer shadow-sm"
            >
              {hasValidSession === null
                ? 'Verifying reset link...'
                : isSubmitting
                ? 'Updating password...'
                : 'Update Password'}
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
