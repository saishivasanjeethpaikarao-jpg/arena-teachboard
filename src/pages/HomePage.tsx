import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Library,
  List,
  LogOut,
  Mail,
  Monitor,
  PenTool,
  Plus,
  Presentation,
  QrCode,
  Search,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import {
  AppleBottomNav,
  getWorkspaceDockItems,
  workspaceTabToPath,
} from '../components/AppleBottomNav';
import { ArenaLogo } from '../components/ArenaLogo';
import { Footer } from '../components/Footer';
import { useToast } from '../components/ToastProvider';
import { exportAnnotatedPdf } from '../lib/pdfRenderer';
import { loadUserPreferences, saveUserPreferences } from '../lib/preferences';
import type {
  AuthUser,
  CanvasPattern,
  LibraryItem,
  SavedRoomSummary,
  UserPreferences,
  WorkspaceTab,
} from '../types';

interface HomePageProps {
  user: AuthUser;
  initialTab?: WorkspaceTab;
  onUserUpdated?: (user: AuthUser) => void;
  onLogout: () => Promise<void>;
  onNavigate: (path: string) => void;
}

const DEFAULT_QUOTA_BYTES = 500 * 1024 * 1024; // 500 MB

const PATTERN_OPTIONS: { id: CanvasPattern; label: string }[] = [
  { id: 'grid', label: 'Grid' },
  { id: 'plain', label: 'Plain' },
  { id: 'dots', label: 'Dots' },
  { id: 'ruled', label: 'Ruled' },
  { id: 'graph', label: 'Graph' },
  { id: 'blackboard', label: 'Blackboard' },
];

