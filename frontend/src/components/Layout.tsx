import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Home,
  Bot,
  BarChart3,
  Shield,
  LogOut,
  Building2,
  ChevronRight,
  PlusCircle,
  ExternalLink,
  Globe,
  Settings as SettingsIcon,
  ArrowRightToLine,
  ArrowLeftToLine,
  Sparkles,
  Crown,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, clearApiCache } from '../api/client';
import { BrandLogo } from './BrandLogo';
import { prefetchRouteByPath } from '../lib/routePrefetch';

interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  plan?: string;
  role: string;
  logo_url?: string | null;
}

const SIDEBAR_STORAGE_KEY = 'ragentric_sidebar_collapsed';

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, company, logout, refreshUser } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [company?.logo_url]);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setWorkspaces([]);
      return;
    }
    apiRequest<WorkspaceSummary[]>('/companies/mine')
      .then((list) => {
        if (active && Array.isArray(list)) {
          setWorkspaces(list);
        }
      })
      .catch(() => {
        // Non-fatal: switcher simply stays hidden if endpoint unavailable
      });
    return () => {
      active = false;
    };
  }, [user?.id, company?.id]);

  // Always light theme — force white background and remove any stale dark preference
  useEffect(() => {
    document.documentElement.style.backgroundColor = '#F5F5F8';
    document.body.style.backgroundColor = '#F5F5F8';
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
    document.body.classList.remove('dark');
    document.body.classList.add('light');
    localStorage.removeItem('agentforge_theme');
  }, []);

  const toggleSidebar = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleWorkspaceSwitch = async (nextId: string) => {
    if (!nextId || nextId === company?.id) return;
    try {
      localStorage.setItem('ragentric_workspace_id', nextId);
    } catch {
      // Ignore storage errors
    }
    clearApiCache();
    await refreshUser();
    setMobileOpen(false);
    navigate('/dashboard');
  };

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  const isGrowth = company?.plan === 'growth';
  const isPro = company?.plan === 'pro' || isGrowth;
  const planBadgeShort = isGrowth ? 'GRW' : isPro ? 'PRO' : 'FREE';
  const planBadgeLabel = isGrowth ? 'Growth' : isPro ? 'Pro' : 'Free';
  const planCtaLabel = isGrowth
    ? 'GROWTH PLAN ACTIVE'
    : isPro
    ? 'PRO PLAN ACTIVE'
    : 'UPGRADE TO PRO';

  const navItems = [
    { label: 'Overview', path: '/dashboard', icon: Home },
    { label: 'Create AI Agent', path: '/agents/new', icon: Bot, badgeDot: true },
    { label: 'AI Usage & Billing', path: '/dashboard/usage', icon: BarChart3 },
  ];

  const isActive = (path: string) => location.pathname === path;
  const activeClass = 'bg-[#E9E9F0] text-[#15112B] font-semibold shadow-2xs';
  const inactiveClass = 'text-[#5B586F] hover:bg-[#F5F5F8] hover:text-[#15112B]';

  const userInitial = user?.full_name ? user.full_name[0].toUpperCase() : 'U';
  const workspaceInitial = company?.name ? company.name[0].toUpperCase() : 'W';

  const renderSidebarContent = (collapsed: boolean, isMobile: boolean) => (
    <>
      <div className="flex flex-col flex-1 overflow-y-auto overflow-x-hidden">
        {/* Brand header */}
        <div
          className={`h-16 border-b border-[#E3E4EA] flex items-center shrink-0 ${
            collapsed ? 'justify-center px-2' : 'justify-between px-5'
          }`}
        >
          <Link to="/dashboard" className="flex items-center gap-2.5 group" title="Ragentric Dashboard">
            <BrandLogo
              variant="light"
              markOnly={collapsed}
              className="transition-transform duration-200 group-hover:scale-105"
            />
          </Link>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="p-1.5 rounded-lg text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Workspace avatar, switcher & plan badge */}
        <div className={`border-b border-[#E3E4EA] ${collapsed ? 'py-3.5 px-2 flex justify-center' : 'p-4 space-y-2'}`}>
          {collapsed ? (
            <Link
              to="/dashboard/settings"
              title={`${company?.name || 'My Workspace'} (${planBadgeLabel})`}
              className="relative inline-flex items-center justify-center group"
            >
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[#15112B] to-[#3B336B] text-white font-bold text-sm flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform overflow-hidden border border-[#E3E4EA]">
                {company?.logo_url && !logoFailed ? (
                  <img
                    src={company.logo_url}
                    alt={company.name || 'Workspace logo'}
                    className="w-full h-full object-cover bg-white"
                    onError={() => setLogoFailed(true)}
                  />
                ) : (
                  workspaceInitial
                )}
              </div>
              <span
                className={`absolute -bottom-1.5 px-1.5 py-0.2 rounded text-[9px] font-bold uppercase tracking-wider leading-tight shadow-xs ${
                  isPro ? 'bg-[#0F7B4B] text-white' : 'bg-[#64748B] text-white'
                }`}
              >
                {planBadgeShort}
              </span>
            </Link>
          ) : (
            <>
              <Link
                to="/dashboard/settings"
                title="Workspace Settings"
                className="px-3.5 py-2.5 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] hover:border-[#D0D1DC] transition-colors flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 overflow-hidden">
                  {company?.logo_url && !logoFailed ? (
                    <img
                      src={company.logo_url}
                      alt={company.name || 'Workspace logo'}
                      className="w-6 h-6 rounded-full object-cover bg-white border border-[#E3E4EA] shrink-0"
                      onError={() => setLogoFailed(true)}
                    />
                  ) : (
                    <Building2 className="w-4 h-4 shrink-0 text-[#15112B]" />
                  )}
                  <span className="text-xs font-semibold truncate text-[#15112B]">
                    {company?.name || 'My Workspace'}
                  </span>
                </div>
                <span
                  className={`text-[10px] font-mono px-2 py-0.5 rounded-full uppercase tracking-wider font-bold shrink-0 ${
                    isPro
                      ? 'bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]'
                      : 'bg-white text-[#5B586F] border border-[#E3E4EA]'
                  }`}
                >
                  {planBadgeLabel}
                </span>
              </Link>
              {workspaces.length > 1 && (
                <select
                  aria-label="Switch workspace"
                  value={company?.id || ''}
                  onChange={(e) => handleWorkspaceSwitch(e.target.value)}
                  className="w-full px-3 py-1.5 text-[11px] font-medium rounded-lg border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] cursor-pointer"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name} ({ws.role})
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>

        {/* Nav links */}
        <nav
          aria-label="Sidebar navigation"
          className={`flex-1 py-4 space-y-1.5 ${collapsed ? 'px-2.5 flex flex-col items-center' : 'px-3'}`}
        >
          {!collapsed && (
            <div className="pb-1 px-3">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8A879D]">
                Workspace
              </span>
            </div>
          )}

          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.path);
            return (
              <Link
                key={item.path}
                to={item.path}
                title={item.label}
                onMouseEnter={() => prefetchRouteByPath(item.path)}
                onFocus={() => prefetchRouteByPath(item.path)}
                className={`relative group flex items-center transition-all duration-150 ${
                  collapsed
                    ? 'w-11 h-11 justify-center rounded-xl'
                    : 'gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium w-full'
                } ${active ? activeClass : inactiveClass}`}
              >
                <Icon className={`${collapsed ? 'w-[19px] h-[19px]' : 'w-4 h-4'} shrink-0`} />
                {!collapsed && <span className="truncate">{item.label}</span>}
                {item.badgeDot && (
                  <span
                    className={`${
                      collapsed ? 'absolute top-2 right-2 w-2 h-2' : 'ml-auto w-2 h-2'
                    } rounded-full bg-[#FF6B4A]`}
                  />
                )}
              </Link>
            );
          })}

          {user?.is_platform_admin && (
            <Link
              to="/admin/templates"
              title="Template Manager"
              className={`flex items-center transition-all duration-150 ${
                collapsed
                  ? 'w-11 h-11 justify-center rounded-xl'
                  : 'gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium w-full'
              } ${location.pathname.startsWith('/admin') ? activeClass : inactiveClass}`}
            >
              <Shield className={`${collapsed ? 'w-[19px] h-[19px]' : 'w-4 h-4'} shrink-0`} />
              {!collapsed && <span className="truncate">Template Manager</span>}
            </Link>
          )}

          <Link
            to="/"
            target="_blank"
            rel="noopener noreferrer"
            title="Public Website"
            className={`flex items-center transition-all duration-150 ${
              collapsed
                ? 'w-11 h-11 justify-center rounded-xl'
                : 'justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium w-full'
            } ${inactiveClass}`}
          >
            <span className="flex items-center gap-3">
              <Globe className={`${collapsed ? 'w-[19px] h-[19px]' : 'w-4 h-4'} shrink-0`} />
              {!collapsed && <span>Public Website</span>}
            </span>
            {!collapsed && <ExternalLink className="w-3 h-3 opacity-60" />}
          </Link>

          {/* Expand / Collapse toggle (desktop only) */}
          {!isMobile && (
            <div className={`pt-3 ${collapsed ? 'w-full flex justify-center' : ''}`}>
              <button
                type="button"
                onClick={toggleSidebar}
                title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className={`flex items-center transition-all duration-150 cursor-pointer text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8] ${
                  collapsed
                    ? 'w-11 h-11 justify-center rounded-xl'
                    : 'gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium w-full'
                }`}
              >
                {collapsed ? (
                  <ArrowRightToLine className="w-[19px] h-[19px] shrink-0" />
                ) : (
                  <>
                    <ArrowLeftToLine className="w-4 h-4 shrink-0" />
                    <span>Collapse Sidebar</span>
                  </>
                )}
              </button>
            </div>
          )}
        </nav>
      </div>

      {/* Pinned Settings + User footer & plan CTA */}
      <div className="bg-white shrink-0">
        <div className={`border-t border-[#E3E4EA] py-2 ${collapsed ? 'px-2.5 flex justify-center' : 'px-3'}`}>
          <Link
            to="/dashboard/settings"
            title="Settings"
            onMouseEnter={() => prefetchRouteByPath('/dashboard/settings')}
            onFocus={() => prefetchRouteByPath('/dashboard/settings')}
            className={`flex items-center transition-all duration-150 ${
              collapsed
                ? 'w-11 h-11 justify-center rounded-xl'
                : 'gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium w-full'
            } ${isActive('/dashboard/settings') ? activeClass : inactiveClass}`}
          >
            <SettingsIcon className={`${collapsed ? 'w-[19px] h-[19px]' : 'w-4 h-4'} shrink-0`} />
            {!collapsed && <span className="truncate">Settings</span>}
          </Link>
        </div>

        <div className="border-t border-[#E3E4EA]">
        <div className={`${collapsed ? 'py-3 px-2 flex flex-col items-center gap-2.5' : 'px-4 py-3'}`}>
          {collapsed ? (
            <>
              <div
                title={`${user?.full_name || 'User'} (${user?.email || ''})`}
                className="w-9 h-9 rounded-full bg-[#15112B] text-white font-bold text-xs flex items-center justify-center shadow-2xs"
              >
                {userInitial}
              </div>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Log out"
                className="w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8]"
                title="Log out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 overflow-hidden">
                <div className="w-8 h-8 rounded-full bg-[#15112B] text-white font-bold text-xs flex items-center justify-center shrink-0">
                  {userInitial}
                </div>
                <div className="overflow-hidden">
                  <div className="text-xs font-semibold truncate text-[#15112B]">
                    {user?.full_name}
                  </div>
                  <div className="text-[11px] truncate text-[#5B586F]">{user?.email}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Log out"
                className="p-1.5 rounded-lg transition-colors cursor-pointer text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8]"
                title="Log out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div className={`border-t border-[#E3E4EA] ${collapsed ? 'p-2.5 flex justify-center' : 'p-3'}`}>
          <Link
            to="/dashboard/usage"
            title={planCtaLabel}
            className={`flex items-center justify-center gap-1.5 rounded-lg text-white font-bold tracking-wider transition-colors shadow-xs ${
              isPro
                ? 'bg-[#0F7B4B] hover:bg-[#0C653D]'
                : 'bg-[#FF6B4A] hover:bg-[#E05335]'
            } ${collapsed ? 'w-12 py-1.5 text-[11px]' : 'w-full py-2 px-3 text-xs'}`}
          >
            {collapsed ? (
              <span>{planBadgeShort}</span>
            ) : (
              <>
                {isPro ? <Crown className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>{planCtaLabel}</span>
              </>
            )}
          </Link>
        </div>
        </div>
      </div>
    </>
  );

  return (
    <div
      className="h-screen flex overflow-hidden font-sans bg-[#F5F5F8] text-[#15112B]"
      style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-[#15112B] focus:text-white focus:text-xs focus:font-semibold"
      >
        Skip to content
      </a>

      {/* ── Desktop Sidebar ───────────────────────────────────────── */}
      <aside
        className={`hidden md:flex ${
          isCollapsed ? 'w-[74px]' : 'w-64'
        } h-full border-r border-[#E3E4EA] flex-col justify-between shrink-0 shadow-xs bg-white transition-all duration-200 ease-in-out select-none`}
      >
        {renderSidebarContent(isCollapsed, false)}
      </aside>

      {/* ── Mobile Slide-Over Drawer ──────────────────────────────── */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-[#15112B]/40 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full border-r border-[#E3E4EA] flex flex-col justify-between bg-white shadow-xl">
            {renderSidebarContent(false, true)}
          </aside>
        </div>
      )}

      {/* ── Main content ──────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top header bar */}
        <header className="h-16 border-b border-[#E3E4EA] px-4 sm:px-8 flex items-center justify-between gap-2 shadow-xs bg-white shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 text-sm min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 -ml-1 rounded-lg text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="hidden sm:inline text-[#5B586F] truncate">{company?.name || 'Workspace'}</span>
            <ChevronRight className="hidden sm:inline w-4 h-4 text-[#8E8B9F] shrink-0" />
            <span className="font-semibold capitalize text-[#15112B] truncate">
              {location.pathname.split('/')[2] || 'Dashboard'}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/agents/new"
              onMouseEnter={() => prefetchRouteByPath('/agents/new')}
              onFocus={() => prefetchRouteByPath('/agents/new')}
              className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-xs"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Create Agent</span>
              <span className="sm:hidden">New</span>
            </Link>
          </div>
        </header>

        {/* Page content */}
        <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto bg-[#F5F5F8] relative focus:outline-none">
          <div className="relative z-10 p-4 sm:p-6 lg:p-8 min-h-full">{children}</div>
        </main>
      </div>
    </div>
  );
};
