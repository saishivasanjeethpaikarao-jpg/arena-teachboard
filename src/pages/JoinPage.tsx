import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, Smartphone } from 'lucide-react';
import { ArenaLogo } from '../components/ArenaLogo';
import { Footer } from '../components/Footer';

interface JoinPageProps {
  onNavigate: (path: string) => void;
}

export const JoinPage: React.FC<JoinPageProps> = ({ onNavigate }) => {
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length < 4) {
      setJoinError('Enter the 6-character room code shown on the laptop.');
      return;
    }
    setJoining(true);
    setJoinError(null);
    try {
      const res = await fetch(`/api/rooms/${cleaned}`);
      if (!res.ok) {
        setJoinError('Room not found. Check the code on your laptop screen.');
        setJoining(false);
        return;
      }
      onNavigate(`/room/${cleaned}?role=phone`);
    } catch {
      setJoinError('Could not connect to server.');
      setJoining(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#FBFBFA] text-[#111111]">
      <header className="border-b border-[#EAEAEA] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <ArenaLogo />
          <button
            onClick={() => onNavigate('/')}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EAEAEA] bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-xl border border-[#EAEAEA] bg-white p-7 shadow-[0_2px_16px_rgba(0,0,0,0.03)]">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#7E03FC] text-white">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold text-[#111111]">
                Join from Phone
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
                className="font-mono-code mt-1.5 w-full rounded-lg border border-[#EAEAEA] bg-[#F7F6F3] px-4 py-3.5 text-center text-2xl font-bold tracking-[0.25em] text-[#111111] uppercase outline-none transition focus:border-[#7E03FC] focus:bg-white"
              />
            </div>

            {joinError && (
              <p className="rounded-lg bg-[#FDEBEC] px-3 py-2 text-xs font-medium text-[#9F2F2D]">
                {joinError}
              </p>
            )}

            <button
              type="submit"
              disabled={joining}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#111111] px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
            >
              {joining ? 'Connecting...' : 'Open Phone Whiteboard'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
};