export const HomePage: React.FC<HomePageProps> = ({
  user,
  initialTab = 'rooms',
  onUserUpdated,
  onLogout,
  onNavigate,
}) => {
  const { toast, confirm } = useToast();

  const [activeTab, setActiveTab] = useState<WorkspaceTab>(initialTab);
  const [creating, setCreating] = useState(false);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [savedRooms, setSavedRooms] = useState<SavedRoomSummary[]>([]);
  const [roomSearch, setRoomSearch] = useState('');
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [libraryTotalBytes, setLibraryTotalBytes] = useState(0);
  const [libraryQuotaBytes, setLibraryQuotaBytes] = useState(DEFAULT_QUOTA_BYTES);

  const [libSearch, setLibSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'pdf' | 'pptx' | 'image'>('all');
  const [libView, setLibView] = useState<'grid' | 'list'>('grid');
  const [libUploading, setLibUploading] = useState(false);
  const [downloadingCode, setDownloadingCode] = useState<string | null>(null);
  const libInputRef = useRef<HTMLInputElement>(null);

  // Join tab state
  const [joinCode, setJoinCode] = useState('');
  const [joinRole, setJoinRole] = useState<'phone' | 'laptop'>('phone');
  const [joining, setJoining] = useState(false);

  // Profile tab state
  const [profileNameDraft, setProfileNameDraft] = useState(user.name);
  const [savingProfile, setSavingProfile] = useState(false);
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadUserPreferences());

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setProfileNameDraft(user.name);
  }, [user.name]);

  const switchTab = (next: WorkspaceTab) => {
    setActiveTab(next);
    window.history.replaceState({}, '', workspaceTabToPath(next));
  };

  const loadWorkspaceData = async () => {
    try {
      const [roomsRes, libRes] = await Promise.all([
        fetch('/api/my-rooms'),
        fetch('/api/library'),
      ]);
      if (roomsRes.ok) {
        const roomsData = await roomsRes.json();
        setSavedRooms(roomsData.rooms || []);
      }
      if (libRes.ok) {
        const libData = await libRes.json();
        setLibraryItems(libData.items || []);
        setLibraryTotalBytes(libData.totalBytes || 0);
        if (libData.quotaBytes) {
          setLibraryQuotaBytes(libData.quotaBytes);
        }
      }
    } catch {
      toast.error('Sync Warning', 'Could not refresh saved rooms and Library.');
    } finally {
      setLoadingWorkspace(false);
    }
  };

  useEffect(() => {
    loadWorkspaceData();
  }, []);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const storagePercent = useMemo(() => {
    if (libraryQuotaBytes <= 0) return 0;
    return Math.min(100, Math.round((libraryTotalBytes / libraryQuotaBytes) * 1000) / 10);
  }, [libraryTotalBytes, libraryQuotaBytes]);

  const remainingBytes = Math.max(0, libraryQuotaBytes - libraryTotalBytes);

  const totalStrokes = useMemo(
    () => savedRooms.reduce((sum, r) => sum + (r.strokeCount || 0), 0),
    [savedRooms]
  );

  const handleCreateRoom = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Untitled Lesson',
          canvasSettings: {
            pattern: prefs.defaultPattern,
            layoutMode: prefs.defaultLayoutMode,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.code) {
        toast.error('Could Not Create Room', data.error || 'Please try again.');
        setCreating(false);
        return;
      }
      toast.success(`Room ${data.code} Ready`, 'Upload slides or scan the QR code from your phone.');
      onNavigate(`/room/${data.code}`);
    } catch {
      toast.error('Network Error', 'Unable to reach server while creating a room.');
      setCreating(false);
    }
  };

  const handleDeleteRoom = async (room: SavedRoomSummary) => {
    const ok = await confirm({
      title: `Delete "${room.title}"?`,
      message: `Room ${room.code} and all ${room.strokeCount} annotations will be permanently removed.`,
      confirmLabel: 'Delete Room',
      destructive: true,
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/rooms/${room.code}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error('Delete Failed', data.error || 'Could not remove this room.');
        return;
      }
      setSavedRooms((prev) => prev.filter((r) => r.code !== room.code));
      toast.success('Work Done', `Room ${room.code} deleted.`);
    } catch {
      toast.error('Network Error', 'Failed to delete room.');
    }
  };

  const handleDownloadSavedPdf = async (room: SavedRoomSummary) => {
    if (!room.hasFile || downloadingCode) return;
    setDownloadingCode(room.code);
    try {
      const res = await fetch(`/api/rooms/${room.code}`);
      if (!res.ok) {
        toast.error('Download Failed', 'Could not load room annotations.');
        return;
      }
      const fullRoom = await res.json();
      await exportAnnotatedPdf(
        `/api/rooms/${room.code}/file?v=${fullRoom.fileVersion || 1}`,
        fullRoom.strokesByPage || {},
        room.fileName || `${room.title}.pdf`,
        fullRoom.canvasSettings?.docScale ?? 0.85
      );
      toast.success('PDF Exported', `${room.title} saved cleanly for students.`);
    } catch {
      toast.error('Export Failed', 'Could not generate annotated PDF.');
    } finally {
      setDownloadingCode(null);
    }
  };

  const handleLibraryUpload = async (file: File) => {
    if (file.size > 50 * 1024 * 1024) {
      toast.error('File Too Large', 'Maximum single file size is 50 MB.');
      return;
    }
    setLibUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/library/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) {
        toast.error('Library Upload Failed', data.error || 'Upload failed.');
      } else {
        await loadWorkspaceData();
        toast.success('Added to Library', `${file.name} is ready for any teaching room.`);
      }
    } catch {
      toast.error('Network Error', 'Could not upload to Library.');
    } finally {
      setLibUploading(false);
    }
  };

  const handleDeleteLibraryItem = async (item: LibraryItem) => {
    const ok = await confirm({
      title: `Remove "${item.name}"?`,
      message: `This frees ${formatBytes(item.sizeBytes)} in your Library storage.`,
      confirmLabel: 'Remove File',
      destructive: true,
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/library/${item.id}`, { method: 'DELETE' });
      if (!res.ok) {
        toast.error('Remove Failed', 'Could not remove file from Library.');
        return;
      }
      await loadWorkspaceData();
      toast.success('Work Done', `Removed ${item.name} from Library.`);
    } catch {
      toast.error('Network Error', 'Could not remove file.');
    }
  };

  const handleTeachWithLibraryItem = async (item: LibraryItem) => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          libraryItemId: item.id,
          canvasSettings: {
            pattern: prefs.defaultPattern,
            layoutMode: prefs.defaultLayoutMode,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.code) {
        toast.error('Could Not Open Room', data.error || 'Try again.');
        setCreating(false);
        return;
      }
      toast.success(`Room ${data.code} Created`, `Loaded ${item.name} (${item.totalPages} pages).`);
      onNavigate(`/room/${data.code}`);
    } catch {
      toast.error('Network Error', 'Could not start room from Library.');
      setCreating(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length < 4) {
      toast.error('Invalid Room Code', 'Enter the 6-character code shown on the host screen.');
      return;
    }
    setJoining(true);
    try {
      const res = await fetch(`/api/rooms/${cleaned}`);
      if (!res.ok) {
        toast.error('Room Not Found', `No room found with code ${cleaned}.`);
        setJoining(false);
        return;
      }
      toast.success(`Joined ${cleaned}`, `Opening ${joinRole === 'phone' ? 'Phone Canvas' : 'Laptop Stage'}...`);
      onNavigate(`/room/${cleaned}?role=${joinRole}`);
    } catch {
      toast.error('Connection Error', 'Could not verify room code.');
      setJoining(false);
    }
  };

  const handleSaveProfileName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = profileNameDraft.trim();
    if (trimmed.length < 2) {
      toast.error('Invalid Name', 'Display name must be at least 2 characters.');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await fetch('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json();
      if (!res.ok || !data.user) {
        toast.error('Save Failed', data.error || 'Could not update profile.');
        return;
      }
      onUserUpdated?.(data.user);
      toast.success('Profile Saved', `Updated display name to ${data.user.name}.`);
    } catch {
      toast.error('Network Error', 'Could not update profile right now.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdatePref = <K extends keyof UserPreferences>(
    key: K,
    value: UserPreferences[K]
  ) => {
    const updated = saveUserPreferences({ ...prefs, [key]: value });
    setPrefs(updated);
    toast.success('Preference Saved', 'New teaching rooms will use this default.');
  };

  const handleConfirmLogout = async () => {
    const ok = await confirm({
      title: 'Sign out of Arena Teach Board?',
      message: 'All saved rooms and Library files remain safely stored in your account.',
      confirmLabel: 'Sign Out',
    });
    if (!ok) return;
    await onLogout();
    toast.info('Signed Out', 'You have been signed out safely.');
  };

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    if (!q) return savedRooms;
    return savedRooms.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q) ||
        (r.fileName || '').toLowerCase().includes(q)
    );
  }, [savedRooms, roomSearch]);

  const dockItems = useMemo(
    () =>
      getWorkspaceDockItems({
        roomsCount: savedRooms.length,
        libraryCount: libraryItems.length,
      }),
    [savedRooms.length, libraryItems.length]
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#FBFBFA] pb-28 text-[#111111]">
      {/* Apple-clean Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#EAEAEA]/80 bg-white/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => switchTab('rooms')}
            className="cursor-pointer text-left"
          >
            <ArenaLogo />
          </button>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <button
              onClick={handleCreateRoom}
              disabled={creating}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#7E03FC] px-3.5 py-2 text-xs font-semibold whitespace-nowrap text-white shadow-[0_4px_14px_-4px_rgba(126,3,252,0.5)] transition hover:bg-[#6902D4] active:scale-[0.97] disabled:opacity-60 sm:px-4"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>{creating ? 'Creating...' : 'New Room'}</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('profile')}
              className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-full border p-1 transition sm:py-1 sm:pl-1.5 sm:pr-3 ${
                activeTab === 'profile'
                  ? 'border-[#7E03FC]/40 bg-[#7E03FC]/10'
                  : 'border-[#EAEAEA] bg-[#F7F6F3] hover:bg-slate-100'
              }`}
              title="Open Profile & Preferences"
            >
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  className="h-7 w-7 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7E03FC] text-[11px] font-bold text-white">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="hidden max-w-[130px] truncate text-xs font-semibold text-[#111111] sm:inline">
                {user.name}
              </span>
            </button>

            <button
              onClick={handleConfirmLogout}
              className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#EAEAEA] bg-white text-slate-500 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Animated Section Stage */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <AnimatePresence mode="wait">
          {activeTab === 'rooms' && (
            <motion.section
              key="section-rooms"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Welcome Hero Card */}
              <div className="flex flex-col justify-between gap-4 rounded-[24px] border border-[#EAEAEA] bg-white p-6 shadow-[0_6px_24px_-12px_rgba(15,23,42,0.06)] sm:flex-row sm:items-center">
                <div>
                  <span className="font-mono-code text-[11px] font-semibold uppercase tracking-wider text-[#7E03FC]">
                    Teacher Workspace
                  </span>
                  <h1 className="font-display mt-1 text-2xl font-bold tracking-tight text-[#111111]">
                    Welcome back, {user.name}
                  </h1>
                  <p className="mt-1 text-xs text-[#787774]">
                    {savedRooms.length} saved {savedRooms.length === 1 ? 'room' : 'rooms'} •{' '}
                    {libraryItems.length} library{' '}
                    {libraryItems.length === 1 ? 'file' : 'files'} ({formatBytes(libraryTotalBytes)}{' '}
                    of {formatBytes(libraryQuotaBytes)})
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    onClick={() => switchTab('join')}
                    className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[#EAEAEA] bg-[#F7F6F3] px-4 py-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 active:scale-[0.98]"
                  >
                    <Smartphone className="h-4 w-4 text-[#7E03FC]" />
                    Join Code
                  </button>
                  <button
                    onClick={handleCreateRoom}
                    disabled={creating}
                    className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#111111] px-5 py-3 text-xs font-semibold text-white transition hover:bg-slate-800 active:scale-[0.98] disabled:opacity-60 sm:flex-initial"
                  >
                    <Monitor className="h-4 w-4" />
                    {creating ? 'Creating Room...' : 'Start New Teaching Room'}
                  </button>
                </div>
              </div>

              {/* Saved Rooms Toolbar */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-[#111111]">
                    Saved Rooms
                  </h2>
                  <span className="rounded-full bg-[#7E03FC]/10 px-2.5 py-0.5 text-xs font-bold text-[#7E03FC]">
                    {savedRooms.length}
                  </span>
                </div>

                {savedRooms.length > 0 && (
                  <div className="relative min-w-[210px] flex-1 sm:max-w-xs">
                    <Search className="absolute top-1/2 left-3.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={roomSearch}
                      onChange={(e) => setRoomSearch(e.target.value)}
                      placeholder="Search saved rooms or codes..."
                      className="w-full rounded-2xl border border-[#EAEAEA] bg-white py-2 pr-3 pl-9 text-xs text-[#111111] outline-none transition focus:border-[#7E03FC]"
                    />
                  </div>
                )}
              </div>

              {loadingWorkspace ? (
                <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="h-44 animate-pulse rounded-[22px] border border-[#EAEAEA] bg-white p-5"
                    />
                  ))}
                </div>
              ) : filteredRooms.length === 0 ? (
                <div className="mt-5 rounded-[24px] border border-dashed border-[#EAEAEA] bg-white p-10 text-center">
                  <BookOpen className="mx-auto h-8 w-8 text-slate-400" />
                  <p className="mt-3 text-sm font-semibold text-[#111111]">
                    {savedRooms.length === 0
                      ? 'No saved rooms yet'
                      : 'No rooms match your search'}
                  </p>
                  <p className="mt-1 text-xs text-[#787774]">
                    Click &ldquo;Start New Teaching Room&rdquo; above — slides and live
                    annotations auto-save to your account.
                  </p>
                </div>
              ) : (
                <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredRooms.map((room) => (
                    <div
                      key={room.code}
                      className="flex flex-col justify-between rounded-[22px] border border-[#EAEAEA] bg-white p-5 transition hover:border-[#7E03FC]/40 hover:shadow-[0_10px_30px_-14px_rgba(126,3,252,0.18)]"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display line-clamp-1 text-base font-bold text-[#111111]">
                            {room.title}
                          </h3>
                          <span className="font-mono-code shrink-0 rounded-lg bg-[#7E03FC]/10 px-2.5 py-0.5 text-xs font-bold text-[#7E03FC]">
                            {room.code}
                          </span>
                        </div>

                        <p className="mt-1 truncate text-xs text-[#787774]">
                          {room.fileName || 'No deck uploaded yet'}
                        </p>

                        <div className="mt-3 flex items-center gap-3 text-[11px] text-slate-500">
                          <span>{room.totalPages} slides</span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1">
                            <PenTool className="h-3 w-3" />
                            {room.strokeCount} strokes
                          </span>
                        </div>
                      </div>

                      <div className="mt-4 flex items-center gap-2 border-t border-[#EAEAEA] pt-3">
                        <button
                          onClick={() => onNavigate(`/room/${room.code}`)}
                          className="flex-1 cursor-pointer rounded-xl bg-[#7E03FC] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#6902D4] active:scale-[0.98]"
                        >
                          Resume Room
                        </button>

                        {room.hasFile && (
                          <button
                            onClick={() => handleDownloadSavedPdf(room)}
                            disabled={downloadingCode === room.code}
                            className="cursor-pointer rounded-xl border border-[#EAEAEA] bg-white p-2 text-slate-600 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC] disabled:opacity-50"
                            title="Download annotated PDF for students"
                          >
                            <Download className="h-4 w-4" />
                          </button>
                        )}

                        <button
                          onClick={() => handleDeleteRoom(room)}
                          className="cursor-pointer rounded-xl border border-[#EAEAEA] bg-white p-2 text-slate-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                          title="Delete saved room"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.section>
          )}

          {activeTab === 'library' && (
            <motion.section
              key="section-library"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Storage Capacity Banner */}
              <div className="rounded-[24px] border border-[#EAEAEA] bg-white p-6 shadow-[0_6px_24px_-12px_rgba(15,23,42,0.06)]">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                  <div className="flex items-start gap-3.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#7E03FC]/10 text-[#7E03FC]">
                      <HardDrive className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h1 className="font-display text-lg font-bold text-[#111111]">
                          Teaching Library Storage
                        </h1>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            storagePercent >= 95
                              ? 'bg-red-100 text-red-700'
                              : storagePercent >= 80
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-[#7E03FC]/10 text-[#7E03FC]'
                          }`}
                        >
                          {storagePercent}% used
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[#787774]">
                        <strong className="font-semibold text-[#111111]">
                          {formatBytes(libraryTotalBytes)}
                        </strong>{' '}
                        used out of{' '}
                        <strong className="font-semibold text-[#111111]">
                          {formatBytes(libraryQuotaBytes)}
                        </strong>{' '}
                        cloud storage • {formatBytes(remainingBytes)} free • Max 50 MB per file
                      </p>
                    </div>
                  </div>

                  <div>
                    <input
                      ref={libInputRef}
                      type="file"
                      accept=".pdf,.pptx,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleLibraryUpload(f);
                        e.target.value = '';
                      }}
                    />
                    <button
                      onClick={() => libInputRef.current?.click()}
                      disabled={libUploading}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#7E03FC] px-4 py-2.5 text-xs font-semibold text-white shadow-[0_4px_14px_-4px_rgba(126,3,252,0.45)] transition hover:bg-[#6902D4] active:scale-[0.98] disabled:opacity-60 sm:w-auto"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {libUploading ? 'Uploading...' : 'Upload PDF / PPTX / Image'}
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.max(storagePercent > 0 ? 2 : 0, storagePercent)}%` }}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                    className={`h-full rounded-full ${
                      storagePercent >= 95
                        ? 'bg-red-500'
                        : storagePercent >= 80
                          ? 'bg-amber-500'
                          : 'bg-[#7E03FC]'
                    }`}
                  />
                </div>
              </div>

              {/* Filter Toolbar */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
                  <Search className="absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={libSearch}
                    onChange={(e) => setLibSearch(e.target.value)}
                    placeholder="Search files in Library..."
                    className="w-full rounded-2xl border border-[#EAEAEA] bg-white py-2 pr-3 pl-9 text-xs text-[#111111] outline-none focus:border-[#7E03FC]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(['all', 'pdf', 'pptx', 'image'] as const).map((kind) => (
                    <button
                      key={kind}
                      onClick={() => setLibFilter(kind)}
                      className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        libFilter === kind
                          ? 'bg-[#111111] text-white'
                          : 'bg-white text-slate-600 ring-1 ring-[#EAEAEA] hover:bg-slate-50'
                      }`}
                    >
                      {kind === 'all'
                        ? `All (${libraryItems.length})`
                        : kind === 'pdf'
                          ? 'PDFs'
                          : kind === 'pptx'
                            ? 'PPTX'
                            : 'Images'}
                    </button>
                  ))}

                  <div className="ml-1 flex items-center rounded-xl border border-[#EAEAEA] bg-white p-0.5">
                    <button
                      onClick={() => setLibView('grid')}
                      className={`cursor-pointer rounded-lg p-1.5 ${
                        libView === 'grid'
                          ? 'bg-slate-100 text-[#111111]'
                          : 'text-slate-400'
                      }`}
                      title="Grid view"
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => setLibView('list')}
                      className={`cursor-pointer rounded-lg p-1.5 ${
                        libView === 'list'
                          ? 'bg-slate-100 text-[#111111]'
                          : 'text-slate-400'
                      }`}
                      title="List view"
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {(() => {
                const filtered = libraryItems.filter((item) => {
                  const matchesKind = libFilter === 'all' || item.kind === libFilter;
                  const matchesQuery = item.name
                    .toLowerCase()
                    .includes(libSearch.trim().toLowerCase());
                  return matchesKind && matchesQuery;
                });

                if (filtered.length === 0) {
                  return (
                    <div className="mt-5 rounded-[24px] border border-dashed border-[#EAEAEA] bg-white p-10 text-center">
                      <Library className="mx-auto h-8 w-8 text-slate-400" />
                      <p className="mt-2 text-sm font-semibold text-[#111111]">
                        {libraryItems.length === 0
                          ? 'Your Library is empty'
                          : 'No files match your filter'}
                      </p>
                      <p className="mt-1 text-xs text-[#787774]">
                        Upload PDFs, PPTX decks, or images (up to {formatBytes(libraryQuotaBytes)}{' '}
                        total) to launch lessons with one tap.
                      </p>
                    </div>
                  );
                }

                return (
                  <div
                    className={
                      libView === 'grid'
                        ? 'mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4'
                        : 'mt-5 space-y-2.5'
                    }
                  >
                    {filtered.map((item) => {
                      const Icon =
                        item.kind === 'image'
                          ? ImageIcon
                          : item.kind === 'pptx'
                            ? Presentation
                            : FileText;
                      return (
                        <div
                          key={item.id}
                          className={`rounded-[22px] border border-[#EAEAEA] bg-white p-4 transition hover:border-[#7E03FC]/40 hover:shadow-[0_10px_28px_-14px_rgba(126,3,252,0.16)] ${
                            libView === 'list'
                              ? 'flex flex-wrap items-center justify-between gap-3'
                              : 'flex flex-col justify-between'
                          }`}
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#7E03FC]/10 text-[#7E03FC]">
                              <Icon className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <h4 className="truncate text-sm font-bold text-[#111111]">
                                {item.name}
                              </h4>
                              <p className="mt-0.5 text-[11px] text-[#787774]">
                                {item.totalPages} {item.totalPages === 1 ? 'page' : 'pages'} •{' '}
                                {formatBytes(item.sizeBytes)}
                              </p>
                            </div>
                          </div>

                          <div
                            className={`flex items-center gap-2 ${
                              libView === 'grid'
                                ? 'mt-4 border-t border-[#EAEAEA] pt-3'
                                : ''
                            }`}
                          >
                            <button
                              onClick={() => handleTeachWithLibraryItem(item)}
                              disabled={creating}
                              className="flex-1 cursor-pointer rounded-xl bg-[#7E03FC] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#6902D4] active:scale-[0.98]"
                            >
                              Teach
                            </button>
                            <a
                              href={`/api/library/${item.id}/file`}
                              download={item.name}
                              className="rounded-xl border border-[#EAEAEA] bg-white p-2 text-slate-600 transition hover:text-[#7E03FC]"
                              title="Download file"
                            >
                              <Download className="h-4 w-4" />
                            </a>
                            <button
                              onClick={() => handleDeleteLibraryItem(item)}
                              className="cursor-pointer rounded-xl border border-[#EAEAEA] bg-white p-2 text-slate-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                              title="Delete from Library"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </motion.section>
          )}

          {activeTab === 'join' && (
            <motion.section
              key="section-join"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="mx-auto max-w-lg py-4"
            >
              <div className="rounded-[28px] border border-[#EAEAEA] bg-white p-7 shadow-[0_12px_36px_-14px_rgba(15,23,42,0.08)]">
                <div className="flex items-center gap-3.5">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#7E03FC] text-white shadow-[0_6px_18px_-4px_rgba(126,3,252,0.5)]">
                    <Smartphone className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-xl font-bold text-[#111111]">
                      Join Any Room
                    </h1>
                    <p className="text-xs text-[#787774]">
                      Connect another device to draw on or present an active lesson
                    </p>
                  </div>
                </div>

                <form onSubmit={handleJoinSubmit} className="mt-6 space-y-4">
                  <div>
                    <label
                      htmlFor="workspace-join-code"
                      className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      Room Code
                    </label>
                    <input
                      id="workspace-join-code"
                      type="text"
                      maxLength={8}
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      placeholder="Z7RN9S"
                      className="font-mono-code mt-1.5 w-full rounded-2xl border border-[#EAEAEA] bg-[#F7F6F3] px-4 py-4 text-center text-2xl font-bold tracking-[0.25em] text-[#111111] uppercase outline-none transition focus:border-[#7E03FC] focus:bg-white focus:ring-4 focus:ring-[#7E03FC]/10"
                    />
                  </div>

                  <div>
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Open As
                    </span>
                    <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => setJoinRole('phone')}
                        className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border px-3 py-2.5 text-xs font-semibold transition ${
                          joinRole === 'phone'
                            ? 'border-[#7E03FC] bg-[#7E03FC]/10 text-[#7E03FC]'
                            : 'border-[#EAEAEA] bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Smartphone className="h-4 w-4" />
                        Phone Pen View
                      </button>
                      <button
                        type="button"
                        onClick={() => setJoinRole('laptop')}
                        className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border px-3 py-2.5 text-xs font-semibold transition ${
                          joinRole === 'laptop'
                            ? 'border-[#7E03FC] bg-[#7E03FC]/10 text-[#7E03FC]'
                            : 'border-[#EAEAEA] bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Monitor className="h-4 w-4" />
                        Laptop Stage
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={joining}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#111111] px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-slate-800 active:scale-[0.98] disabled:opacity-60"
                  >
                    {joining ? 'Connecting...' : 'Enter Room'}
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>

                {savedRooms.length > 0 && (
                  <div className="mt-6 border-t border-[#EAEAEA] pt-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Quick Jump to Your Recent Rooms
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {savedRooms.slice(0, 4).map((r) => (
                        <button
                          key={r.code}
                          type="button"
                          onClick={() => onNavigate(`/room/${r.code}?role=${joinRole}`)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#EAEAEA] bg-[#F7F6F3] px-3 py-1.5 text-xs font-semibold text-slate-800 transition hover:border-[#7E03FC]/40 hover:bg-[#7E03FC]/5"
                        >
                          <QrCode className="h-3.5 w-3.5 text-[#7E03FC]" />
                          <span className="font-mono-code text-[#7E03FC]">{r.code}</span>
                          <span className="max-w-[110px] truncate text-slate-500">
                            {r.title}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.section>
          )}

          {activeTab === 'profile' && (
            <motion.section
              key="section-profile"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6"
            >
              {/* Identity & Editable Name Card */}
              <div className="rounded-[26px] border border-[#EAEAEA] bg-white p-6 shadow-[0_8px_28px_-14px_rgba(15,23,42,0.07)]">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-4">
                    {user.avatarUrl ? (
                      <img
                        src={user.avatarUrl}
                        alt={user.name}
                        className="h-16 w-16 shrink-0 rounded-full object-cover ring-4 ring-[#7E03FC]/15"
                      />
                    ) : (
                      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[#7E03FC] text-2xl font-bold text-white ring-4 ring-[#7E03FC]/15">
                        {user.name.slice(0, 1).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 className="font-display truncate text-xl font-bold text-[#111111]">
                          {user.name}
                        </h1>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                          <ShieldCheck className="h-3 w-3" />
                          {user.provider === 'google' ? 'Google Verified' : 'Teacher Session'}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[#787774]">
                        <span className="inline-flex items-center gap-1">
                          <Mail className="h-3.5 w-3.5" />
                          {user.email}
                        </span>
                        {user.createdAt && (
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5" />
                            Joined{' '}
                            {new Date(user.createdAt).toLocaleDateString(undefined, {
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={handleConfirmLogout}
                    className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-2xl border border-red-200 bg-red-50/70 px-4 py-2.5 text-xs font-semibold text-red-700 transition hover:bg-red-100 active:scale-[0.98]"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </button>
                </div>

                {/* Display Name Form */}
                <form
                  onSubmit={handleSaveProfileName}
                  className="mt-6 flex flex-col gap-3 border-t border-[#EAEAEA] pt-5 sm:flex-row sm:items-end"
                >
                  <div className="flex-1">
                    <label
                      htmlFor="profile-display-name"
                      className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      <UserIcon className="h-3.5 w-3.5 text-[#7E03FC]" />
                      Display Name
                    </label>
                    <input
                      id="profile-display-name"
                      type="text"
                      maxLength={60}
                      value={profileNameDraft}
                      onChange={(e) => setProfileNameDraft(e.target.value)}
                      className="mt-1.5 w-full rounded-2xl border border-[#EAEAEA] bg-[#F7F6F3] px-4 py-2.5 text-sm font-medium text-[#111111] outline-none transition focus:border-[#7E03FC] focus:bg-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingProfile || profileNameDraft.trim() === user.name}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-[#111111] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Check className="h-4 w-4" />
                    {savingProfile ? 'Saving...' : 'Save Name'}
                  </button>
                </form>
              </div>

              {/* Teaching Statistics Row */}
              <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                <button
                  type="button"
                  onClick={() => switchTab('rooms')}
                  className="cursor-pointer rounded-[22px] border border-[#EAEAEA] bg-white p-4 text-left transition hover:border-[#7E03FC]/40"
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Saved Rooms
                  </span>
                  <p className="font-display mt-1.5 text-2xl font-bold text-[#111111]">
                    {savedRooms.length}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#7E03FC]">Open Rooms →</p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('library')}
                  className="cursor-pointer rounded-[22px] border border-[#EAEAEA] bg-white p-4 text-left transition hover:border-[#7E03FC]/40"
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Library Files
                  </span>
                  <p className="font-display mt-1.5 text-2xl font-bold text-[#111111]">
                    {libraryItems.length}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#7E03FC]">Manage Files →</p>
                </button>

                <div className="rounded-[22px] border border-[#EAEAEA] bg-white p-4">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Written Strokes
                  </span>
                  <p className="font-display mt-1.5 text-2xl font-bold text-[#111111]">
                    {totalStrokes.toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">Synced across decks</p>
                </div>

                <button
                  type="button"
                  onClick={() => switchTab('library')}
                  className="cursor-pointer rounded-[22px] border border-[#EAEAEA] bg-white p-4 text-left transition hover:border-[#7E03FC]/40"
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Cloud Storage
                  </span>
                  <p className="font-display mt-1.5 text-2xl font-bold text-[#111111]">
                    {formatBytes(libraryTotalBytes)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    of {formatBytes(libraryQuotaBytes)} ({storagePercent}%)
                  </p>
                </button>
              </div>

              {/* Default Whiteboard Preferences */}
              <div className="rounded-[26px] border border-[#EAEAEA] bg-white p-6">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#7E03FC]/10 text-[#7E03FC]">
                    <Sliders className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-bold text-[#111111]">
                      Default Whiteboard Preferences
                    </h2>
                    <p className="text-xs text-[#787774]">
                      Automatically applied whenever you start a new teaching room
                    </p>
                  </div>
                </div>

                <div className="mt-5 grid gap-5 sm:grid-cols-2">
                  <div>
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Canvas Paper Pattern
                    </span>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {PATTERN_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleUpdatePref('defaultPattern', opt.id)}
                          className={`cursor-pointer rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                            prefs.defaultPattern === opt.id
                              ? 'border-[#7E03FC] bg-[#7E03FC]/10 text-[#7E03FC]'
                              : 'border-[#EAEAEA] bg-[#FBFBFA] text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Default Slide Scroll Mode
                    </span>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleUpdatePref('defaultLayoutMode', 'continuous')}
                        className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                          prefs.defaultLayoutMode === 'continuous'
                            ? 'border-[#7E03FC] bg-[#7E03FC]/10 text-[#7E03FC]'
                            : 'border-[#EAEAEA] bg-[#FBFBFA] text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Layers className="h-3.5 w-3.5" />
                        All Pages
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdatePref('defaultLayoutMode', 'single')}
                        className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                          prefs.defaultLayoutMode === 'single'
                            ? 'border-[#7E03FC] bg-[#7E03FC]/10 text-[#7E03FC]'
                            : 'border-[#EAEAEA] bg-[#FBFBFA] text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        1-by-1 Slide
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Arena AI Brand Info */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-[#EAEAEA] bg-white px-5 py-4 text-xs text-slate-600">
                <div>
                  <strong className="font-semibold text-[#111111]">
                    Arena AI Teach Board
                  </strong>{' '}
                  • Free-tier low-latency cloud sync powered by arenaai.in
                </div>
                <a
                  href="https://arenaai.in"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#7E03FC] hover:underline"
                >
                  Visit arenaai.in
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <Footer onNavigate={onNavigate} />

      {/* Apple-Style Floating Rounded Bottom Navigation Bar */}
      <AppleBottomNav
        activeId={activeTab}
        onSelect={(id) => switchTab(id as WorkspaceTab)}
        items={dockItems}
      />
    </div>
  );
};
