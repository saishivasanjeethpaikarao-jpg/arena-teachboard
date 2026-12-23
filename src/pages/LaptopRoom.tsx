import React, { useEffect, useRef, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  Download,
  Eraser,
  ExternalLink,
  FilePlus2,
  FileText,
  FileUp,
  Globe,
  Hand,
  Layers,
  Library,
  Maximize2,
  Mic,
  MicOff,
  Pause,
  Play,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Settings,
  Smartphone,
  Square,
  Timer,
  Trash2,
  UploadCloud,
  Video,
  Wifi,
  X,
  AlertCircle,
} from 'lucide-react';
import { ArenaLogo } from '../components/ArenaLogo';
import { useToast } from '../components/ToastProvider';
import { trackEvent } from '../lib/analytics';
import { CanvasSettingsModal } from '../components/CanvasSettingsModal';
import { ContinuousCanvas } from '../components/ContinuousCanvas';
import { DraggableShowToolsButton } from '../components/DraggableShowToolsButton';
import { SlideCanvas } from '../components/SlideCanvas';
import { LectureCuePanel } from '../components/LectureCuePanel';
import { PresentToolbar } from '../components/PresentToolbar';
import {
  exportAnnotatedPdf,
  loadPdfDocument,
  type PDFDocProxy,
} from '../lib/pdfRenderer';
import { useRoomSocket } from '../lib/useRoomSocket';
import {
  clearRecovery,
  loadRecoveryChunks,
  loadRecoveryMeta,
  saveRecoveryChunk,
  saveRecoveryMeta,
  type RecordingRecoveryMeta,
} from '../lib/recordingRecovery';
import type { LibraryItem, StrokeTool } from '../types';
import { loadToolSettings, saveToolSettings, sizeForTool, withRecentColor, type ToolSettings } from '../lib/toolSettings';
import { finalizeRecordingBlob } from '../lib/finalizeRecording';
import { createSlideCaptureStream, RECORDING_QUALITY_PRESETS, type RecordingQuality } from '../lib/slideCapture';

interface LaptopRoomProps {
  code: string;
  onNavigate: (path: string) => void;
}

