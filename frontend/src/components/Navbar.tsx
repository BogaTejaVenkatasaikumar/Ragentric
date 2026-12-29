import React, { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X, LayoutDashboard, Shield, LogOut, ArrowRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { BrandLogo } from './BrandLogo';

interface NavbarProps {
  variant?: 'dark' | 'light';
}

export const Navbar: React.FC<NavbarProps> = ({ variant = 'dark' }) => {
  const { user, company, logout } = useAuth();
  const location = useLocation();
  const [isScrolled, setIsScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isLight = variant === 'light';

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, location.hash]);

  const navLinks = [
    { label: 'How it Works', href: '/#how' },
    { label: 'Integrations', href: '/#integrations' },
    { label: 'API Architecture', href: '/api-architecture' },
    { label: 'Use Cases', href: '/#use-cases' },
    { label: 'Pricing & ROI', href: '/#pricing' },
    { label: 'FAQ', href: '/#faq' },
  ];

  const headerClass = isLight
    ? `sticky top-0 left-0 right-0 z-50 transition-all duration-300 font-sans ${
        isScrolled
          ? 'bg-white/95 backdrop-blur-md border-b border-[#E3E4EA] shadow-xs'
          : 'bg-white/90 backdrop-blur-md border-b border-[#E3E4EA]'
      }`
    : `fixed top-0 left-0 right-0 z-50 transition-all duration-300 font-sans ${
        isScrolled
          ? 'bg-[#15112B]/90 backdrop-blur-md border-b border-white/10 shadow-[0_4px_30px_rgba(0,0,0,0.4)]'
          : 'bg-transparent border-b border-transparent'
      }`;

  return (
    <header className={headerClass}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between">
        {/* Brand Logo */}
        <Link to="/" className="flex items-center gap-3 group">
          <BrandLogo variant={isLight ? 'light' : 'dark'} className="transition-transform duration-300 group-hover:scale-105" />
        </Link>

        {/* Desktop Navigation Links */}
        <nav className={`hidden lg:flex items-center gap-8 text-[14px] font-medium ${isLight ? 'text-[#5B586F]' : 'text-[#94A3B8]'}`}>
          {navLinks.map((link) => (
            <Link
              key={link.label}
              to={link.href}
              className={`${isLight ? 'hover:text-[#15112B] after:bg-[#FF6B4A]' : 'hover:text-white after:bg-[#FF6B4A]'} transition-colors duration-200 relative py-1 hover:after:w-full after:w-0 after:h-[2px] after:absolute after:bottom-0 after:left-0 after:transition-all after:duration-300`}
            >
              {link.label}
            </Link>
          ))}
          {user?.is_platform_admin && (
            <Link
              to="/admin"
              className={`inline-flex items-center gap-1.5 font-medium transition-colors ${isLight ? 'text-[#FF6B4A] hover:text-[#15112B]' : 'text-[#FF8A6B] hover:text-white'}`}
            >
              <Shield className="w-3.5 h-3.5" />
              Admin
            </Link>
          )}
        </nav>

        {/* Right CTA / Auth Buttons */}
        <div className="hidden sm:flex items-center gap-4">
          {user ? (
            <div className="flex items-center gap-3">
              <Link
                to={company ? '/dashboard' : '/onboarding'}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#15112B] hover:bg-[#FF6B4A] text-white text-sm font-semibold transition-colors shadow-xs"
              >
                <LayoutDashboard className="w-4 h-4" />
                {company ? 'Console' : 'Onboard Workspace'}
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              <button
                type="button"
                onClick={() => logout()}
                aria-label="Log out"
                className={`p-2 rounded-xl transition-colors cursor-pointer ${isLight ? 'text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8]' : 'text-[#94A3B8] hover:text-white hover:bg-white/[0.06]'}`}
                title="Log out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Link
                to="/login"
                className={`text-[14px] font-medium px-3 py-2 transition-colors ${isLight ? 'text-[#5B586F] hover:text-[#15112B]' : 'text-[#94A3B8] hover:text-white'}`}
              >
                Sign in
              </Link>
              <Link
                to="/signup"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#15112B] hover:bg-[#FF6B4A] text-white text-sm font-semibold transition-colors shadow-xs"
              >
                Get Started
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}
        </div>

        {/* Mobile menu hamburger toggle */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className={`lg:hidden p-2 rounded-xl transition-colors cursor-pointer ${isLight ? 'text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8]' : 'text-[#94A3B8] hover:text-white hover:bg-white/[0.06]'}`}
          aria-label="Toggle menu"
        >
          {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>

      {/* Mobile Drawer Menu */}
      {mobileMenuOpen && (
        <div className={`lg:hidden px-6 py-6 backdrop-blur-xl border-b animate-in fade-in duration-200 ${isLight ? 'bg-white/95 border-[#E3E4EA]' : 'bg-[#15112B]/95 border-white/10'}`}>
          <nav className={`flex flex-col gap-4 text-base font-medium ${isLight ? 'text-[#5B586F]' : 'text-[#94A3B8]'}`}>
            {navLinks.map((link) => (
              <Link
                key={link.label}
                to={link.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`py-1 transition-colors ${isLight ? 'hover:text-[#15112B]' : 'hover:text-white'}`}
              >
                {link.label}
              </Link>
            ))}
            {user?.is_platform_admin && (
              <Link
                to="/admin"
                onClick={() => setMobileMenuOpen(false)}
                className={`py-1 transition-colors flex items-center gap-2 ${isLight ? 'text-[#FF6B4A] hover:text-[#15112B]' : 'text-[#FF8A6B] hover:text-white'}`}
              >
                <Shield className="w-4 h-4" />
                Admin Portal
              </Link>
            )}
            <div className={`pt-4 border-t flex flex-col gap-3 ${isLight ? 'border-[#E3E4EA]' : 'border-white/[0.08]'}`}>
              {user ? (
                <>
                  <Link
                    to={company ? '/dashboard' : '/onboarding'}
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full text-center py-3 rounded-xl bg-[#15112B] hover:bg-[#2D2750] text-white font-medium shadow-sm transition-colors"
                  >
                    Open Console
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full text-center py-2.5 text-sm ${isLight ? 'text-[#5B586F] hover:text-[#15112B]' : 'text-[#94A3B8] hover:text-white'}`}
                  >
                    Sign out
                  </button>
                </>
              ) : (
                <>
                  <Link
                    to="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className={`w-full text-center py-2.5 text-sm font-medium rounded-xl ${isLight ? 'text-[#15112B] hover:bg-[#F5F5F8]' : 'text-white hover:bg-white/[0.04]'}`}
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/signup"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full text-center py-3 rounded-xl bg-[#FF6B4A] hover:bg-[#E05335] text-white font-medium shadow-sm transition-colors"
                  >
                    Get Started Free
                  </Link>
                </>
              )}
            </div>
          </nav>
        </div>
      )}
    </header>
  );
};
