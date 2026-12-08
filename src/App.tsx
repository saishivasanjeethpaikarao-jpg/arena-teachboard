import React, { useEffect, useState, useCallback } from 'react';
import { trackEvent } from './lib/analytics';
import { getSupabaseClient } from './lib/supabase';
import { HomePage } from './pages/HomePage';
import { JoinPage } from './pages/JoinPage';
import { LandingPage } from './pages/LandingPage';
import { LaptopRoom } from './pages/LaptopRoom';
import { PhoneRoom } from './pages/PhoneRoom';
import type { AuthUser } from './types';

export function App() {
  const [locationKey, setLocationKey] = useState(
    () => window.location.pathname + window.location.search
  );
  const [authLoaded, setAuthLoaded] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [googleConfigured, setGoogleConfigured] = useState(false);
  const [supabaseConfig, setSupabaseConfig] = useState<{
    configured: boolean;
    url: string | null;
    anonKey: string | null;
  }>({ configured: false, url: null, anonKey: null });

  const fetchAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json();
      setGoogleConfigured(Boolean(data.googleConfigured));
      const sbCfg = {
        configured: Boolean(data.supabaseConfigured),
        url: data.supabaseUrl || null,
        anonKey: data.supabaseAnonKey || null,
      };
      setSupabaseConfig(sbCfg);

      if (data.user) {
        setUser(data.user);
        return;
      }

      // If returning from Supabase Google OAuth redirect, exchange token for session cookie
      if (sbCfg.configured) {
        const supabase = getSupabaseClient(sbCfg.url, sbCfg.anonKey);
        if (supabase) {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData?.session?.access_token;
          if (token) {
            const exRes = await fetch('/api/auth/supabase', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accessToken: token }),
            });
            if (exRes.ok) {
              const exData = await exRes.json();
              setUser(exData.user || null);
              if (window.location.hash.includes('access_token')) {
                window.history.replaceState({}, '', window.location.pathname + window.location.search);
              }
              return;
            }
          }
        }
      }

      setUser(null);
    } catch {
      setUser(null);
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  useEffect(() => {
    fetchAuth();
  }, [fetchAuth]);

  useEffect(() => {
    trackEvent('page_view');
  }, [locationKey]);

  useEffect(() => {
    const onPopState = () => {
      setLocationKey(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, '', path);
    setLocationKey(window.location.pathname + window.location.search);
  }, []);

  const handleLogout = useCallback(async () => {
    if (supabaseConfig.configured) {
      const supabase = getSupabaseClient(supabaseConfig.url, supabaseConfig.anonKey);
      await supabase?.auth.signOut().catch(() => {});
    }
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    navigate('/');
  }, [navigate, supabaseConfig]);

  const url = new URL(window.location.href);
  const pathParts = url.pathname.split('/').filter(Boolean);

  // Public phone join page (no login required on phone)
  if (pathParts[0] === 'join') {
    return <JoinPage key={locationKey} onNavigate={navigate} />;
  }

  // Room route
  if (pathParts[0] === 'room' && pathParts[1]) {
    const code = pathParts[1].toUpperCase();
    const roleParam = url.searchParams.get('role');
    const isSmallTouchScreen =
      typeof window !== 'undefined' &&
      window.innerWidth < 640 &&
      'ontouchstart' in window &&
      roleParam !== 'laptop';

    // Phone role never requires Google login
    if (roleParam === 'phone' || isSmallTouchScreen) {
      return <PhoneRoom key={`${code}-phone`} code={code} onNavigate={navigate} />;
    }

    // Laptop teacher workspace requires mandatory Google login
    if (!authLoaded) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#FBFBFA] text-xs font-medium text-slate-500">
          Loading Teach Board...
        </div>
      );
    }

    if (!user) {
      return (
        <LandingPage
          googleConfigured={googleConfigured}
          supabaseConfig={supabaseConfig}
          authPromptMessage={`Sign in with Google to open Room ${code} on your laptop.`}
          onAuthSuccess={fetchAuth}
          onNavigate={navigate}
        />
      );
    }

    return <LaptopRoom key={`${code}-laptop`} code={code} onNavigate={navigate} />;
  }

  // Root route: Landing Page when signed out, Teacher Dashboard when signed in
  if (!authLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FBFBFA] text-xs font-medium text-slate-500">
        Loading Teach Board...
      </div>
    );
  }

  if (!user) {
    return (
      <LandingPage
        key={`landing-${locationKey}`}
        googleConfigured={googleConfigured}
        supabaseConfig={supabaseConfig}
        onAuthSuccess={fetchAuth}
        onNavigate={navigate}
      />
    );
  }

  return (
    <HomePage
      key={`home-${locationKey}`}
      user={user}
      onLogout={handleLogout}
      onNavigate={navigate}
    />
  );
}

export default App;
