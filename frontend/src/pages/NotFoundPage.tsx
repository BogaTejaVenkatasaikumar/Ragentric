import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Compass } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';

export const NotFoundPage: React.FC = () => (
  <div className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex flex-col font-sans">
    <header className="bg-white border-b border-[#E3E4EA]">
      <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
        <Link to="/" aria-label="Ragentric Home">
          <BrandLogo />
        </Link>
        <Link
          to="/dashboard"
          className="text-xs font-semibold text-[#5B586F] hover:text-[#15112B] transition"
        >
          Console
        </Link>
      </div>
    </header>
    <main className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-3xl bg-white border border-[#E3E4EA] p-10 text-center shadow-sm space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-[#FFF6F3] border border-[#F6CFC3] flex items-center justify-center mx-auto">
          <Compass className="w-7 h-7 text-[#FF6B4A]" />
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-mono uppercase tracking-widest text-[#FF6B4A] font-semibold">404</p>
          <h1 className="text-2xl font-bold font-heading text-[#15112B]">Page Not Found</h1>
          <p className="text-xs text-[#5B586F] leading-relaxed">
            The page you’re looking for doesn’t exist or may have moved.
          </p>
        </div>
        <div className="flex items-center justify-center gap-3 pt-2">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </Link>
        </div>
      </div>
    </main>
  </div>
);
