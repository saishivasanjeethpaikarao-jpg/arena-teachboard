import React, { Suspense, lazy, useEffect, useState, useCallback } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ToastProvider } from './components/ToastProvider';
import { trackEvent } from './lib/analytics';
import { getSupabaseClient } from './lib/supabase';
import type { AuthUser, WorkspaceTab } from './types';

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
      <div className="flex items-center gap-2.5 rounded-full border border-slate-200/80 bg-white px-4 py-2 shadow-sm">
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#7E03FC]" />
        Loading Arena AI Teach Board...
      </div>
    </div>
  );
}

function resolveWorkspaceTab(url: URL): WorkspaceTab {
  const firstSegment = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
  if (firstSegment === 'library' || firstSegment === 'join' || firstSegment === 'profile') {
    return firstSegment;
  }
  const tabParam = url.searchParams.get('tab')?.toLowerCase();
  if (tabParam === 'library' || tabParam === 'join' || tabParam === 'profile') {
    return tabParam;
  }
  return 'rooms';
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

  let routeKey = 'landing';
  let pageNode: React.ReactNode = null;

  if (pathParts[0] === 'join') {
    routeKey = 'join';
    pageNode = (
      <JoinPage user={user} onNavigate={navigate} />
    );
  } else if (pathParts[0] === 'room' && pathParts[1]) {
    const code = pathParts[1].toUpperCase();
    const roleParam = url.searchParams.get('role');
    const isSmallTouchScreen =
      typeof window !== 'undefined' &&
      window.innerWidth < 640 &&
      'ontouchstart' in window &&
      roleParam !== 'laptop';

    if (roleParam === 'phone' || isSmallTouchScreen) {
      routeKey = `phone-${code}`;
      pageNode = <PhoneRoom code={code} onNavigate={navigate} />;
    } else if (!authLoaded) {
      routeKey = 'loading';
      pageNode = <LoadingScreen />;
    } else if (!user) {
      routeKey = `landing-room-${code}`;
      pageNode = (
        <LandingPage
          googleConfigured={googleConfigured}
          supabaseConfig={supabaseConfig}
          authPromptMessage={`Sign in with Google to open Room ${code} on your laptop.`}
          onAuthSuccess={fetchAuth}
          onNavigate={navigate}
        />
      );
    } else {
      routeKey = `laptop-${code}`;
      pageNode = <LaptopRoom code={code} onNavigate={navigate} />;
    }
  } else if (!authLoaded) {
    routeKey = 'loading';
    pageNode = <LoadingScreen />;
  } else if (!user) {
    routeKey = 'landing';
    pageNode = (
      <LandingPage
        googleConfigured={googleConfigured}
        supabaseConfig={supabaseConfig}
        onAuthSuccess={fetchAuth}
        onNavigate={navigate}
      />
    );
  } else {
    routeKey = 'workspace';
    pageNode = (
      <HomePage
        user={user}
        initialTab={resolveWorkspaceTab(url)}
        onUserUpdated={setUser}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <Suspense fallback={<LoadingScreen />}>
          <AnimatePresence mode="wait">
            <motion.div
              key={routeKey}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="min-h-screen"
            >
              {pageNode}
            </motion.div>
          </AnimatePresence>
        </Suspense>
      </ToastProvider>
    </MotionConfig>
  );
}

export default App;
