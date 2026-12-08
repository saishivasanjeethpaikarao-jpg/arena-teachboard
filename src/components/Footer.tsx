import React from 'react';
import { ArenaLogo } from './ArenaLogo';

interface FooterProps {
  onNavigate?: (path: string) => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  return (
    <footer className="border-t border-[#EAEAEA] bg-white text-slate-600">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="flex flex-col justify-between gap-8 sm:flex-row sm:items-center">
          <div>
            <ArenaLogo />
            <p className="mt-2.5 max-w-sm text-xs leading-relaxed text-slate-500">
              Live phone-to-laptop teaching whiteboard by Arena AI. Write on your
              phone, present on your laptop, and share annotated PDFs with students.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-slate-600">
            <a
              href="https://arenaai.in"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-[#7E03FC]"
            >
              arenaai.in
            </a>
            {onNavigate && (
              <>
                <button
                  onClick={() => onNavigate('/join')}
                  className="cursor-pointer transition hover:text-[#7E03FC]"
                >
                  Join from Phone
                </button>
                <a
                  href="/#features"
                  className="transition hover:text-[#7E03FC]"
                >
                  Features
                </a>
                <a
                  href="/#how-it-works"
                  className="transition hover:text-[#7E03FC]"
                >
                  How It Works
                </a>
              </>
            )}
          </div>
        </div>

        <div className="mt-8 flex flex-col items-start justify-between gap-2 border-t border-[#EAEAEA] pt-6 text-xs text-slate-500 sm:flex-row sm:items-center">
          <p>&copy; {new Date().getFullYear()} Arena AI (arenaai.in). All rights reserved.</p>
          <p className="font-mono-code text-[11px] text-slate-400">
            Teach Board • Built for Educators
          </p>
        </div>
      </div>
    </footer>
  );
};
