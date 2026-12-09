import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  BookOpen,
  Download,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  Library,
  List,
  LogOut,
  Monitor,
  PenTool,
  Plus,
  Presentation,
  Search,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import { ArenaLogo } from '../components/ArenaLogo';
import { Footer } from '../components/Footer';
import { exportAnnotatedPdf } from '../lib/pdfRenderer';
import type { AuthUser, LibraryItem, SavedRoomSummary } from '../types';

interface HomePageProps {
  user: AuthUser;
  onLogout: () => Promise<void>;
  onNavigate: (path: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  user,
  onLogout,
  onNavigate,
}) => {
  const [creating, setCreating] = useState(false);
  const [savedRooms, setSavedRooms] = useState<SavedRoomSummary[]>([]);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [libraryTotalBytes, setLibraryTotalBytes] = useState(0);
  const [activeTab, setActiveTab] = useState<'rooms' | 'library'>('rooms');
  const [libSearch, setLibSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'pdf' | 'pptx' | 'image'>('all');
  const [libView, setLibView] = useState<'grid' | 'list'>('grid');
  const [libUploading, setLibUploading] = useState(false);
  const [libError, setLibError] = useState<string | null>(null);
  const [downloadingCode, setDownloadingCode] = useState<string | null>(null);
  const libInputRef = useRef<HTMLInputElement>(null);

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
      }
    } catch {
      // Ignore transient errors
    }
  };

  useEffect(() => {
    loadWorkspaceData();
  }, []);

  const handleCreateRoom = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Untitled Lesson' }),
      });
      const data = await res.json();
      if (data.code) {
        onNavigate(`/room/${data.code}`);
      }
    } catch {
      setCreating(false);
    }
  };

  const handleDeleteRoom = async (code: string) => {
    const res = await fetch(`/api/rooms/${code}`, { method: 'DELETE' });
    if (res.ok) {
      setSavedRooms((prev) => prev.filter((r) => r.code !== code));
    }
  };

  const handleDownloadSavedPdf = async (room: SavedRoomSummary) => {
    if (!room.hasFile || downloadingCode) return;
    setDownloadingCode(room.code);
    try {
      const res = await fetch(`/api/rooms/${room.code}`);
      const fullRoom = await res.json();
      await exportAnnotatedPdf(
        `/api/rooms/${room.code}/file`,
        fullRoom.strokesByPage || {},
        room.fileName || `${room.title}.pdf`,
        fullRoom.canvasSettings?.docScale ?? 0.85
      );
    } catch (err) {
      console.error(err);
    } finally {
      setDownloadingCode(null);
    }
  };

  const handleLibraryUpload = async (file: File) => {
    setLibError(null);
    setLibUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/library/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) {
        setLibError(data.error || 'Upload failed');
      } else {
        await loadWorkspaceData();
      }
    } catch {
      setLibError('Network error while uploading to Library.');
    } finally {
      setLibUploading(false);
    }
  };

  const handleDeleteLibraryItem = async (id: string) => {
    const res = await fetch(`/api/library/${id}`, { method: 'DELETE' });
    if (res.ok) {
      await loadWorkspaceData();
    }
  };

  const handleTeachWithLibraryItem = async (item: LibraryItem) => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ libraryItemId: item.id }),
      });
      const data = await res.json();
      if (data.code) {
        onNavigate(`/room/${data.code}`);
      }
    } catch {
      setCreating(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#FBFBFA] text-[#111111]">
      {/* Workspace Header */}
      <header className="sticky top-0 z-40 border-b border-[#EAEAEA] bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <ArenaLogo />

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <button
              onClick={() => onNavigate('/join')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[#EAEAEA] bg-white px-2.5 py-2 text-xs font-semibold whitespace-nowrap text-slate-700 transition hover:bg-slate-50 sm:px-3"
              title="Join room from phone"
            >
              <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#7E03FC]" />
              <span className="hidden sm:inline">Join Phone</span>
              <span className="sm:hidden">Join</span>
            </button>

            <button
              onClick={handleCreateRoom}
              disabled={creating}
              className="hidden shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[#7E03FC] px-4 py-2 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-[#6902D4] active:scale-[0.98] disabled:opacity-60 sm:inline-flex"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              {creating ? 'Creating...' : 'New Teaching Room'}
            </button>

            <div className="hidden h-5 w-px bg-[#EAEAEA] sm:block" />

            <div className="flex shrink-0 items-center gap-2 rounded-full border border-[#EAEAEA] bg-[#F7F6F3] p-1 sm:rounded-lg sm:py-1 sm:pl-1.5 sm:pr-3">
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  className="h-7 w-7 shrink-0 rounded-full object-cover sm:h-6 sm:w-6 sm:rounded-md"
                />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7E03FC] text-[11px] font-bold text-white sm:h-6 sm:w-6 sm:rounded-md">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="hidden max-w-[140px] truncate text-xs font-semibold text-[#111111] sm:inline">
                {user.name}
              </span>
            </div>

            <button
              onClick={onLogout}
              className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#EAEAEA] bg-white text-slate-600 transition hover:bg-slate-50"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        {/* Welcome Banner */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="flex flex-col justify-between gap-4 rounded-xl border border-[#EAEAEA] bg-white p-6 sm:flex-row sm:items-center"
        >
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
              {libraryItems.length === 1 ? 'file' : 'files'} ({formatBytes(libraryTotalBytes)})
            </p>
          </div>

          <button
            onClick={handleCreateRoom}
            disabled={creating}
            className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#111111] px-5 py-3 text-xs font-semibold text-white transition hover:bg-slate-800 active:scale-[0.98]"
          >
            <Monitor className="h-4 w-4" />
            {creating ? 'Creating Room...' : 'Start New Teaching Room'}
          </button>
        </motion.div>

        {/* Saved Rooms & Library Tabs */}
        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EAEAEA] pb-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setActiveTab('rooms')}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition ${
                  activeTab === 'rooms'
                    ? 'bg-[#7E03FC] text-white'
                    : 'text-slate-600 hover:bg-slate-200/60'
                }`}
              >
                <FolderOpen className="h-4 w-4" />
                Saved Rooms
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] ${
                    activeTab === 'rooms'
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {savedRooms.length}
                </span>
              </button>

              <button
                onClick={() => setActiveTab('library')}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition ${
                  activeTab === 'library'
                    ? 'bg-[#7E03FC] text-white'
                    : 'text-slate-600 hover:bg-slate-200/60'
                }`}
              >
                <Library className="h-4 w-4" />
                Library
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] ${
                    activeTab === 'library'
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {libraryItems.length}
                </span>
              </button>
            </div>

            {activeTab === 'library' && (
              <div className="flex items-center gap-3">
                <span className="text-xs font-medium text-[#787774]">
                  {formatBytes(libraryTotalBytes)} stored
                </span>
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
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#7E03FC] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#6902D4] disabled:opacity-60"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {libUploading ? 'Uploading...' : 'Upload to Library'}
                </button>
              </div>
            )}
          </div>

          {activeTab === 'rooms' ? (
            savedRooms.length === 0 ? (
              <div className="mt-6 rounded-xl border border-dashed border-[#EAEAEA] bg-white p-10 text-center">
                <BookOpen className="mx-auto h-8 w-8 text-slate-400" />
                <p className="mt-3 text-sm font-semibold text-[#111111]">
                  No saved rooms yet
                </p>
                <p className="mt-1 text-xs text-[#787774]">
                  Click &ldquo;New Teaching Room&rdquo; above — your slides and
                  annotations will automatically save here.
                </p>
              </div>
            ) : (
              <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {savedRooms.map((room) => (
                  <div
                    key={room.code}
                    className="flex flex-col justify-between rounded-xl border border-[#EAEAEA] bg-white p-5 transition hover:border-[#7E03FC]/40"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display line-clamp-1 text-base font-bold text-[#111111]">
                          {room.title}
                        </h3>
                        <span className="font-mono-code shrink-0 rounded-md bg-[#7E03FC]/10 px-2 py-0.5 text-xs font-bold text-[#7E03FC]">
                          {room.code}
                        </span>
                      </div>

                      <p className="mt-1 truncate text-xs text-[#787774]">
                        {room.fileName || 'No file uploaded yet'}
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
                        className="flex-1 cursor-pointer rounded-lg bg-[#7E03FC] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#6902D4]"
                      >
                        Resume Room
                      </button>

                      {room.hasFile && (
                        <button
                          onClick={() => handleDownloadSavedPdf(room)}
                          disabled={downloadingCode === room.code}
                          className="cursor-pointer rounded-lg border border-[#EAEAEA] bg-white p-2 text-slate-600 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
                          title="Download annotated PDF for students"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      )}

                      <button
                        onClick={() => handleDeleteRoom(room.code)}
                        className="cursor-pointer rounded-lg border border-[#EAEAEA] bg-white p-2 text-slate-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                        title="Delete saved room"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative max-w-sm min-w-[220px] flex-1">
                  <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={libSearch}
                    onChange={(e) => setLibSearch(e.target.value)}
                    placeholder="Search files in Library..."
                    className="w-full rounded-lg border border-[#EAEAEA] bg-white py-2 pr-3 pl-9 text-xs text-[#111111] outline-none focus:border-[#7E03FC]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(['all', 'pdf', 'pptx', 'image'] as const).map((kind) => (
                    <button
                      key={kind}
                      onClick={() => setLibFilter(kind)}
                      className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition ${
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

                  <div className="ml-1 flex items-center rounded-lg border border-[#EAEAEA] bg-white p-0.5">
                    <button
                      onClick={() => setLibView('grid')}
                      className={`cursor-pointer rounded-md p-1.5 ${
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
                      className={`cursor-pointer rounded-md p-1.5 ${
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

              {libError && (
                <div className="mt-3 rounded-lg bg-[#FDEBEC] px-4 py-2.5 text-xs font-medium text-[#9F2F2D]">
                  {libError}
                </div>
              )}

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
                    <div className="mt-4 rounded-xl border border-dashed border-[#EAEAEA] bg-white p-10 text-center">
                      <Library className="mx-auto h-8 w-8 text-slate-400" />
                      <p className="mt-2 text-sm font-semibold text-[#111111]">
                        {libraryItems.length === 0
                          ? 'Your Library is empty'
                          : 'No files match your filter'}
                      </p>
                      <p className="mt-1 text-xs text-[#787774]">
                        Upload PDFs, PPTX decks, or images here to reuse them in any
                        teaching room.
                      </p>
                    </div>
                  );
                }

                return (
                  <div
                    className={
                      libView === 'grid'
                        ? 'mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4'
                        : 'mt-4 space-y-2.5'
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
                          className={`rounded-xl border border-[#EAEAEA] bg-white p-4 transition hover:border-[#7E03FC]/40 ${
                            libView === 'list'
                              ? 'flex flex-wrap items-center justify-between gap-3'
                              : 'flex flex-col justify-between'
                          }`}
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#7E03FC]/10 text-[#7E03FC]">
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
                              className="flex-1 cursor-pointer rounded-lg bg-[#7E03FC] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#6902D4]"
                            >
                              Teach
                            </button>
                            <a
                              href={`/api/library/${item.id}/file`}
                              download={item.name}
                              className="rounded-lg border border-[#EAEAEA] bg-white p-1.5 text-slate-600 hover:text-[#7E03FC]"
                              title="Download file"
                            >
                              <Download className="h-4 w-4" />
                            </a>
                            <button
                              onClick={() => handleDeleteLibraryItem(item.id)}
                              className="cursor-pointer rounded-lg border border-[#EAEAEA] bg-white p-1.5 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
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
            </div>
          )}
        </section>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
};
