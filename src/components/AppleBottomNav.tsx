import React from 'react';
import { motion } from 'framer-motion';
import { FolderOpen, Home, Library, Smartphone, User } from 'lucide-react';
import type { WorkspaceTab } from '../types';

export interface DockNavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
}

interface AppleBottomNavProps {
  activeId: string;
  onSelect: (id: string) => void;
  items: DockNavItem[];
}

export const AppleBottomNav: React.FC<AppleBottomNavProps> = ({
  activeId,
  onSelect,
  items,
}) => {
  return (
    <nav
      aria-label="Primary bottom navigation"
      className="pointer-events-none fixed right-0 bottom-0 left-0 z-40 flex justify-center px-3 pb-[max(0.85rem,env(safe-area-inset-bottom))]"
    >
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 360, damping: 28 }}
        className="pointer-events-auto flex items-center gap-1 rounded-[28px] border border-slate-200/80 bg-white/85 p-1.5 shadow-[0_16px_42px_-10px_rgba(15,23,42,0.22),0_2px_10px_rgba(126,3,252,0.08)] backdrop-blur-2xl"
      >
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`relative flex min-w-[68px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[22px] px-3.5 py-2 transition-colors sm:min-w-[84px] sm:flex-row sm:gap-2 sm:px-4 sm:py-2.5 ${
                isActive ? 'text-white' : 'text-slate-600 hover:text-[#111111]'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              {isActive && (
                <motion.span
                  layoutId="apple-dock-active-pill"
                  transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                  className="absolute inset-0 rounded-[22px] bg-[#7E03FC] shadow-[0_6px_18px_-4px_rgba(126,3,252,0.55)]"
                />
              )}

              <span className="relative z-10 flex items-center gap-1.5">
                <Icon className="h-[18px] w-[18px] shrink-0 sm:h-4 sm:w-4" />
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold leading-tight ${
                      isActive
                        ? 'bg-white/25 text-white'
                        : 'bg-slate-200/90 text-slate-700'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </span>

              <span className="relative z-10 text-[10px] font-semibold tracking-tight sm:text-xs">
                {item.label}
              </span>
            </button>
          );
        })}
      </motion.div>
    </nav>
  );
};

export function getWorkspaceDockItems(counts: {
  roomsCount?: number;
  libraryCount?: number;
}): DockNavItem[] {
  return [
    { id: 'rooms', label: 'Rooms', icon: FolderOpen, badge: counts.roomsCount },
    { id: 'library', label: 'Library', icon: Library, badge: counts.libraryCount },
    { id: 'join', label: 'Join', icon: Smartphone },
    { id: 'profile', label: 'Profile', icon: User },
  ];
}

export function getGuestJoinDockItems(): DockNavItem[] {
  return [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'join', label: 'Join Room', icon: Smartphone },
  ];
}

export function workspaceTabToPath(tab: WorkspaceTab): string {
  if (tab === 'rooms') return '/';
  return `/?tab=${tab}`;
}