export const LaptopRoom: React.FC<LaptopRoomProps> = ({ code, onNavigate }) => {
  const { toast, confirm } = useToast();
  const {
    connected,
    error,
    roomState,
    remoteActiveStrokes,
    laserPoint,
    viewport,
    remotePresent,
    setTotalPages,
    changePage,
    undoStroke,
    redoStroke,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitStrokeCancel,
    emitLaserMove,
    emitLaserEnd,
    clearPage,
    emitTogglePresent,
    recordingCommand,
    emitRecordingState,
    updateCanvasSettings,
    updateViewport,
    animateViewportTo,
    animateZoomBy,
  } = useRoomSocket(code, 'laptop');

  const canvasSettings = roomState?.canvasSettings || {
    pattern: 'grid' as const,
    spacing: 32,
    boardColor: 'auto',
    docScale: 0.85,
    layoutMode: 'continuous' as const,
  };
  const layoutMode = canvasSettings.layoutMode || 'continuous';

  const [pdf, setPdf] = useState<PDFDocProxy | null>(null);
  // Which room fileVersion `pdf` was loaded from. On replace-file the old
  // pdf stays on screen briefly, but consumers that must match the file
  // (Lecture Cue plan generation) only get it once versions line up.
  const [loadedPdfVersion, setLoadedPdfVersion] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [addingBlank, setAddingBlank] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [presentMode, setPresentMode] = useState(false);
  const [presentControlsHidden, setPresentControlsHidden] = useState(false);
  // Complete drawing toolset in Present mode — same inventory as the
  // phone dock (Pen, Mark/highlighter, Laser, Move, Erase, Style
  // colour/size/opacity, Undo, Redo, Hide). Settings persist like phone.
  const [toolSettings, setToolSettings] = useState<ToolSettings>(loadToolSettings);
  const [presentTool, setPresentTool] = useState<StrokeTool>(() => loadToolSettings().tool);
  const presentColor = toolSettings.color;
  const [showPresentStyle, setShowPresentStyle] = useState(false);
  const updateToolSettings = (patch: Partial<ToolSettings>) =>
    setToolSettings((prev) => { const next = { ...prev, ...patch }; saveToolSettings(next); return next; });
  const selectPresentTool = (next: StrokeTool) => {
    setPresentTool(next); setShowPresentStyle(false);
    if (next === 'pen' || next === 'highlighter' || next === 'eraser') updateToolSettings({ tool: next });
  };
  const pickPresentColor = (value: string) => {
    setToolSettings((prev) => { const next = withRecentColor(prev, value); saveToolSettings(next); return next; });
    if (presentTool === 'eraser' || presentTool === 'laser' || presentTool === 'pan') selectPresentTool('pen');
  };
  const presentStrokeSize = sizeForTool(toolSettings, presentTool);
  const presentOpacity = presentTool === 'highlighter' ? Math.min(toolSettings.opacity, 0.6) : toolSettings.opacity;
  const [showQrPanel, setShowQrPanel] = useState(true);
  const [showSlidesPanel, setShowSlidesPanel] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [panMode, setPanMode] = useState(false);
  const [showLibraryModal, setShowLibraryModal] = useState(false);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [lanIp, setLanIp] = useState<string | null>(null);
  const [useLanUrl, setUseLanUrl] = useState(true);
  const [customPublicOrigin, setCustomPublicOrigin] = useState('');

  // Lesson screen recorder state
  const [recording, setRecording] = useState(false);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [startingRecording, setStartingRecording] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  // Recording source: slide-only crop of this tab, a chosen window, or
  // the entire screen (the pre-crop screen-share behaviour).
  // Always default to slide-only. A remembered Window choice silently
  // baked controls/timing into the lesson video, so it is not persisted.
  const [recordSource, setRecordSource] = useState<'tab' | 'window' | 'screen'>('tab');
  const [recordQuality, setRecordQuality] = useState<RecordingQuality>(() => {
    try { const v = localStorage.getItem('teachboard-record-quality'); return v && v in RECORDING_QUALITY_PRESETS ? (v as RecordingQuality) : '1080'; } catch { return '1080'; }
  });
  const slideCaptureStopRef = useRef<(() => void) | null>(null);
  // Refresh/crash recovery: chunks mirrored to IndexedDB while recording.
  const [recoveryMeta, setRecoveryMeta] = useState<RecordingRecoveryMeta | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const recoverySessionRef = useRef<{ sessionId: string; chunkIndex: number; mimeType: string; failed: boolean } | null>(null);
  const recordSecondsRef = useRef(0);
  const recordingPausedRef = useRef(false);
  const recordingStreamsRef = useRef<MediaStream[]>([]);
  const recordingCropRef = useRef<HTMLDivElement>(null);
  const startingRef = useRef(false);
  const lastRecordingCommandIdRef = useRef(0);
  const startedWithMicRef = useRef(false);
  const recoveryWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [recordingPreviewStream, setRecordingPreviewStream] = useState<MediaStream | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const presentPreviewVideoRef = useRef<HTMLVideoElement>(null);

  // Classroom timer & inline title editing
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadedFileVersionRef = useRef<number>(0);

  useEffect(() => {
    fetch('/api/network-info')
      .then((r) => r.json())
      .then((data) => {
        if (data.lanIps && data.lanIps.length > 0) {
          setLanIp(data.lanIps[0]);
        }
      })
      .catch(() => {});
  }, []);

  // Load PDF whenever fileVersion changes
  useEffect(() => {
    if (!roomState?.hasFile) return;
    if (loadedFileVersionRef.current === roomState.fileVersion && pdf) return;

    let cancelled = false;
    const fileUrl = `/api/rooms/${code}/file?v=${roomState.fileVersion}`;
    loadPdfDocument(fileUrl)
      .then((loadedPdf) => {
        if (cancelled) return;
        loadedFileVersionRef.current = roomState.fileVersion;
        setLoadedPdfVersion(roomState.fileVersion);
        setPdf(loadedPdf);
        setTotalPages(loadedPdf.numPages);
      })
      .catch((err) => {
        console.error('Failed to load PDF:', err);
        const msg = 'Could not render this PDF file.';
        setUploadError(msg);
        toast.error('Render Error', msg);
      });

    return () => {
      cancelled = true;
    };
  }, [code, roomState?.hasFile, roomState?.fileVersion, pdf, setTotalPages]);

  // Recording timer: frozen while paused, so it shows saved lesson time.
  useEffect(() => { recordSecondsRef.current = recordSeconds; }, [recordSeconds]);
  useEffect(() => { recordingPausedRef.current = recordingPaused; }, [recordingPaused]);

  // Warn before refresh/close while a recording is active or paused.
  useEffect(() => {
    if (!recording && !startingRecording) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [recording, startingRecording]);

  // Flush the latest chunk to recovery storage when the tab is hidden
  // or being unloaded, so a refresh loses at most about a second.
  useEffect(() => {
    if (!recording) return;
    const flush = () => {
      try { mediaRecorderRef.current?.requestData(); } catch { /* inactive */ }
    };
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
    };
  }, [recording]);

  // On entering the room, surface any recording saved before a refresh.
  useEffect(() => {
    let cancelled = false;
    loadRecoveryMeta(code)
      .then((meta) => { if (!cancelled && meta) setRecoveryMeta(meta); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [code]);

  const persistRecoveryMeta = useCallback((status: 'recording' | 'paused') => {
    const session = recoverySessionRef.current;
    if (!session || session.failed) return;
    saveRecoveryMeta({
      code,
      sessionId: session.sessionId,
      mimeType: session.mimeType,
      seconds: recordSecondsRef.current,
      status,
      chunkCount: session.chunkIndex,
      updatedAt: Date.now(),
    }).catch(() => { session.failed = true; });
  }, [code]);

  const downloadRecoveredRecording = async () => {
    if (!recoveryMeta || recoveryBusy) return;
    setRecoveryBusy(true);
    try {
      const chunks = await loadRecoveryChunks(recoveryMeta);
      if (chunks.length === 0) throw new Error('no chunks');
      const type = recoveryMeta.mimeType || 'video/webm';
      const finalized = await finalizeRecordingBlob(new Blob(chunks, { type }));
      const extension = finalized.extension;
      const blob = finalized.blob;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lesson-${code}-recovered.${extension}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      await clearRecovery(code, recoveryMeta.sessionId).catch(() => {});
      setRecoveryMeta(null);
      toast.success('Recovered Recording Downloaded', 'Play the file to check screen and voice. Start a new recording to continue the lesson.');
    } catch {
      toast.error('Recovery Failed', 'The saved recording could not be read. It has not been deleted; try again.');
    } finally {
      setRecoveryBusy(false);
    }
  };

  const discardRecoveredRecording = async () => {
    if (!recoveryMeta || recoveryBusy) return;
    const ok = await confirm({
      title: 'Delete recovered recording?',
      message: 'The recording saved before the refresh will be permanently deleted.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setRecoveryBusy(true);
    try {
      await clearRecovery(code, recoveryMeta.sessionId);
      setRecoveryMeta(null);
    } catch {
      toast.error('Delete Failed', 'Could not delete the recovered recording. Try again.');
    } finally {
      setRecoveryBusy(false);
    }
  };

  useEffect(() => {
    if (!recording) {
      setRecordSeconds(0);
      setRecordingPaused(false);
      return;
    }
    if (recordingPaused) return;
    const id = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording, recordingPaused]);

  useEffect(() => {
    for (const el of [previewVideoRef.current, presentPreviewVideoRef.current]) {
      if (el && recordingPreviewStream && el.srcObject !== recordingPreviewStream) {
        el.srcObject = recordingPreviewStream;
        el.play().catch(() => {});
      }
    }
  }, [recordingPreviewStream, presentMode, recording]);

  // Stop capture if the teacher navigates away mid-recording.
  useEffect(() => () => {
    try { mediaRecorderRef.current?.stop(); } catch { /* already inactive */ }
    recordingStreamsRef.current.forEach((s) => s.getTracks().forEach((tr) => tr.stop()));
    recordingStreamsRef.current = [];
  }, []);

  // Keep the phone controller in sync with the laptop recorder.
  useEffect(() => {
    emitRecordingState({
      status: recording ? (recordingPaused ? 'paused' : 'recording') : 'idle',
      seconds: recording ? recordSeconds : 0,
    });
  }, [recording, recordingPaused, recordSeconds, emitRecordingState]);

  // Classroom stopwatch / timer
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => setTimerSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  const handleSaveTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === roomState?.title) return;
    try {
      const res = await fetch(`/api/rooms/${code}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed }),
      });
      if (res.ok) {
        toast.success('Lesson Renamed', trimmed);
      } else {
        toast.error('Rename Failed', 'Could not save lesson title.');
      }
    } catch {
      toast.error('Network Error', 'Could not save lesson title.');
    }
  };

  const currentPage = roomState?.currentPage || 1;
  const totalPages = pdf?.numPages || roomState?.totalPages || 0;

  const handlePrevPage = useCallback(() => {
    if (currentPage > 1) changePage(currentPage - 1);
  }, [currentPage, changePage]);

  const handleNextPage = useCallback(() => {
    if (totalPages > 0 && currentPage < totalPages) changePage(currentPage + 1);
  }, [currentPage, totalPages, changePage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Never steal keys while typing or choosing from a dropdown.
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }
      // Arrows/Page keys change slide even when a button has focus
      // (e.g. after clicking Next-slide). Space stays careful: on a
      // focused button it must activate that button, so Space only
      // advances the slide in Present mode or with body focus.
      if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'PageUp')) {
        e.preventDefault();
        handlePrevPage();
      } else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'ArrowRight' || e.key === 'PageDown')) {
        e.preventDefault();
        handleNextPage();
      } else if (e.key === ' ') {
        if (presentMode || document.activeElement === document.body) {
          e.preventDefault();
          handleNextPage();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoStroke(currentPage);
        else undoStroke(currentPage);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoStroke(currentPage);
      } else if (e.key === 'Escape' && presentMode) {
        setPresentMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePrevPage, handleNextPage, presentMode, currentPage, undoStroke, redoStroke]);

  useEffect(() => {
    if (!presentMode) setPresentControlsHidden(false);
  }, [presentMode]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && presentMode) {
        setPresentMode(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [presentMode]);

  // Sync remote Present toggle triggered from Phone
  useEffect(() => {
    if (remotePresent === null) return;
    if (remotePresent && !presentMode) {
      setPresentMode(true);
      document.documentElement.requestFullscreen().catch(() => {});
    } else if (!remotePresent && presentMode) {
      setPresentMode(false);
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    }
  }, [remotePresent, presentMode]);

  const togglePresentMode = async () => {
    // Present/fullscreen is allowed while recording: the slide element
    // stays mounted, so RestrictionTarget keeps capturing only the slide
    // (controls stay out of the file), and finalizeRecording normalizes
    // the frame-size change into one valid H.264 stream.
    if (!presentMode) {
      emitTogglePresent(true);
      setPresentMode(true);
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // Fullscreen may be blocked in embedded previews
      }
    } else {
      emitTogglePresent(false);
      setPresentMode(false);
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
    }
  };

  const handleFileUpload = async (file: File) => {
    setUploadError(null);
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.ppt')) {
      const msg =
        'Legacy .ppt files cannot be opened directly. Please save as .pptx or export as PDF first.';
      setUploadError(msg);
      toast.error('Unsupported Format', msg);
      return;
    }
    const isPdf = lowerName.endsWith('.pdf') || file.type === 'application/pdf';
    const isPptx = lowerName.endsWith('.pptx');
    if (!isPdf && !isPptx) {
      const msg = 'Unsupported file type. Please select a PDF (.pdf) or PowerPoint (.pptx) file.';
      setUploadError(msg);
      toast.error('Unsupported File', msg);
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`/api/rooms/${code}/upload`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Upload failed';
        setUploadError(msg);
        toast.error('Upload Failed', msg);
      } else {
        trackEvent('file_uploaded');
        toast.success('Slides Loaded', `${file.name} (${data.totalPages || 1} pages) ready.`);
      }
    } catch {
      const msg = 'Network error while uploading file.';
      setUploadError(msg);
      toast.error('Network Error', msg);
    } finally {
      setUploading(false);
    }
  };

  const handleAddBlankSlide = async () => {
    if (addingBlank) return;
    setAddingBlank(true);
    try {
      const res = await fetch(`/api/rooms/${code}/blank-page`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Could not add blank slide.';
        setUploadError(msg);
        toast.error('Action Failed', msg);
      } else {
        toast.success('Work Done', `Blank Slide ${data.totalPages} added.`);
      }
    } catch {
      const msg = 'Network error while adding blank slide.';
      setUploadError(msg);
      toast.error('Network Error', msg);
    } finally {
      setAddingBlank(false);
    }
  };

  const handleDeleteSlide = async (pageNum: number) => {
    const ok = await confirm({
      title: `Delete Slide ${pageNum}?`,
      message: 'This removes the slide and its annotations from the lesson.',
      confirmLabel: 'Delete Slide',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/rooms/${code}/pages/${pageNum}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json();
        const msg = data.error || 'Could not delete slide.';
        setUploadError(msg);
        toast.error('Delete Failed', msg);
      } else {
        toast.success('Work Done', `Slide ${pageNum} deleted.`);
      }
    } catch {
      const msg = 'Network error while deleting slide.';
      setUploadError(msg);
      toast.error('Network Error', msg);
    }
  };

  const openLibraryPicker = async () => {
    setShowLibraryModal(true);
    setLibraryError(null);
    try {
      const res = await fetch('/api/library');
      if (res.status === 401) {
        const msg = 'Sign in on the Home page to access your saved Library.';
        setLibraryError(msg);
        toast.error('Sign In Required', msg);
        setLibraryItems([]);
        return;
      }
      const data = await res.json();
      setLibraryItems(data.items || []);
    } catch {
      const msg = 'Could not load Library.';
      setLibraryError(msg);
      toast.error('Network Error', msg);
    }
  };

  const handleUseLibraryItem = async (itemId: string) => {
    setUploading(true);
    setShowLibraryModal(false);
    try {
      const res = await fetch(`/api/rooms/${code}/use-library/${itemId}`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Could not load Library file.';
        setUploadError(msg);
        toast.error('Load Failed', msg);
      } else {
        toast.success('Deck Loaded', `${data.fileName || 'Library file'} ready on canvas.`);
      }
    } catch {
      const msg = 'Network error loading Library file.';
      setUploadError(msg);
      toast.error('Network Error', msg);
    } finally {
      setUploading(false);
    }
  };

  const handleExportPdf = async () => {
    if (!roomState?.hasFile || exporting) return;
    setExporting(true);
    try {
      await exportAnnotatedPdf(
        `/api/rooms/${code}/file?v=${roomState.fileVersion}`,
        roomState.strokesByPage,
        roomState.fileName || `${roomState.title || 'teach-board'}.pdf`,
        canvasSettings.docScale
      );
      trackEvent('pdf_exported');
      toast.success('PDF Exported', 'Your annotated slides are downloaded and ready for students.');
    } catch (err) {
      console.error(err);
      const msg = 'Failed to export annotated PDF.';
      setUploadError(msg);
      toast.error('Export Failed', msg);
    } finally {
      setExporting(false);
    }
  };

  const stopRecordingTracks = () => {
    slideCaptureStopRef.current?.();
    slideCaptureStopRef.current = null;
    recordingStreamsRef.current.forEach((stream) =>
      stream.getTracks().forEach((track) => track.stop())
    );
    recordingStreamsRef.current = [];
  };

  const toggleMic = () => {
    if (recording && !startedWithMicRef.current) {
      toast.error('Mic Was Off At Start', 'This recording started without microphone. Stop and start a new recording with Mic On to record voice.');
      return;
    }
    const next = !micEnabled;
    setMicEnabled(next);
    // During a recording this mutes/unmutes the live microphone track.
    recordingStreamsRef.current.forEach((stream) =>
      stream.getAudioTracks().forEach((track) => {
        track.enabled = next;
      })
    );
  };

  const recordingErrorMessage = (err: unknown, source: 'mic' | 'screen') => {
    const name = err instanceof DOMException ? err.name : '';
    if (source === 'mic') {
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        return 'Microphone is blocked. Click the lock icon near the website address, allow Microphone, then click Record again. Also check Windows Settings > Privacy & security > Microphone is ON for this browser.';
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        return 'No microphone was found. Connect your microphone, select it in Windows sound settings, then click Record again.';
      }
      if (name === 'NotReadableError' || name === 'AbortError') {
        return 'Microphone is busy or not working. Close other apps using the mic (Zoom/Meet/OBS), reconnect the mic, restart the browser, then try again.';
      }
      return 'Microphone could not start. Check the mic connection and Windows microphone permission, then try again. To record screen only, turn Mic Off first.';
    }
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Screen sharing was cancelled or blocked. Click Record again and choose this Teach Board tab/window, then click Share.';
    }
    if (name === 'NotFoundError') {
      return 'No screen/window was available to record. Open the lesson window and click Record again.';
    }
    if (name === 'NotReadableError' || name === 'AbortError') {
      return 'Screen recording could not start. Close other screen-recording apps and try again.';
    }
    return 'Recording could not start. Refresh the page and click Record again.';
  };

  const setRecordingPause = useCallback((pause: boolean) => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    try {
      if (pause && recorder.state === 'recording') {
        try { recorder.requestData(); } catch { /* ignore */ }
        recorder.pause();
        recordingStreamsRef.current.forEach((s) => s.getAudioTracks().forEach((tr) => { tr.enabled = false; }));
        setRecordingPaused(true);
        window.setTimeout(() => persistRecoveryMeta('paused'), 300);
        toast.success('Recording Paused', 'Take your time. Press Play to continue the same recording.');
      } else if (!pause && recorder.state === 'paused') {
        recorder.resume();
        if (micEnabled) recordingStreamsRef.current.forEach((s) => s.getAudioTracks().forEach((tr) => { tr.enabled = true; }));
        setRecordingPaused(false);
        persistRecoveryMeta('recording');
        toast.success('Recording Resumed', 'Continuing the same recording file.');
      }
    } catch {
      toast.error('Pause Not Available', 'This browser could not pause recording. Keep recording or press Stop to save the file.');
    }
  }, [toast, persistRecoveryMeta, micEnabled]);

  const stopRecording = useCallback(() => {
    if (!mediaRecorderRef.current) return;
    if (mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopRecordingTracks();
      setRecording(false);
      setRecordingPaused(false);
      setRecordingPreviewStream(null);
      mediaRecorderRef.current = null;
    }
  }, []);

  // Phone fullscreen Pause/Play controls the laptop recorder.
  useEffect(() => {
    if (!recordingCommand) return;
    if (recordingCommand.id <= lastRecordingCommandIdRef.current) return;
    lastRecordingCommandIdRef.current = recordingCommand.id;
    setRecordingPause(recordingCommand.action === 'pause');
  }, [recordingCommand, setRecordingPause]);

  const toggleRecording = async () => {
    if (recording && mediaRecorderRef.current) {
      stopRecording();
      return;
    }
    if (startingRecording || startingRef.current) return;
    startingRef.current = true;
    try {
    if (recordSource === 'tab' && (!roomState?.hasFile || !pdf || totalPages === 0)) {
      toast.error('Slide Not Ready', 'Upload a file and wait for the slide to appear, then press Record again.');
      return;
    }
    if (recoveryMeta) {
      const ok = await confirm({
        title: 'Recovered recording waiting',
        message: 'A recording saved before a refresh is waiting above. Starting a new recording will delete it. Download it first if you need it.',
        confirmLabel: 'Delete & Record',
        destructive: true,
      });
      if (!ok) return;
      await clearRecovery(code, recoveryMeta.sessionId).catch(() => {});
      setRecoveryMeta(null);
    }

    if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
      toast.error(
        'Recording Not Available',
        'Open Teach Board on its https:// website in Chrome or Edge. Recording does not work on an unsafe/http page.'
      );
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      toast.error(
        'Recording Not Available',
        'This browser cannot record. Please open Teach Board in the latest Chrome or Edge.'
      );
      return;
    }

    setStartingRecording(true);
    let micStream: MediaStream | null = null;
    let displayStream: MediaStream | null = null;
    try {
      // 1) Microphone first, so a blocked/busy mic is reported clearly
      //    instead of silently saving a lecture with no voice.
      if (micEnabled) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
        } catch (err) {
          toast.error('Microphone Problem', recordingErrorMessage(err, 'mic'));
          return;
        }
      }

      // 2) Video source. Display audio is intentionally off: the
      //    teacher's microphone is the audio track saved with the lesson.
      if (recordSource === 'tab') {
        // Slide-only: composite the PDF + annotation canvases directly.
        // No share picker, and DOM controls/timing/toasts physically
        // cannot enter the file. (RestrictionTarget produced audio-only
        // files on the teacher's PC, so it is no longer used.)
        const cropElement = recordingCropRef.current;
        // startingRecording flipped the current slide to recording
        // resolution; give that one raster a bounded moment to land so the
        // video starts sharp. Normal teaching stays at display resolution.
        // Timeout proceeds anyway — recording must never hang on this.
        if (cropElement) {
          const want = RECORDING_QUALITY_PRESETS[recordQuality].width;
          const deadline = Date.now() + (want > 1920 ? 4000 : 2000);
          while (Date.now() < deadline) {
            const widest = Math.max(
              0,
              ...Array.from(cropElement.querySelectorAll('canvas')).map((c) => c.width)
            );
            if (widest >= want * 0.95) break;
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        const capture = cropElement ? createSlideCaptureStream(cropElement, recordQuality) : null;
        if (!capture) {
          toast.error('Slide Not Visible', 'The slide area is too small or hidden. Make the lesson visible, then press Record again.');
          return;
        }
        displayStream = capture.stream;
        slideCaptureStopRef.current = capture.stop;
      } else {
        // Window / Entire Screen: classic screen sharing. Everything
        // visible, including controls and timing, will be in the video.
        try {
          displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              frameRate: 30,
              width: { max: RECORDING_QUALITY_PRESETS[recordQuality].width },
              height: { max: RECORDING_QUALITY_PRESETS[recordQuality].height },
              displaySurface: recordSource === 'screen' ? 'monitor' : 'window',
            },
            audio: false,
            selfBrowserSurface: 'exclude',
            surfaceSwitching: 'include',
          } as unknown as DisplayMediaStreamOptions);
        } catch (err) {
          toast.error('Screen Not Shared', recordingErrorMessage(err, 'screen'));
          return;
        }
        const surface = (displayStream.getVideoTracks()[0]?.getSettings() as MediaTrackSettings & { displaySurface?: string })?.displaySurface;
        const expectedSurface = recordSource === 'window' ? 'window' : 'monitor';
        if (surface && surface !== expectedSurface) {
          toast.error('Wrong Screen Selected', `Please choose ${recordSource === 'window' ? 'a Window' : 'Entire Screen'} in the share picker.`);
          return;
        }
      }

      micStream?.getAudioTracks().forEach((track) => { track.enabled = true; });
      if (micEnabled && (!micStream || micStream.getAudioTracks().length === 0)) {
        toast.error('Microphone Problem', 'No microphone track was received. Check Windows microphone permission and try again.');
        return;
      }
      const combinedStream = new MediaStream([
        ...displayStream.getVideoTracks(),
        ...(micStream ? micStream.getAudioTracks() : []),
      ]);
      recordingStreamsRef.current = [displayStream, ...(micStream ? [micStream] : [])];
      recordedChunksRef.current = [];

      // H.264 MP4 first, with explicit codec strings: a bare 'video/mp4'
      // lets Chrome pick AV1/HEVC, which Windows Media Player cannot
      // decode (the file opens as audio-only). If H.264 recording is
      // unavailable, record WebM and finalizeRecording transcodes it to
      // H.264 + AAC before download.
      const mimeCandidates = micStream
        ? [
            'video/mp4;codecs=avc1.640028,mp4a.40.2',
            'video/mp4;codecs=avc1.4D4028,mp4a.40.2',
            'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=vp8,opus',
            'video/webm',
          ]
        : [
            'video/mp4;codecs=avc1.640028',
            'video/mp4;codecs=avc1.4D4028',
            'video/mp4;codecs=avc1.42E01E',
            'video/webm;codecs=vp9',
            'video/webm;codecs=vp8',
            'video/webm',
          ];
      let recorder: MediaRecorder | null = null;
      let mimeType: string | undefined;
      for (const candidate of mimeCandidates) {
        if (!MediaRecorder.isTypeSupported(candidate)) continue;
        try {
          recorder = new MediaRecorder(combinedStream, {
            mimeType: candidate,
            videoBitsPerSecond: RECORDING_QUALITY_PRESETS[recordQuality].videoBitsPerSecond,
            audioBitsPerSecond: 128_000,
          });
          mimeType = candidate;
          break;
        } catch { /* try next format */ }
      }
      if (!recorder) {
        recorder = new MediaRecorder(combinedStream, { videoBitsPerSecond: RECORDING_QUALITY_PRESETS[recordQuality].videoBitsPerSecond });
      }
      startedWithMicRef.current = Boolean(micStream);
      setRecordingPreviewStream(combinedStream);

      recoverySessionRef.current = {
        sessionId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        chunkIndex: 0,
        mimeType: recorder.mimeType || mimeType || 'video/webm',
        failed: false,
      };
      recorder.ondataavailable = (e) => {
        if (e.data.size <= 0) return;
        recordedChunksRef.current.push(e.data);
        const session = recoverySessionRef.current;
        if (session && !session.failed) {
          const index = session.chunkIndex++;
          const chunk = e.data;
          recoveryWriteQueueRef.current = recoveryWriteQueueRef.current
            .then(async () => {
              await saveRecoveryChunk(session.sessionId, index, chunk);
              await saveRecoveryMeta({
                code,
                sessionId: session.sessionId,
                mimeType: session.mimeType,
                seconds: recordSecondsRef.current,
                status: recordingPausedRef.current ? 'paused' : 'recording',
                chunkCount: index + 1,
                updatedAt: Date.now(),
              });
            })
            .catch(() => {
              if (!session.failed) {
                session.failed = true;
                toast.error('Recovery Backup Full', 'Recording continues, but refresh protection stopped (browser storage full). Do not refresh until you press Stop.');
              }
            });
        }
      };

      recorder.onerror = () => {
        toast.error(
          'Recording Stopped',
          'Something went wrong while recording. Your partial recording will still download if available.'
        );
        if (recorder.state !== 'inactive') recorder.stop();
        else {
          stopRecordingTracks();
          setRecording(false);
          setRecordingPaused(false);
          setRecordingPreviewStream(null);
          mediaRecorderRef.current = null;
        }
      };

      recorder.onstop = async () => {
        stopRecordingTracks();
        const finishedSession = recoverySessionRef.current;
        recoverySessionRef.current = null;
        setRecording(false);
        setRecordingPaused(false);
        setRecordingPreviewStream(null);
        mediaRecorderRef.current = null;
        if (recordedChunksRef.current.length === 0) {
          if (finishedSession) clearRecovery(code, finishedSession.sessionId).catch(() => {});
          toast.error('No Recording Saved', 'No video was captured. Click Record and share the Teach Board tab/window.');
          return;
        }
        const type = recorder.mimeType || mimeType || 'video/webm';
        const rawBlob = new Blob(recordedChunksRef.current, { type });
        recordedChunksRef.current = [];
        // MediaRecorder MP4/WebM often has no seek index/duration, so
        // Windows players cannot forward. Remux to seekable fast-start MP4.
        const finalized = await finalizeRecordingBlob(rawBlob);
        const blob = finalized.blob;
        const extension = finalized.extension;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `lesson-${code}-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        if (finishedSession) {
          // Final chunk arrives just before onstop; clear after download
          // is triggered so recovery does not resurface next visit.
          window.setTimeout(() => {
            clearRecovery(code, finishedSession.sessionId).catch(() => {});
          }, 1500);
        }
        if (!finalized.remuxed) {
          toast.error(
            'Video Conversion Failed',
            'The original recording was downloaded instead. If it opens as audio-only in Media Player, play it in Chrome/VLC and tell us — do not delete it.'
          );
        } else {
          toast.success(
            'Recording Downloaded',
            startedWithMicRef.current
              ? 'Play the downloaded file to check your screen and voice.'
              : 'Screen recording downloaded (microphone was off).'
          );
        }
      };

      displayStream.getVideoTracks()[0].onended = () => {
        if (recorder.state !== 'inactive') recorder.stop();
      };

      micStream?.getAudioTracks().forEach((track) => {
        track.onended = () => toast.error('Microphone Disconnected', 'Voice will not record from now. Stop, reconnect the mic, and start a new recording.');
        track.onmute = () => toast.error('Microphone Muted', 'Check the mic mute switch and Windows microphone volume.');
      });
      mediaRecorderRef.current = recorder;
      recorder.start(1000);
      // Warn early if the captured frame is almost entirely white.
      window.setTimeout(() => {
        try {
          const v = document.createElement('video');
          v.muted = true;
          v.srcObject = combinedStream;
          v.play().then(() => {
            const c = document.createElement('canvas');
            c.width = 160; c.height = 90;
            const ctx = c.getContext('2d');
            if (!ctx || !v.videoWidth) return;
            ctx.drawImage(v, 0, 0, 160, 90);
            const data = ctx.getImageData(0, 0, 160, 90).data;
            let white = 0;
            for (let i = 0; i < data.length; i += 16) {
              if (data[i] > 248 && data[i + 1] > 248 && data[i + 2] > 248) white++;
            }
            if (white / (data.length / 16) > 0.985) {
              toast.error('Recording Preview Looks Blank', 'Check the small recording preview. If the slide is not visible, stop and record with Entire Screen.');
            }
            v.srcObject = null;
          }).catch(() => {});
        } catch { /* preview check is best-effort */ }
      }, 1500);
      setRecordingPaused(false);
      setRecording(true);
      toast.success(
        'Recording Started',
        recordSource === 'tab'
          ? micEnabled ? 'Slide + microphone are recording. Controls will not appear in the video.' : 'Slide is recording. Controls will not appear in the video. Microphone is off.'
          : `${recordSource === 'screen' ? 'Entire screen' : 'Selected window'} is recording${micEnabled ? ' with microphone' : ''}. Everything visible in it will appear in the video.`
      );
    } catch (err) {
      console.error('Recording failed:', err);
      toast.error('Recording Failed', recordingErrorMessage(err, 'screen'));
    } finally {
      // If we failed before recording started, release mic/screen at once.
      if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') {
        micStream?.getTracks().forEach((track) => track.stop());
        displayStream?.getTracks().forEach((track) => track.stop());
        if (!recording) recordingStreamsRef.current = [];
      }
      setStartingRecording(false);
    }
    } finally {
      startingRef.current = false;
    }
  };

  const formatDuration = (sec: number) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  // Build phone join URL (uses custom tunnel URL if provided, else public origin, else LAN IP on localhost)
  const isLocalhost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const portPart = window.location.port ? `:${window.location.port}` : '';
  const trimmedTunnel = customPublicOrigin.trim().replace(/\/+$/, '');
  const joinOrigin = trimmedTunnel
    ? trimmedTunnel
    : isLocalhost && lanIp && useLanUrl
      ? `${window.location.protocol}//${lanIp}${portPart}`
      : window.location.origin;
  const phoneJoinUrl = `${joinOrigin}/room/${code}?role=phone`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(phoneJoinUrl);
      setCopied(true);
      toast.success('Join Link Copied', 'Open this link on your phone to write live.');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Copy Failed', 'Please select and copy the URL manually.');
    }
  };

  if (error) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <AlertCircle className="mx-auto h-10 w-10 text-red-500" />
          <h2 className="font-display mt-4 text-xl font-bold text-slate-900">
            Room Not Found
          </h2>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
          <button
            onClick={() => onNavigate('/')}
            className="mt-6 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#7E03FC] px-5 py-2.5 text-sm font-semibold text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </button>
        </div>
      </div>
    );
  }

  const pageStrokes = roomState?.strokesByPage[String(currentPage)] || [];
  // Undo targets the latest stroke on ANY page: drawing on a visible
  // locked slide that is not currentPage left Undo disabled.
  const undoPage = (() => {
    if (pageStrokes.length) return currentPage;
    let bestPage = 0; let bestAt = -1;
    for (const [key, list] of Object.entries(roomState?.strokesByPage || {})) {
      for (const s of list) { const at = Number(String(s.id).split('-')[0]) || 0; if (at >= bestAt) { bestAt = at; bestPage = Number(key); } }
    }
    return bestPage;
  })();
  const activeRemoteList = Object.values(remoteActiveStrokes)
    .filter((entry) => entry.page === currentPage)
    .map((entry) => entry.stroke);
  const activeLaser =
    laserPoint && laserPoint.page === currentPage ? laserPoint.point : null;

  const phoneCount = roomState?.presence.phones || 0;

  return (
    <div
      className={`flex h-screen flex-col overflow-hidden ${
        presentMode ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-900'
      }`}
    >
      {/* Top Toolbar (hidden in Present Mode) */}
      {!presentMode && (
        <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
          <div className="flex items-center gap-3">
            <button
              onClick={() => onNavigate('/')}
              className="cursor-pointer rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              title="Back to Home"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <ArenaLogo />

            <div className="hidden h-6 w-px bg-slate-200 sm:block" />

            <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1">
              <span className="text-[11px] font-medium text-slate-500">ROOM</span>
              <span className="font-mono-code text-xs font-bold tracking-wider text-[#7E03FC]">
                {code}
              </span>
            </div>

            {editingTitle ? (
              <input
                type="text"
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={handleSaveTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveTitle();
                  if (e.key === 'Escape') setEditingTitle(false);
                }}
                className="hidden max-w-[180px] rounded-lg border border-[#7E03FC] bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 outline-none xl:block"
              />
            ) : (
              <button
                onClick={() => {
                  setTitleDraft(roomState?.title || 'Untitled Lesson');
                  setEditingTitle(true);
                }}
                className="hidden max-w-[180px] cursor-pointer truncate rounded-lg px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 xl:block"
                title="Click to rename lesson"
              >
                {roomState?.title || 'Untitled Lesson'}
              </button>
            )}

            <div
              className={`hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium md:flex ${
                phoneCount > 0
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-amber-50 text-amber-700'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  phoneCount > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'
                }`}
              />
              {phoneCount > 0
                ? `${phoneCount} Phone Connected`
                : 'Waiting for Phone'}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.ppt,.pptx,application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileUpload(file);
                e.target.value = '';
              }}
            />

            {totalPages > 0 && (
              <button
                onClick={() => { if (!recording) setShowSlidesPanel((v) => !v); }}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  showSlidesPanel
                    ? 'border-[#7E03FC]/30 bg-[#7E03FC]/10 text-[#7E03FC]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                title="Jump to any slide"
              aria-pressed={showSlidesPanel}
              >
                <Layers className="h-3.5 w-3.5" />
                Slides
              </button>
            )}

            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
            >
              <FileUp className="h-3.5 w-3.5" />
              {uploading ? 'Uploading...' : roomState?.hasFile ? 'Replace File' : 'Upload PDF / PPTX'}
            </button>

            <button
              onClick={openLibraryPicker}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
              title="Load a file from your Library"
            >
              <Library className="h-3.5 w-3.5" />
              Library
            </button>

            <button
              onClick={handleAddBlankSlide}
              disabled={addingBlank}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
              title="Add a blank whiteboard slide"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              {addingBlank ? 'Adding...' : 'Blank Slide'}
            </button>

            <button
              onClick={() => clearPage(currentPage)}
              disabled={!roomState?.hasFile || pageStrokes.length === 0}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Eraser className="h-3.5 w-3.5" />
              Clear Page
            </button>

            <button
              onClick={() => handleDeleteSlide(currentPage)}
              disabled={!roomState?.hasFile || totalPages === 0}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
              title="Delete current slide"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Slide
            </button>

            <button
              onClick={handleExportPdf}
              disabled={!roomState?.hasFile || exporting}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
              title="Download annotated PDF to share with students"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'Exporting...' : 'Download PDF'}
            </button>

            <button
              onClick={() => {
                if (timerRunning) {
                  setTimerRunning(false);
                } else {
                  setTimerRunning(true);
                }
              }}
              onDoubleClick={() => {
                setTimerRunning(false);
                setTimerSeconds(0);
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                timerRunning
                  ? 'border-[#7E03FC]/40 bg-[#7E03FC]/10 text-[#7E03FC]'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="Click to start/pause class timer (double-click to reset)"
            >
              <Timer className="h-3.5 w-3.5" />
              <span className="font-mono-code">
                {timerSeconds > 0 || timerRunning ? formatDuration(timerSeconds) : 'Timer'}
              </span>
            </button>

            <button
              onClick={toggleMic}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                micEnabled
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
              title={micEnabled ? 'Microphone will record your voice. Click to turn mic off.' : 'Microphone is off. Click to record your voice.'}
            >
              {micEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              {micEnabled ? 'Mic On' : 'Mic Off'}
            </button>

            {recording && recordingPreviewStream && (
              <video ref={previewVideoRef} muted playsInline className="h-9 w-16 shrink-0 rounded-lg bg-black object-contain ring-1 ring-slate-300" title="Exact recording preview" />
            )}
            {recording && (
              <button
                onClick={() => setRecordingPause(!recordingPaused)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                  recordingPaused
                    ? 'border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
                title={recordingPaused ? 'Resume the same recording' : 'Pause recording without ending the file'}
                aria-label={recordingPaused ? 'Resume recording' : 'Pause recording'}
              >
                {recordingPaused ? <Play className="h-3.5 w-3.5 fill-current" /> : <Pause className="h-3.5 w-3.5 fill-current" />}
                {recordingPaused ? 'Play' : 'Pause'}
              </button>
            )}

            {!recording && (
              <select
                value={recordSource}
                onChange={(e) => {
                  const v = e.target.value as 'tab' | 'window' | 'screen';
                  setRecordSource(v);
                  if (v !== 'tab') {
                    toast.error(
                      'Controls Will Appear In Video',
                      `${v === 'window' ? 'Window' : 'Entire Screen'} records everything visible, including Pause/Stop, timing and notifications. For a clean slide-only video, choose This Tab (slide only).`
                    );
                  }
                }}
                disabled={startingRecording}
                className="cursor-pointer rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                title="What to record: slide only, a window, or the entire screen"
                aria-label="Recording source"
              >
                <option value="tab">This Tab (slide only)</option>
                <option value="window">Window</option>
                <option value="screen">Entire Screen</option>
              </select>
            )}
            {!recording && (
              <select
                value={recordQuality}
                onChange={(e) => { const v = e.target.value as RecordingQuality; setRecordQuality(v); try { localStorage.setItem('teachboard-record-quality', v); } catch {} }}
                disabled={startingRecording}
                className="cursor-pointer rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                title="Recording quality. 2K/4K need a powerful PC and make large files."
                aria-label="Recording quality"
              >
                <option value="720">HD 720p</option>
                <option value="1080">Full HD 1080p</option>
                <option value="1440">2K/QHD</option>
                <option value="2160">4K</option>
              </select>
            )}

            <button
              onClick={toggleRecording}
              disabled={startingRecording}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60 ${
                recording
                  ? recordingPaused
                    ? 'border-amber-300 bg-amber-500 text-white'
                    : 'border-red-300 bg-red-600 text-white animate-pulse'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title={micEnabled ? 'Record lesson screen + your voice' : 'Record lesson screen only (mic off)'}
            >
              {recording ? (
                <>
                  <Square className="h-3 w-3 fill-current" />
                  {recordingPaused ? 'Paused' : 'Stop'} {formatDuration(recordSeconds)}
                </>
              ) : (
                <>
                  <Video className="h-3.5 w-3.5" />
                  {startingRecording ? 'Starting...' : 'Record'}
                </>
              )}
            </button>

            <button
              onClick={() => setShowSettings(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
              title="Canvas background, grid, dots, and margin settings"
            >
              <Settings className="h-3.5 w-3.5" />
              Canvas
            </button>

            <button
              onClick={() => { if (!recording) setShowQrPanel((v) => !v); }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                showQrPanel
                  ? 'border-[#7E03FC]/30 bg-[#7E03FC]/10 text-[#7E03FC]'
                  : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              Phone Link
            </button>

            <button
              onClick={togglePresentMode}
              disabled={!roomState?.hasFile}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#7E03FC] px-3.5 py-2 text-xs font-semibold text-white shadow-sm shadow-[#7E03FC]/25 transition hover:bg-[#6902D4] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Present
            </button>
          </div>
        </header>
      )}

      {/* Upload Error Banner */}
      {uploadError && !presentMode && (
        <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
          <span>{uploadError}</span>
          <button
            onClick={() => setUploadError(null)}
            className="cursor-pointer font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Recovered recording banner (saved before a refresh/crash) */}
      {recoveryMeta && !recording && !presentMode && (
        <div className="flex flex-wrap items-center gap-3 border-b border-violet-200 bg-violet-50 px-4 py-2.5 text-xs font-medium text-violet-950">
          <span className="flex items-center gap-2">
            <Video className="h-4 w-4 shrink-0 text-[#7E03FC]" />
            Recovered recording found ({formatDuration(recoveryMeta.seconds)}
            {recoveryMeta.status === 'paused' ? ', was paused' : ''}) from before the page
            refreshed. Download it, then start a new recording to continue.
          </span>
          <span className="ml-auto flex items-center gap-2">
            <button
              onClick={downloadRecoveredRecording}
              disabled={recoveryBusy}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#7E03FC] px-3 py-1.5 font-bold text-white transition hover:bg-[#6902D4] disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              {recoveryBusy ? 'Preparing...' : 'Download Recovered'}
            </button>
            <button
              onClick={discardRecoveredRecording}
              disabled={recoveryBusy}
              className="cursor-pointer rounded-lg border border-violet-300 bg-white px-3 py-1.5 font-semibold text-violet-900 transition hover:bg-violet-100 disabled:opacity-60"
            >
              Discard
            </button>
          </span>
        </div>
      )}

      {/* Main Content Area */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Slide Quick-Jump Sidebar */}
        <AnimatePresence>
          {!presentMode && showSlidesPanel && totalPages > 0 && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 200, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="hidden shrink-0 overflow-y-auto border-r border-slate-200 bg-white p-3 md:block"
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Slides ({totalPages})
                </span>
              </div>
              <div className="space-y-1.5">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((num) => {
                  const count = roomState?.strokesByPage[String(num)]?.length || 0;
                  const active = num === currentPage;
                  return (
                    <div
                      key={num}
                      className={`group flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                        active
                          ? 'bg-[#7E03FC] text-white shadow-xs'
                          : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <button
                        onClick={() => changePage(num)}
                        className="flex flex-1 cursor-pointer items-center justify-between text-left"
                      >
                        <span>Slide {num}</span>
                        {count > 0 && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-[#7E03FC]/10 text-[#7E03FC]'
                            }`}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteSlide(num);
                        }}
                        className={`ml-1.5 cursor-pointer rounded p-1 opacity-0 transition group-hover:opacity-100 ${
                          active ? 'hover:bg-white/20 text-white' : 'hover:bg-red-100 text-red-600'
                        }`}
                        title={`Delete Slide ${num}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* Slide Viewport */}
        <div
          className={`relative flex flex-1 flex-col items-center justify-center overflow-hidden ${
            presentMode ? 'p-0' : 'p-2 sm:p-3'
          }`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0];
            if (file) handleFileUpload(file);
          }}
        >
          {!roomState?.hasFile ? (
            <div className="flex max-w-md flex-col items-center rounded-3xl border-2 border-dashed border-slate-300 bg-white p-10 text-center shadow-xs">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#7E03FC]/10 text-[#7E03FC]">
                <UploadCloud className="h-7 w-7" />
              </div>
              <h2 className="font-display mt-4 text-lg font-bold text-slate-900">
                Upload your lecture PDF or PPTX
              </h2>
              <p className="mt-1.5 text-sm text-slate-500">
                Drag and drop a PDF or PowerPoint (.pptx) here, or start with a blank
                whiteboard slide.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#7E03FC] px-5 py-3 text-sm font-semibold text-white shadow-md shadow-[#7E03FC]/20 transition hover:bg-[#6902D4]"
                >
                  <FileUp className="h-4 w-4" />
                  {uploading ? 'Uploading...' : 'Choose PDF or PPTX'}
                </button>
                <button
                  onClick={handleAddBlankSlide}
                  disabled={addingBlank}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <FilePlus2 className="h-4 w-4" />
                  Start Blank Board
                </button>
              </div>
            </div>
          ) : (
            <div ref={recordingCropRef} className={`relative min-h-0 w-full flex-1 overflow-hidden ${recording ? "recording-crop" : ""}`}>
              {layoutMode === 'continuous' && pdf ? (
            <ContinuousCanvas
              pdf={pdf}
              totalPages={totalPages}
              currentPage={currentPage}
              strokesByPage={roomState.strokesByPage}
              remoteActiveStrokes={remoteActiveStrokes}
              canvasSettings={canvasSettings}
              viewport={viewport}
              laserPoint={laserPoint}
              interactive={presentMode && !presentControlsHidden}
              tool={presentTool}
              color={presentColor}
              strokeSize={presentStrokeSize}
              strokeOpacity={presentOpacity}
              onLaserMove={(pageNum, point) => emitLaserMove(pageNum, point)}
              onLaserEnd={emitLaserEnd}
              onStrokeStart={(pageNum, stroke) => emitStrokeStart(pageNum, stroke)}
              onStrokePoints={(pageNum, strokeId, points) => emitStrokePoints(pageNum, strokeId, points)}
              onStrokeEnd={(pageNum, stroke) => emitStrokeEnd(pageNum, stroke)}
              onStrokeCancel={emitStrokeCancel}
              onSelectPage={(p) => changePage(p)}
              onDeletePage={!presentMode ? handleDeleteSlide : undefined}
              onViewportChange={updateViewport}
              renderMinWidth={(recording || startingRecording) && recordSource === 'tab' ? RECORDING_QUALITY_PRESETS[recordQuality].width : undefined}
            />
          ) : (
            <SlideCanvas
              pdf={pdf}
              pageNumber={currentPage}
              strokes={pageStrokes}
              remoteActiveStrokes={activeRemoteList}
              canvasSettings={canvasSettings}
              viewport={viewport}
              laserPoint={activeLaser}
              interactive={presentMode && !presentControlsHidden}
              tool={presentTool}
              color={presentColor}
              strokeSize={presentStrokeSize}
              strokeOpacity={presentOpacity}
              onLaserMove={(point) => emitLaserMove(currentPage, point)}
              onLaserEnd={emitLaserEnd}
              onStrokeStart={(stroke) => emitStrokeStart(currentPage, stroke)}
              onStrokePoints={(strokeId, points) => emitStrokePoints(currentPage, strokeId, points)}
              onStrokeEnd={(stroke) => emitStrokeEnd(currentPage, stroke)}
              onStrokeCancel={emitStrokeCancel}
              allowPanOnDrag={panMode}
              onViewportChange={updateViewport}
              renderMinWidth={(recording || startingRecording) && recordSource === 'tab' ? RECORDING_QUALITY_PRESETS[recordQuality].width : undefined}
            />
              )}
            </div>
          )}

          {/* Non-overlapping Bottom Controls Bar */}
          {roomState?.hasFile && !presentMode && (
            <div className="mt-2 flex h-11 w-full shrink-0 items-center justify-between gap-2 overflow-x-auto px-1">
              <div className="flex shrink-0 items-center gap-1.5 rounded-2xl bg-white/95 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-slate-700 shadow-sm ring-1 ring-slate-200">
                <button
                  onClick={() =>
                    animateZoomBy(-0.15)
                  }
                  className="cursor-pointer rounded-lg p-1 hover:bg-slate-100"
                  title="Zoom out (synced)"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="font-mono-code min-w-[48px] text-center tabular-nums">
                  {Math.round(viewport.zoom * 100)}%
                </span>
                <button
                  onClick={() =>
                    animateZoomBy(0.15)
                  }
                  className="cursor-pointer rounded-lg p-1 hover:bg-slate-100"
                  title="Zoom in (synced)"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>

                <button
                  onClick={() => setPanMode((v) => !v)}
                  className={`cursor-pointer rounded-lg p-1 transition ${
                    panMode ? 'bg-[#7E03FC] text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                  title="Drag to move / pan canvas (synced)"
                  aria-label="Move / pan canvas"
                  aria-pressed={panMode}
                >
                  <Hand className="h-3.5 w-3.5" />
                </button>

                <button
                  onClick={() => animateViewportTo({ zoom: 1, panX: 0, panY: 0 })}
                  disabled={
                    viewport.zoom === 1 && viewport.panX === 0 && viewport.panY === 0
                  }
                  className="cursor-pointer rounded-lg p-1 text-slate-500 hover:bg-slate-100 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                  title="Reset zoom & position"
                  aria-label="Reset zoom and position"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>

                <div className="mx-0.5 h-4 w-px bg-slate-200" />

                <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-[11px]">
                  <button
                    onClick={() => updateCanvasSettings({ docScale: 1 })}
                    aria-pressed={canvasSettings.docScale >= 0.99}
                    className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                      canvasSettings.docScale >= 0.99
                        ? 'bg-[#7E03FC] text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Full Slide
                  </button>
                  <button
                    onClick={() => updateCanvasSettings({ docScale: 0.85 })}
                    aria-pressed={canvasSettings.docScale < 0.99}
                    className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                      canvasSettings.docScale < 0.99
                        ? 'bg-[#7E03FC] text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    On Canvas
                  </button>
                </div>

                <div className="mx-0.5 h-4 w-px bg-slate-200" />

                <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-[11px]">
                  <button
                    onClick={() => updateCanvasSettings({ layoutMode: 'single' })}
                    aria-pressed={layoutMode === 'single'}
                    className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                      layoutMode === 'single'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    1-by-1
                  </button>
                  <button
                    onClick={() => updateCanvasSettings({ layoutMode: 'continuous' })}
                    aria-pressed={layoutMode === 'continuous'}
                    className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                      layoutMode === 'continuous'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    All Pages
                  </button>
                </div>
              </div>

              {totalPages > 0 && (
                <div className="flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-slate-700 shadow-sm ring-1 ring-slate-200">
                  <button
                    onClick={handlePrevPage}
                    disabled={currentPage <= 1}
                    className="cursor-pointer rounded-full p-1 transition hover:bg-black/10 disabled:opacity-30"
                    title="Previous slide (Left arrow)"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-mono-code min-w-[66px] text-center text-xs font-semibold">
                    {currentPage} / {totalPages}
                  </span>
                  <button
                    onClick={handleNextPage}
                    disabled={currentPage >= totalPages}
                    className="cursor-pointer rounded-full p-1 transition hover:bg-black/10 disabled:opacity-30"
                    title="Next slide (Right arrow)"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Recording controls are NEVER hidden: while recording or
              paused in fullscreen/Present, timer + Pause/Play + Stop stay
              visible and reachable even after Hide hides the toolbar. */}
          {recording && presentMode && (
            <div data-recording-controls className="fixed top-3 left-3 z-50 flex h-11 max-w-[calc(100vw-1.5rem)] items-center gap-1.5 rounded-full bg-slate-900/92 pr-1.5 pl-3 text-white shadow-lg ring-1 ring-white/20 backdrop-blur-md sm:top-4 sm:left-4 sm:gap-2" role="status" aria-live="polite">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${recordingPaused ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
              {recordingPreviewStream && (
                <video ref={presentPreviewVideoRef} muted playsInline className="hidden h-8 w-14 shrink-0 rounded-md bg-black object-contain sm:block" title="Exact recording preview" />
              )}
              <span className="text-xs font-bold whitespace-nowrap">
                <span className="hidden sm:inline">{recordingPaused ? 'Paused' : 'Recording'} </span><span className="font-mono-code tabular-nums">{formatDuration(recordSeconds)}</span>
              </span>
              <button
                onClick={() => setRecordingPause(!recordingPaused)}
                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-bold text-white transition ${recordingPaused ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-amber-500 hover:bg-amber-400'}`}
                aria-label={recordingPaused ? 'Resume recording' : 'Pause recording'}
                title={recordingPaused ? 'Resume the same recording' : 'Pause recording'}
              >
                {recordingPaused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4 fill-current" />}
                {recordingPaused ? 'Play' : 'Pause'}
              </button>
              <button
                onClick={toggleRecording}
                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-bold text-white transition hover:bg-red-600"
                aria-label="Stop and save recording"
                title="Stop and save recording"
              >
                <Square className="h-3.5 w-3.5 fill-current" /> Stop
              </button>
            </div>
          )}

          {/* Present Mode: manual Hide/Show Controls (never auto-hides) */}
          {roomState?.hasFile && presentMode && presentControlsHidden && (
            <DraggableShowToolsButton
              label="Show Controls"
              onShow={() => setPresentControlsHidden(false)}
            />
          )}
          {roomState?.hasFile && presentMode && !presentControlsHidden && totalPages > 0 && (
            <PresentToolbar
              currentPage={currentPage}
              totalPages={totalPages}
              tool={presentTool}
              settings={toolSettings}
              styleOpen={showPresentStyle}
              recording={recording}
              startingRecording={startingRecording}
              canUndo={undoPage > 0}
              canRedo={(roomState?.redoCountByPage?.[String(currentPage)] || 0) > 0}
              onPrevPage={handlePrevPage}
              onNextPage={handleNextPage}
              onSelectTool={selectPresentTool}
              onToggleStyle={() => setShowPresentStyle((v) => !v)}
              onUpdateSettings={updateToolSettings}
              onPickColor={pickPresentColor}
              onUndo={() => undoPage && undoStroke(undoPage)}
              onRedo={() => redoStroke(currentPage)}
              onRecord={toggleRecording}
              onHide={() => { setShowPresentStyle(false); setPresentControlsHidden(true); }}
              onExit={togglePresentMode}
            />
          )}
        </div>

        {/* Connect Phone Side Panel (hidden in Present Mode) */}
        <AnimatePresence>
          {!presentMode && showQrPanel && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 320, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="hidden shrink-0 overflow-y-auto border-l border-slate-200 bg-white lg:block"
            >
              <div className="p-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-slate-900">
                    Connect Your Phone
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                      connected ? 'text-emerald-600' : 'text-slate-400'
                    }`}
                  >
                    <Wifi className="h-3 w-3" />
                    {connected ? 'Live' : 'Connecting'}
                  </span>
                </div>

                <p className="mt-1 text-xs text-slate-500">
                  Scan this QR code with your phone camera to start writing on your
                  slides.
                </p>

                <div className="mt-4 flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-5">
                  <div className="rounded-xl bg-white p-3 shadow-xs">
                    <QRCodeSVG
                      value={phoneJoinUrl}
                      size={168}
                      fgColor="#0F172A"
                      level="M"
                    />
                  </div>

                  <div className="mt-4 text-center">
                    <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                      Room Code
                    </span>
                    <div className="font-mono-code mt-0.5 text-2xl font-bold tracking-[0.2em] text-[#7E03FC]">
                      {code}
                    </div>
                  </div>
                </div>

                {isLocalhost ? (
                  <div className="mt-3 space-y-2">
                    {lanIp && (
                      <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-600">
                        <span>Same Wi-Fi IP ({lanIp})</span>
                        <input
                          type="checkbox"
                          checked={useLanUrl}
                          onChange={(e) => setUseLanUrl(e.target.checked)}
                          className="accent-[#7E03FC]"
                        />
                      </label>
                    )}
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                        <Globe className="h-3.5 w-3.5 text-[#7E03FC]" />
                        Different Network / Tunnel URL
                      </div>
                      <input
                        type="url"
                        value={customPublicOrigin}
                        onChange={(e) => setCustomPublicOrigin(e.target.value)}
                        placeholder="https://your-app.onrender.com"
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#7E03FC]"
                      />
                      <p className="mt-1 text-[10px] leading-snug text-slate-400">
                        When deployed online, this works across any network automatically.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-700">
                    <Globe className="h-3.5 w-3.5 shrink-0" />
                    Works across any Wi-Fi or mobile network.
                  </div>
                )}

                <div className="mt-4">
                  <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Join Link
                  </label>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={phoneJoinUrl}
                      className="w-full truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-600 outline-none"
                    />
                    <button
                      onClick={handleCopyLink}
                      className="shrink-0 cursor-pointer rounded-lg border border-slate-200 bg-white p-2 text-slate-600 transition hover:border-[#7E03FC]/40 hover:text-[#7E03FC]"
                      title="Copy join link"
                    >
                      {copied ? (
                        <Check className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <a
                  href={`/room/${code}?role=phone`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-[#7E03FC]/30 bg-[#7E03FC]/5 px-4 py-2.5 text-xs font-semibold text-[#7E03FC] transition hover:bg-[#7E03FC]/10"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Phone View in New Tab
                </a>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
      {/* Teacher-only lecture cue. Rendered OUTSIDE recordingCropRef on
          purpose: slide-only recording composites only canvases inside
          that container, so this DOM panel stays out of the video. */}
      <LectureCuePanel
        code={code}
        pdf={
          roomState?.hasFile && loadedPdfVersion === roomState.fileVersion ? pdf : null
        }
        fileKey={
          roomState?.hasFile && loadedPdfVersion === roomState.fileVersion
            ? `${roomState.fileVersion}:${roomState.fileName || ''}`
            : ''
        }
        fileName={roomState?.fileName || null}
        currentPage={currentPage}
        presentMode={presentMode}
        sidePanelOpen={showQrPanel}
        presentControlsHidden={presentControlsHidden}
        recordSource={recordSource}
      />
      <CanvasSettingsModal
        open={showSettings}
        settings={canvasSettings}
        onChange={updateCanvasSettings}
        onClose={() => setShowSettings(false)}
      />

      {/* Library Picker Modal */}
      <AnimatePresence>
        {showLibraryModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
            onClick={() => setShowLibraryModal(false)}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Library className="h-5 w-5 text-[#7E03FC]" />
                  <h3 className="font-display text-lg font-bold text-slate-900">
                    Load from Library
                  </h3>
                </div>
                <button
                  onClick={() => setShowLibraryModal(false)}
                  className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {libraryError ? (
                <p className="mt-4 rounded-xl bg-amber-50 p-4 text-xs font-medium text-amber-800">
                  {libraryError}
                </p>
              ) : libraryItems.length === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  No files in your Library yet. Upload a PDF/PPTX in this room or on
                  the Home page Library tab.
                </p>
              ) : (
                <div className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
                  {libraryItems.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => handleUseLibraryItem(item.id)}
                      className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-slate-200 p-3 text-left transition hover:border-[#7E03FC]/40 hover:bg-[#7E03FC]/5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <FileText className="h-5 w-5 shrink-0 text-[#7E03FC]" />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-slate-900">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {item.totalPages} {item.totalPages === 1 ? 'page' : 'pages'}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-lg bg-[#7E03FC] px-3 py-1 text-xs font-semibold text-white">
                        Load
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
