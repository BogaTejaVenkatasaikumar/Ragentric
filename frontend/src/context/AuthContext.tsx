import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { apiRequest, clearApiCache, User, Company } from '../api/client';
import { prefetchWorkspaceRoutes } from '../lib/routePrefetch';

interface AuthContextType {
  user: User | null;
  company: Company | null;
  session: Session | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<{ user: User; company: Company | null }>;
  signup: (email: string, fullName: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  setCompany: (comp: Company | null) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function clearWorkspaceSessionStorage() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith('ragentric_') || k.startsWith('agentforge_'))) {
        sessionStorage.removeItem(k);
      }
    }
  } catch {}
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem('agentforge_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [company, setCompanyState] = useState<Company | null>(() => {
    try {
      const saved = localStorage.getItem('agentforge_company');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const setCompany = (comp: Company | null) => {
    setCompanyState(comp);
    try {
      if (comp) {
        localStorage.setItem('agentforge_company', JSON.stringify(comp));
      } else {
        localStorage.removeItem('agentforge_company');
      }
    } catch {}
  };
  const [session, setSession] = useState<Session | null>(null);
  // Skip blocking auth screen when cached user + token already exist in localStorage
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    try {
      return !(localStorage.getItem('agentforge_user') && localStorage.getItem('agentforge_token'));
    } catch {
      return true;
    }
  });

  const meInFlightRef = useRef<Promise<void> | null>(null);
  const lastTokenSyncedRef = useRef<string | null>(null);

  const syncMe = async (accessToken?: string) => {
    if (meInFlightRef.current) {
      return meInFlightRef.current;
    }
    if (accessToken) {
      localStorage.setItem('agentforge_token', accessToken);
      lastTokenSyncedRef.current = accessToken;
    }
    const task = (async () => {
      try {
        const data = await apiRequest<{ user: User; company: Company | null }>('/auth/me');
        if (data && data.user) {
          setUser(data.user);
          setCompany(data.company);
          localStorage.setItem('agentforge_user', JSON.stringify(data.user));
          prefetchWorkspaceRoutes();
        }
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        const isUnauthorized =
          err?.status === 401 ||
          err?.status === 403 ||
          msg.includes('invalid or expired session') ||
          msg.includes('authentication required') ||
          msg.includes('not authorized');
        if (isUnauthorized) {
          localStorage.removeItem('agentforge_token');
          localStorage.removeItem('agentforge_user');
          localStorage.removeItem('agentforge_company');
          localStorage.removeItem('ragentric_workspace_id');
          clearWorkspaceSessionStorage();
          clearApiCache();
          lastTokenSyncedRef.current = null;
          setUser(null);
          setCompany(null);
          setSession(null);
        } else {
          console.warn('Could not refresh profile from /auth/me, keeping active session:', err);
        }
      } finally {
        setIsLoading(false);
        meInFlightRef.current = null;
      }
    })();
    meInFlightRef.current = task;
    return task;
  };

  const refreshUser = async () => {
    try {
      const { data: { session: currentSession } } = await supabase.auth.getSession();
      if (!currentSession) {
        const savedUser = localStorage.getItem('agentforge_user');
        const savedToken = localStorage.getItem('agentforge_token');
        if (savedUser && savedToken) {
          setIsLoading(false);
          return;
        }
        setUser(null);
        setCompany(null);
        localStorage.removeItem('agentforge_user');
        localStorage.removeItem('agentforge_token');
        clearWorkspaceSessionStorage();
        clearApiCache();
        setSession(null);
        setIsLoading(false);
        return;
      }
      setSession(currentSession);
      await syncMe(currentSession.access_token);
    } catch (err) {
      console.warn('Could not check session, keeping active session:', err);
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (user) {
      prefetchWorkspaceRoutes();
    }
    refreshUser();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, currentSession) => {
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem('agentforge_token');
        localStorage.removeItem('agentforge_user');
        localStorage.removeItem('agentforge_company');
        clearWorkspaceSessionStorage();
        clearApiCache();
        lastTokenSyncedRef.current = null;
        setUser(null);
        setCompany(null);
        setSession(null);
        setIsLoading(false);
        return;
      }

      if (currentSession) {
        setSession(currentSession);
        localStorage.setItem('agentforge_token', currentSession.access_token);
        // Avoid duplicate /auth/me storm fired by INITIAL_SESSION right after refreshUser()
        if (event === 'INITIAL_SESSION') {
          setIsLoading(false);
          return;
        }
        if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || lastTokenSyncedRef.current !== currentSession.access_token) {
          await syncMe(currentSession.access_token);
        }
      }
      setIsLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const login = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    if (!data.session) throw new Error('Login failed — no session returned.');
    clearWorkspaceSessionStorage();
    clearApiCache();
    localStorage.setItem('agentforge_token', data.session.access_token);
    lastTokenSyncedRef.current = data.session.access_token;
    setSession(data.session);
    const profileData = await apiRequest<{ user: User; company: Company | null }>('/auth/me');
    setUser(profileData.user);
    setCompany(profileData.company);
    localStorage.setItem('agentforge_user', JSON.stringify(profileData.user));
    prefetchWorkspaceRoutes();
    return profileData;
  };

  const signup = async (email: string, fullName: string, password: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: `${window.location.origin}/dashboard`,
      },
    });
    if (error) throw new Error(error.message);
    if (!data.session) {
      throw new Error('CHECK_EMAIL');
    }
    clearWorkspaceSessionStorage();
    clearApiCache();
    localStorage.setItem('agentforge_token', data.session.access_token);
    lastTokenSyncedRef.current = data.session.access_token;
    setSession(data.session);
    const profileData = await apiRequest<{ user: User; company: Company | null }>('/auth/me');
    setUser(profileData.user);
    setCompany(profileData.company || null);
    localStorage.setItem('agentforge_user', JSON.stringify(profileData.user));
    prefetchWorkspaceRoutes();
  };

  const logout = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem('agentforge_token');
    localStorage.removeItem('agentforge_user');
    localStorage.removeItem('agentforge_company');
    localStorage.removeItem('ragentric_workspace_id');
    clearWorkspaceSessionStorage();
    clearApiCache();
    lastTokenSyncedRef.current = null;
    setUser(null);
    setCompany(null);
    setSession(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        company,
        session,
        isLoading,
        login,
        signup,
        logout,
        refreshUser,
        setCompany,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
