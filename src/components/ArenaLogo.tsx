import React from 'react';

interface ArenaLogoProps {
  compact?: boolean;
  dark?: boolean;
}

export const ArenaLogo: React.FC<ArenaLogoProps> = ({ compact = false, dark = false }) => {
  return (
    <div className="flex shrink-0 items-center gap-2.5 select-none">
      {/* Official Arena AI Emblem */}
      <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0B0B0F] shadow-sm ring-1 ring-white/10">
        <svg viewBox="0 0 100 100" className="h-6 w-6" fill="none">
          <defs>
            <linearGradient id="arenaPurpleGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#B86BFF" />
              <stop offset="50%" stopColor="#7E03FC" />
              <stop offset="100%" stopColor="#5B00C4" />
            </linearGradient>
          </defs>
          <path
            d="M42 14 H58 L86 84 H68 C63 72 57 67 50 67 C43 67 37 72 32 84 H14 L42 14 Z M50 32 L40 57 C43 55.5 46.5 55 50 55 C53.5 55 57 55.5 60 57 L50 32 Z"
            fill="url(#arenaPurpleGrad)"
          />
          <path d="M44 73 H56 L60 84 H40 L44 73 Z" fill="url(#arenaPurpleGrad)" />
        </svg>
      </div>

      {!compact && (
        <div className="flex flex-col leading-none">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={`font-display text-base font-bold tracking-tight whitespace-nowrap ${
                dark ? 'text-white' : 'text-[#111111]'
              }`}
            >
              Arena AI
            </span>
            <span className="hidden rounded-md bg-[#7E03FC]/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap text-[#7E03FC] xs:inline-block sm:inline-block">
              Teach Board
            </span>
          </div>
          <span
            className={`mt-0.5 text-[10px] whitespace-nowrap ${
              dark ? 'text-slate-400' : 'text-slate-500'
            }`}
          >
            arenaai.in
          </span>
        </div>
      )}
    </div>
  );
};
