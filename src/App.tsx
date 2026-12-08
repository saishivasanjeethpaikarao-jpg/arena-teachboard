import React, { Suspense, lazy, useEffect, useState, useCallback } from 'react';
import { trackEvent } from './lib/analytics';
import { getSupabaseClient } from './lib/supabase';
import type { AuthUser } from './types';

const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const JoinPage = lazy(() => import('./pages/JoinPage').then((m) => ({ default: m.JoinPage })));
const LandingPage = lazy(() =>
  import('./pages/LandingPage').then((m) => ({ default: m.LandingPage }))
);
const LaptopRoom = lazy(() =>
  import('./pages/LaptopRoom').then((m) => ({ default: m.LaptopRoom }))
);
const PhoneRoom = lazy(() =>
  import('./pages/PhoneRoom').then((m) => ({ default: m.PhoneRoom }))
);

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FBFBFA] text-xs font-medium text-slate-500">
      Loading Arena AI Teach Board...
    </div>
  );
}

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
                window.history.replaceState(
                  {},
                  '',
                  window.location.pathname + window.location.search
                );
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

  if (pathParts[0] === 'join') {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <JoinPage key={locationKey} onNavigate={navigate} />
      </Suspense>
    );
  }

  if (pathParts[0] === 'room' && pathParts[1]) {
    const code = pathParts[1].toUpperCase();
    const roleParam = url.searchParams.get('role');
    const isSmallTouchScreen =
      typeof window !== 'undefined' &&
      window.innerWidth < 640 &&
      'ontouchstart' in window &&
      roleParam !== 'laptop';

    if (roleParam === 'phone' || isSmallTouchScreen) {
      return (
        <Suspense fallback={<LoadingScreen />}>
          <PhoneRoom key={`${code}-phone`} code={code} onNavigate={navigate} />
        </Suspense>
      );
    }

    if (!authLoaded) {
      return <LoadingScreen />;
    }

    if (!user) {
      return (
        <Suspense fallback={<LoadingScreen />}>
          <LandingPage
            googleConfigured={googleConfigured}
            supabaseConfig={supabaseConfig}
            authPromptMessage={`Sign in with Google to open Room ${code} on your laptop.`}
            onAuthSuccess={fetchAuth}
            onNavigate={navigate}
          />
        </Suspense>
      );
    }

    return (
      <Suspense fallback={<LoadingScreen />}>
        <LaptopRoom key={`${code}-laptop`} code={code} onNavigate={navigate} />
      </Suspense>
    );
  }

  if (!authLoaded) {
    return <LoadingScreen />;
  }

  if (!user) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <LandingPage
          key={`landing-${locationKey}`}
          googleConfigured={googleConfigured}
          supabaseConfig={supabaseConfig}
          onAuthSuccess={fetchAuth}
          onNavigate={navigate}
        />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<LoadingScreen />}>
      <HomePage
        key={`home-${locationKey}`}
        user={user}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    </Suspense>
  );
}

export default App;
