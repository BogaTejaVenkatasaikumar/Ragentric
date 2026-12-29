import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { apiRequest, clearApiCache } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const AcceptInvitePage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, isLoading, refreshUser } = useAuth();
  const token = (searchParams.get('token') || '').trim();

  const [status, setStatus] = useState<'idle' | 'accepting' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (isLoading) return;
    if (!token) {
      setStatus('error');
      setMessage('Missing invitation token. Please open the full link from your email.');
      return;
    }
    if (!user) {
      const next = encodeURIComponent(`/accept-invite?token=${token}`);
      navigate(`/login?redirect=${next}`, { replace: true });
      return;
    }
    if (status !== 'idle') return;

    const accept = async () => {
      setStatus('accepting');
      try {
        const res = await apiRequest<{ ok: boolean; company_id: string; role: string }>(
          '/companies/invites/accept',
          {
            method: 'POST',
            body: JSON.stringify({ token }),
          }
        );
        localStorage.setItem('ragentric_workspace_id', res.company_id);
        clearApiCache();
        await refreshUser();
        setStatus('done');
        setMessage(`Joined workspace as ${res.role}. Redirecting...`);
        setTimeout(() => navigate('/dashboard', { replace: true }), 900);
      } catch (err: any) {
        setStatus('error');
        setMessage(err?.message || 'Unable to accept this invitation.');
      }
    };
    accept();
  }, [isLoading, user, token, status, navigate, refreshUser]);

  return (
    <div className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col items-center justify-center p-6 font-sans">
      <div className="mb-6">
        <Link to="/">
          <BrandLogo />
        </Link>
      </div>
      <div className="max-w-md w-full rounded-3xl bg-white border border-[#E3E4EA] p-8 shadow-sm text-center space-y-4">
        {status === 'done' ? (
          <CheckCircle2 className="w-10 h-10 text-[#178A5B] mx-auto" />
        ) : status === 'error' ? (
          <AlertCircle className="w-10 h-10 text-[#E5532F] mx-auto" />
        ) : (
          <Loader2 className="w-10 h-10 text-[#15112B] mx-auto animate-spin" />
        )}
        <h1 className="text-xl font-bold font-heading text-[#15112B]">
          {status === 'done'
            ? 'Invitation Accepted'
            : status === 'error'
            ? 'Invitation Error'
            : 'Accepting Workspace Invite...'}
        </h1>
        <p className="text-xs text-[#5B586F]">{message || 'Please wait while we verify your invite token.'}</p>
        {status === 'error' && (
          <Link
            to="/dashboard"
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition"
          >
            Go to Dashboard
          </Link>
        )}
      </div>
    </div>
  );
};
