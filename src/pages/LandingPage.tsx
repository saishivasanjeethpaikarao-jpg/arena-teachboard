import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowRight,
  Crosshair,
  Download,
  FileUp,
  Grid,
  Layers,
  Library,
  Lock,
  Minus,
  Plus,
  QrCode,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import { ArenaLogo } from '../components/ArenaLogo';
import { AppleBottomNav, getGuestJoinDockItems } from '../components/AppleBottomNav';
import { Footer } from '../components/Footer';
import { useToast } from '../components/ToastProvider';
import { getSupabaseClient } from '../lib/supabase';

interface LandingPageProps {
  googleConfigured: boolean;
  supabaseConfig?: {
    configured: boolean;
    url: string | null;
    anonKey: string | null;
  };
  authPromptMessage?: string | null;
  onAuthSuccess: () => Promise<void>;
  onNavigate: (path: string) => void;
}

const FAQS = [
  {
    q: 'Does my phone need an app or Google login?',
    a: 'No. Only the teacher signs in with Google on the laptop so rooms, PDFs, and annotations save to your account. On your phone, just scan the QR code or enter the 6-letter room code in any browser.',
  },
  {
    q: 'Does it work over different Wi-Fi or mobile networks?',
    a: 'Yes. When hosted online, the QR code and join link use the public HTTPS domain so your phone on 4G/5G and your laptop on classroom Wi-Fi stay synced in under a second.',
  },
  {
    q: 'Can I upload PowerPoint (.pptx) as well as PDF?',
    a: 'Yes. PDFs render directly at full fidelity, and .pptx decks or PNG/JPG images are converted automatically into locked slides you can annotate and export.',
  },
  {
    q: 'How do students get the notes after class?',
    a: 'Click Download PDF anytime during or after the lesson. All your pen, highlighter, and margin notes are baked onto the slides as a shareable PDF.',
  },
];

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export const LandingPage: React.FC<LandingPageProps> = ({
  googleConfigured,
  supabaseConfig,
  authPromptMessage,
  onAuthSuccess,
  onNavigate,
}) => {
  const { toast } = useToast();
  const [showLocalModal, setShowLocalModal] = useState(false);
  const [demoName, setDemoName] = useState('Teacher');
  const [demoEmail, setDemoEmail] = useState('teacher@arenaai.in');
  const [signingIn, setSigningIn] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [oauthError, setOauthError] = useState<string | null>(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return (
      searchParams.get('error_description') ||
      hashParams.get('error_description') ||
      searchParams.get('authError') ||
      null
    );
  });

  const handleGoogleLogin = async () => {
    if (supabaseConfig?.configured) {
      const supabase = getSupabaseClient(supabaseConfig.url, supabaseConfig.anonKey);
      if (supabase) {
        await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.href,
          },
        });
        return;
      }
    }
    if (googleConfigured) {
      window.location.href = '/auth/google';
    } else {
      setShowLocalModal(true);
    }
  };

  const handleLocalSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    try {
      const res = await fetch('/api/auth/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: demoName, email: demoEmail }),
      });
      if (res.ok) {
        setShowLocalModal(false);
        toast.success('Signed In', `Welcome to Arena Teach Board, ${demoName}!`);
        await onAuthSuccess();
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error('Sign-In Failed', data.error || 'Could not sign in.');
      }
    } catch {
      toast.error('Connection Error', 'Could not reach sign-in server.');
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FBFBFA] pb-24 text-[#111111]">
      {/* Subtle ambient glow */}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[420px]"
        style={{
          background:
            'radial-gradient(ellipse 70% 50% at 50% 0%, rgba(126,3,252,0.06), transparent)',
        }}
      />

      {/* Sticky Minimalist Header */}
      <header className="sticky top-0 z-40 border-b border-[#EAEAEA] bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <ArenaLogo />

          <nav className="hidden items-center gap-7 text-xs font-medium text-slate-600 md:flex">
            <a href="#features" className="transition hover:text-[#111111]">
              Features
            </a>
            <a href="#how-it-works" className="transition hover:text-[#111111]">
              How It Works
            </a>
            <a href="#faq" className="transition hover:text-[#111111]">
              FAQ
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={() => onNavigate('/join')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#EAEAEA] bg-white px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-700 transition hover:bg-slate-50 sm:px-3.5"
            >
              <Smartphone className="h-3.5 w-3.5 text-[#7E03FC]" />
              <span className="hidden sm:inline">Join via Code</span>
              <span className="sm:hidden">Join</span>
            </button>
            <button
              onClick={handleGoogleLogin}
              className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-[#111111] px-3.5 py-2 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-slate-800 active:scale-[0.98] sm:px-4"
            >
              <GoogleIcon />
              <span className="hidden sm:inline">Sign in with Google</span>
              <span className="sm:hidden">Sign in</span>
            </button>
          </div>
        </div>
      </header>

      {(authPromptMessage || oauthError) && (
        <div className="flex items-center justify-center gap-3 border-b border-[#7E03FC]/20 bg-[#7E03FC]/5 px-4 py-2.5 text-center text-xs font-medium text-[#7E03FC]">
          <span>{oauthError || authPromptMessage}</span>
          {oauthError && (
            <button
              onClick={() => {
                setOauthError(null);
                window.history.replaceState({}, '', window.location.pathname);
              }}
              className="cursor-pointer underline"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Hero Section */}
      <section className="relative mx-auto max-w-6xl px-4 pt-14 pb-20 sm:px-6 sm:pt-20 sm:pb-24">
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="mx-auto max-w-3xl text-center"
        >
          <span className="inline-flex items-center gap-2 rounded-full border border-[#EAEAEA] bg-white px-3.5 py-1 text-[11px] font-semibold tracking-wide text-slate-600">
            <span className="h-2 w-2 rounded-full bg-[#7E03FC]" />
            ARENA AI TEACH BOARD • ARENAAI.IN
          </span>

          <h1 className="font-display mt-6 text-4xl font-bold tracking-[-0.03em] text-[#111111] sm:text-6xl sm:leading-[1.06]">
            Your phone is the{' '}
            <span className="font-serif-editorial text-5xl font-normal italic text-[#7E03FC] sm:text-7xl">
              pen.
            </span>{' '}
            Your laptop is the stage.
          </h1>

          <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-[#787774] sm:text-lg">
            Upload your lecture PDF or PPTX, scan a QR code on your phone, and write
            live on locked slides or grid margins — built for live classes and
            screen-recorded lessons.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={handleGoogleLogin}
              className="inline-flex cursor-pointer items-center gap-2.5 rounded-lg bg-[#7E03FC] px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-[#6902D4] active:scale-[0.98]"
            >
              <GoogleIcon />
              Continue with Google
              <ArrowRight className="h-4 w-4" />
            </button>

            <button
              onClick={() => onNavigate('/join')}
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#EAEAEA] bg-white px-5 py-3.5 text-sm font-semibold text-[#111111] transition hover:bg-slate-50"
            >
              <Smartphone className="h-4 w-4 text-slate-500" />
              Join Room on Phone
            </button>
          </div>

          <p className="mt-3 text-xs text-slate-400">
            Teacher Google sign-in saves all your rooms &amp; library • Phone joins with
            zero login
          </p>
        </motion.div>

        {/* Faux-OS Window Preview */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
          className="mx-auto mt-14 max-w-5xl"
        >
          <div className="overflow-hidden rounded-xl border border-[#EAEAEA] bg-white shadow-[0_2px_20px_rgba(0,0,0,0.04)]">
            {/* Window Chrome */}
            <div className="flex items-center justify-between border-b border-[#EAEAEA] bg-[#F7F6F3] px-4 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
              </div>
              <span className="font-mono-code text-[11px] text-slate-500">
                arenaai.in/room/K7M9PQ • Live Teaching Session
              </span>
              <span className="rounded-full bg-[#EDF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#346538]">
                Phone Synced
              </span>
            </div>

            {/* Canvas Stage Mockup */}
            <div
              className="relative grid gap-6 p-6 sm:p-10 md:grid-cols-12"
              style={{
                backgroundColor: '#ffffff',
                backgroundImage:
                  'linear-gradient(to right, rgba(148,163,184,0.2) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.2) 1px, transparent 1px)',
                backgroundSize: '28px 28px',
              }}
            >
              {/* Locked Slide */}
              <div className="relative rounded-lg border border-dashed border-slate-400/70 bg-white p-6 md:col-span-8">
                <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-white">
                  <Lock className="h-2.5 w-2.5 text-amber-400" />
                  Locked Slide
                </span>
                <h3 className="font-display mt-3 text-lg font-bold text-slate-900">
                  Lecture 04: Electromagnetic Induction
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                  Faraday&apos;s Law states that the induced EMF equals the negative rate of
                  change of magnetic flux through the loop.
                </p>
                {/* Simulated live annotation */}
                <svg
                  viewBox="0 0 360 80"
                  className="mt-4 h-16 w-full"
                  fill="none"
                >
                  <path
                    d="M12 48 C 60 12, 110 65, 165 30 S 260 18, 340 44"
                    stroke="#7E03FC"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                  />
                  <rect
                    x="180"
                    y="16"
                    width="95"
                    height="24"
                    rx="4"
                    fill="#F59E0B"
                    fillOpacity="0.3"
                  />
                </svg>
              </div>

              {/* Phone Companion Card */}
              <div className="flex flex-col justify-between rounded-xl border border-[#EAEAEA] bg-slate-950 p-4 text-white md:col-span-4">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="font-mono-code text-white">K7M9PQ</span>
                  <span>Phone Touch</span>
                </div>
                <div className="my-4 rounded-lg bg-white/5 p-3 text-center text-xs text-slate-300">
                  Write with finger, highlight formulas, or point with Laser
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-center text-[10px] font-medium">
                  <span className="rounded-md bg-[#7E03FC] py-1.5 text-white">Pen</span>
                  <span className="rounded-md bg-white/10 py-1.5">Mark</span>
                  <span className="rounded-md bg-white/10 py-1.5">Laser</span>
                  <span className="rounded-md bg-white/10 py-1.5">Undo</span>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </section>

      {/* Bento Feature Grid */}
      <section id="features" className="border-t border-[#EAEAEA] bg-white py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="max-w-xl">
            <span className="font-mono-code text-[11px] font-semibold uppercase tracking-widest text-[#7E03FC]">
              Built for Teaching
            </span>
            <h2 className="font-display mt-2 text-2xl font-bold tracking-tight text-[#111111] sm:text-4xl">
              Everything a teacher needs in one quiet workspace.
            </h2>
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-12">
            {[
              {
                span: 'md:col-span-7',
                icon: Smartphone,
                badge: 'Real-Time Sync',
                badgeBg: 'bg-[#E1F3FE] text-[#1F6C9F]',
                title: 'Draw on your phone, appear on laptop in <1s',
                desc: 'Use Pen, Highlighter, Laser Pointer, Eraser, 6 colors, and 3 stroke sizes with zero app install on your phone.',
              },
              {
                span: 'md:col-span-5',
                icon: Grid,
                badge: 'Canvas Settings',
                badgeBg: 'bg-[#FBF3DB] text-[#956400]',
                title: 'On Canvas margins or Full Slide',
                desc: 'Lock your PDF or PPTX onto Grid, Dots, Ruled, Graph, or Blackboard paper so you always have room for side notes.',
              },
              {
                span: 'md:col-span-5',
                icon: Library,
                badge: 'Cloud Library',
                badgeBg: 'bg-[#EDF3EC] text-[#346538]',
                title: 'Saved Rooms & File Library',
                desc: 'Every room, PDF, PPTX, and image stays saved in your Google account so you can resume any lecture anytime.',
              },
              {
                span: 'md:col-span-7',
                icon: Download,
                badge: 'For Students',
                badgeBg: 'bg-[#FDEBEC] text-[#9F2F2D]',
                title: 'Export Annotated PDF & Record Lessons',
                desc: 'Record screen + voice directly from the browser, then download the annotated PDF to share with your students.',
              },
            ].map((item) => (
              <div
                key={item.title}
                className={`${item.span} rounded-xl border border-[#EAEAEA] bg-[#FBFBFA] p-7 transition hover:bg-white`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#EAEAEA] bg-white text-[#7E03FC]">
                    <item.icon className="h-5 w-5" />
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${item.badgeBg}`}
                  >
                    {item.badge}
                  </span>
                </div>
                <h3 className="font-display mt-5 text-lg font-bold text-[#111111]">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-[#787774]">
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="border-t border-[#EAEAEA] bg-[#F7F6F3] py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#111111] sm:text-3xl">
            Ready in 30 seconds
          </h2>
          <div className="mt-8 grid gap-5 sm:grid-cols-3">
            {[
              {
                icon: FileUp,
                step: '01',
                title: 'Sign in & Upload',
                desc: 'Log in with Google on your laptop, create a room, and upload any PDF, PPTX, or image.',
              },
              {
                icon: QrCode,
                step: '02',
                title: 'Scan on Phone',
                desc: 'Point your phone camera at the QR code — works across Wi-Fi and mobile networks.',
              },
              {
                icon: Crosshair,
                step: '03',
                title: 'Teach & Share',
                desc: 'Write live, use the laser pointer, record in Present mode, and export the annotated PDF.',
              },
            ].map((s) => (
              <div
                key={s.step}
                className="rounded-xl border border-[#EAEAEA] bg-white p-6"
              >
                <span className="font-mono-code text-xs font-bold text-[#7E03FC]">
                  {s.step}
                </span>
                <h3 className="font-display mt-3 text-base font-bold text-[#111111]">
                  {s.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#787774]">
                  {s.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ Section */}
      <section id="faq" className="border-t border-[#EAEAEA] bg-white py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6">
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#111111] sm:text-3xl">
            Frequently asked questions
          </h2>

          <div className="mt-8 divide-y divide-[#EAEAEA] border-t border-b border-[#EAEAEA]">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="py-4">
                  <button
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="flex w-full cursor-pointer items-center justify-between gap-4 text-left"
                  >
                    <span className="text-sm font-semibold text-[#111111] sm:text-base">
                      {item.q}
                    </span>
                    {isOpen ? (
                      <Minus className="h-4 w-4 shrink-0 text-slate-500" />
                    ) : (
                      <Plus className="h-4 w-4 shrink-0 text-slate-500" />
                    )}
                  </button>
                  {isOpen && (
                    <p className="mt-2.5 pr-8 text-sm leading-relaxed text-[#787774]">
                      {item.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <Footer onNavigate={onNavigate} />

      {/* Local / Google OAuth Fallback Modal */}
      <AnimatePresence>
        {showLocalModal && (
          <motion.div
            key="local-signin-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
            onClick={() => setShowLocalModal(false)}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-xl border border-[#EAEAEA] bg-white p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <GoogleIcon />
                  <h3 className="font-display text-base font-bold text-[#111111]">
                    Sign in with Google
                  </h3>
                </div>
                <button
                  onClick={() => setShowLocalModal(false)}
                  className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#787774]">
                Google OAuth activates automatically when{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-700">
                  GOOGLE_CLIENT_ID
                </code>{' '}
                and{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-700">
                  GOOGLE_CLIENT_SECRET
                </code>{' '}
                are set. Sign in below for local preview:
              </p>

              <form onSubmit={handleLocalSignIn} className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Teacher Name
                  </label>
                  <input
                    type="text"
                    required
                    value={demoName}
                    onChange={(e) => setDemoName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEA] px-3 py-2 text-sm outline-none focus:border-[#7E03FC]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Google Email
                  </label>
                  <input
                    type="email"
                    required
                    value={demoEmail}
                    onChange={(e) => setDemoEmail(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEA] px-3 py-2 text-sm outline-none focus:border-[#7E03FC]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={signingIn}
                  className="w-full cursor-pointer rounded-lg bg-[#7E03FC] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#6902D4]"
                >
                  {signingIn ? 'Signing in...' : 'Continue as Teacher'}
                </button>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AppleBottomNav
        activeId="home"
        onSelect={(id) => {
          if (id === 'join') onNavigate('/join');
        }}
        items={getGuestJoinDockItems()}
      />
    </div>
  );
};
