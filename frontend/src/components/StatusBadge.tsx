import React from 'react';
import { CheckCircle2, Clock, AlertCircle, PlayCircle, PauseCircle, Sparkles } from 'lucide-react';

interface StatusBadgeProps {
  status: string;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, className = '' }) => {
  switch (status.toLowerCase()) {
    case 'published':
    case 'active':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA] ${className}`}>
          <span className="w-1.5 h-1.5 rounded-full bg-[#178A5B] animate-pulse"></span>
          Published & Online
        </span>
      );
    case 'ready':
    case 'ready_to_test':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] ${className}`}>
          <PlayCircle className="w-3 h-3 text-[#2563EB]" />
          Ready to Test
        </span>
      );
    case 'ready_to_publish':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#F5F3FF] text-[#7C3AED] border border-[#DDD6FE] ${className}`}>
          <CheckCircle2 className="w-3 h-3 text-[#7C3AED]" />
          Ready to Publish
        </span>
      );
    case 'processing':
    case 'pending':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FEF3C7] text-[#D97706] border border-[#FDE68A] ${className}`}>
          <Clock className="w-3 h-3 text-[#D97706] animate-spin" />
          Processing
        </span>
      );
    case 'paused':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#F1F5F9] text-[#64748B] border border-[#E2E8F0] ${className}`}>
          <PauseCircle className="w-3 h-3 text-[#64748B]" />
          Paused
        </span>
      );
    case 'failed':
    case 'revoked':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FFF6F3] text-[#E5532F] border border-[#F6CFC3] ${className}`}>
          <AlertCircle className="w-3 h-3 text-[#E5532F]" />
          {status.charAt(0).toUpperCase() + status.slice(1)}
        </span>
      );
    case 'coming_soon':
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FFF6F3] text-[#FF6B4A] border border-[#FF6B4A]/30 ${className}`}>
          <Sparkles className="w-3 h-3 text-[#FF6B4A]" />
          Coming Soon
        </span>
      );
    default: // 'draft'
      return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0] ${className}`}>
          Draft
        </span>
      );
  }
};
