import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, ArrowRight, QrCode, Smartphone } from 'lucide-react';
import {
  AppleBottomNav,
  getGuestJoinDockItems,
  getWorkspaceDockItems,
  workspaceTabToPath,
} from '../components/AppleBottomNav';
import { ArenaLogo } from '../components/ArenaLogo';
import { Footer } from '../components/Footer';
import { useToast } from '../components/ToastProvider';
import type { AuthUser, WorkspaceTab } from '../types';

interface JoinPageProps {
  user?: AuthUser | null;
  onNavigate: (path: string) => void;
}

export const JoinPage: React.FC<JoinPageProps> = ({ user, onNavigate }) => {
  const { toast } = useToast();
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length < 4) {
      const msg = 'Enter the 6-character room code shown on the laptop.';
      setJoinError(msg);
      toast.error('Invalid Room Code', msg);
      return;
    }
    setJoining(true);
    setJoinError(null);
    try {
      const res = await fetch(`/api/rooms/${cleaned}`);
      if (!res.ok) {
        const msg = 'Room not found. Double-check the code on your laptop screen.';
        setJoinError(msg);
        toast.error('Room Not Found', msg);
        setJoining(false);
        return;
      }
      toast.success(`Joined Room ${cleaned}`, 'Opening your live touch whiteboard...');
      onNavigate(`/room/${cleaned}?role=phone`);
    } catch {
      const msg = 'Could not connect to server. Check your internet connection.';
      setJoinError(msg);
      toast.error('Connection Error', msg);
      setJoining(false);
    }
  };

  const handleBottomNavSelect = (id: string) => {
    if (user) {
      if (id === 'join') return;
      onNavigate(workspaceTabToPath(id as WorkspaceTab));
    } else {
      if (id === 'home') onNavigate('/');
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#FBFBFA] pb-28 text-[#111111]">
      <header className="sticky top-0 z-30 border-b border-[#EAEAEA] bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="cursor-pointer text-left"
          >
            <ArenaLogo />
          </button>
          <button
            onClick={() => onNavigate('/')}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#EAEAEA] bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {user ? 'Workspace' : 'Home'}
          </button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-md rounded-[26px] border border-[#EAEAEA] bg-white p-7 shadow-[0_12px_36px_-12px_rgba(15,23,42,0.08)]"
        >
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#7E03FC] text-white shadow-[0_6px_16px_-4px_rgba(126,3,252,0.45)]">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold text-[#111111]">
                Join Teaching Room
              </h1>
              <p className="text-xs text-[#787774]">
                No sign-in required — enter your 6-letter room code
              </p>
            </div>
          </div>

          <form onSubmit={handleJoinRoom} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="join-room-code"
                className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
              >
                Room Code
              </label>
              <input
                id="join-room-code"
                type="text"
                maxLength={8}
                autoFocus
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(e.target.value.toUpperCase());
                  setJoinError(null);
                }}
                placeholder="K7M9PQ"
                className="font-mono-code mt-1.5 w-full rounded-2xl border border-[#EAEAEA] bg-[#F7F6F3] px-4 py-3.5 text-center text-2xl font-bold tracking-[0.25em] text-[#111111] uppercase outline-none transition focus:border-[#7E03FC] focus:bg-white focus:ring-4 focus:ring-[#7E03FC]/10"
              />
            </div>

            {joinError && (
              <p className="rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-medium text-[#9F2F2D]">
                {joinError}
              </p>
            )}

            <button
              type="submit"
              disabled={joining}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#111111] px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-slate-800 active:scale-[0.98] disabled:opacity-60"
            >
              {joining ? 'Connecting...' : 'Open Phone Whiteboard'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="mt-5 flex items-center gap-2.5 rounded-2xl bg-[#F7F6F3] px-3.5 py-2.5 text-[11px] text-slate-600">
            <QrCode className="h-4 w-4 shrink-0 text-[#7E03FC]" />
            <span>
              Or point your phone camera at the QR code on the laptop screen to join instantly.
            </span>
          </div>
        </motion.div>
      </main>

      <Footer onNavigate={onNavigate} />

      <AppleBottomNav
        activeId="join"
        onSelect={handleBottomNavSelect}
        items={user ? getWorkspaceDockItems({}) : getGuestJoinDockItems()}
      />
    </div>
  );
};
