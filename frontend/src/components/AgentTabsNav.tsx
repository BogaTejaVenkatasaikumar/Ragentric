import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ShoppingBag } from 'lucide-react';
import { apiGetCached, apiRequest, LeadItem } from '../api/client';
import { prefetchRouteByPath } from '../lib/routePrefetch';

interface AgentTabsNavProps {
  agentId: string;
  hasKnowledge?: boolean;
  totalProducts?: number;
  leadsCount?: number;
  compact?: boolean;
}

export const AgentTabsNav: React.FC<AgentTabsNavProps> = ({
  agentId,
  hasKnowledge,
  totalProducts,
  leadsCount: leadsCountProp,
  compact = false,
}) => {
  const { pathname } = useLocation();
  const base = `/dashboard/agents/${agentId}`;

  const [fetchedLeadsCount, setFetchedLeadsCount] = useState<number | null>(() => {
    const cached = apiGetCached<LeadItem[]>(`/agents/${agentId}/leads`);
    return cached ? cached.length : null;
  });

  useEffect(() => {
    let active = true;
    if (!agentId) return;
    if (leadsCountProp == null) {
      apiRequest<LeadItem[]>(`/agents/${agentId}/leads`)
        .then((rows) => {
          if (active && Array.isArray(rows)) setFetchedLeadsCount(rows.length);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [agentId, leadsCountProp]);

  const leadsCount = leadsCountProp ?? fetchedLeadsCount;

  const tabs: { key: string; to: string; label: React.ReactNode; active: boolean }[] = [
    {
      key: 'overview',
      to: base,
      label: 'Overview & Check',
      active: pathname === base || pathname === `${base}/`,
    },
    {
      key: 'knowledge',
      to: `${base}/knowledge`,
      label: hasKnowledge == null ? 'Knowledge' : `Knowledge (${hasKnowledge ? 'Ready' : 'Draft'})`,
      active: pathname.startsWith(`${base}/knowledge`),
    },
    {
      key: 'deploy',
      to: `${base}/deploy`,
      label: 'Put Online (Widget / API)',
      active: pathname.startsWith(`${base}/deploy`),
    },
    {
      key: 'catalog',
      to: `${base}/catalog`,
      label: (
        <span className="inline-flex items-center gap-1.5">
          <ShoppingBag className="w-3.5 h-3.5 text-[#FF6B4A]" />
          <span>Catalog &amp; Store Sync{totalProducts != null ? ` (${totalProducts})` : ''}</span>
        </span>
      ),
      active: pathname.startsWith(`${base}/catalog`),
    },
    {
      key: 'test',
      to: `${base}/test`,
      label: 'Test Playground',
      active: pathname.startsWith(`${base}/test`),
    },
    {
      key: 'leads',
      to: `${base}/leads`,
      label: (
        <span className="inline-flex items-center gap-1.5">
          <span>Leads</span>
          {leadsCount != null && leadsCount > 0 && (
            <span
              className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold leading-none ${
                pathname.startsWith(`${base}/leads`)
                  ? 'bg-white/20 text-white'
                  : 'bg-[#15112B]/10 text-[#15112B]'
              }`}
            >
              {leadsCount > 99 ? '99+' : leadsCount}
            </span>
          )}
        </span>
      ),
      active: pathname.startsWith(`${base}/leads`),
    },
    {
      key: 'conversations',
      to: `${base}/conversations`,
      label: 'Conversations',
      active: pathname.startsWith(`${base}/conversations`),
    },
  ];

  return (
    <nav
      aria-label="Agent sections"
      className={`flex items-center gap-1.5 border-b border-[#E3E4EA] overflow-x-auto text-xs font-medium shrink-0 ${
        compact ? 'pb-2 mb-2' : 'pb-2'
      }`}
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          onMouseEnter={() => prefetchRouteByPath(tab.to)}
          onFocus={() => prefetchRouteByPath(tab.to)}
          aria-current={tab.active ? 'page' : undefined}
          className={`px-3.5 py-2 rounded-xl transition whitespace-nowrap shrink-0 border ${
            tab.active
              ? 'bg-[#15112B] text-white border-[#15112B] font-semibold shadow-sm'
              : 'text-[#5B586F] border-transparent hover:bg-white hover:text-[#15112B] hover:border-[#E3E4EA]'
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
};
