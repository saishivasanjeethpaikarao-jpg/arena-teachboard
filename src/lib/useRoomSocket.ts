import { useEffect, useRef, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import type {
  CanvasSettings,
  Point,
  RoomPresence,
  RoomState,
  Stroke,
  ViewportState,
} from '../types';
import { clampViewport, zoomAtAnchor } from './viewport';

export type RecordingStatus = 'idle' | 'recording' | 'paused';
export interface RecordingState { status: RecordingStatus; seconds: number; }
export interface RecordingCommand { action: 'pause' | 'resume'; id: number; }

export function useRoomSocket(code: string, role: 'laptop' | 'phone') {
  const roomCode = String(code || '').toUpperCase();
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  // Synchronous mirror: undo must know the exact stroke id BEFORE the
  // socket emit. Reading it inside a setState updater emitted
  // strokeId=undefined (updater runs later), so the server popped a
  // different/no stroke and the in-flight stroke-end re-added the
  // "undone" stroke — undo click consumed, nothing removed (locked
  // slide, v2.31).
  const roomStateRef = useRef<RoomState | null>(null);
  useEffect(() => { roomStateRef.current = roomState; }, [roomState]);
  const undoneIdsRef = useRef<Set<string>>(new Set());
  // Local stroke ledger (phone Undo fix, v2.34): strokes drawn on THIS
  // device, independent of roomState. Any later sync (HTTP hydrate,
  // room-state, strokes-replaced) that lands before the server stored
  // our stroke-end used to wipe it from roomState and Undo stayed
  // disabled after drawing on the phone. The ledger keeps Undo
  // enabled and undoStroke can target the stroke from here directly.
  const localStrokesRef = useRef<Map<string, { page: number; stroke: Stroke; at: number }>>(new Map());
  const [localUndoPage, setLocalUndoPage] = useState(0);
  const refreshLocalUndoPage = useCallback(() => {
    let bestPage = 0; let bestAt = -1;
    for (const entry of localStrokesRef.current.values()) {
      if (undoneIdsRef.current.has(entry.stroke.id)) continue;
      if (entry.at >= bestAt) { bestAt = entry.at; bestPage = entry.page; }
    }
    setLocalUndoPage(bestPage);
  }, []);
  const [remoteActiveStrokes, setRemoteActiveStrokes] = useState<
    Record<string, { page: number; stroke: Stroke }>
  >({});
  const [laserPoint, setLaserPoint] = useState<{ page: number; point: Point } | null>(
    null
  );
  const [viewport, setViewport] = useState<ViewportState>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  // Latest viewport, mirrored in a ref so updateViewport can resolve a
  // functional updater against the current value without waiting for a render.
  const viewportRef = useRef<ViewportState>({ zoom: 1, panX: 0, panY: 0 });
  useEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);

  // Socket emit throttle for viewport updates (pinch / pan / wheel): the local
  // state updates instantly so the gesture feels smooth, but the socket only
  // carries at most one update per 50ms, with a trailing emit so the final
  // zoom/pan always reaches the other screen. Emitting on every touchmove
  // flooded the socket and made zooming laggy on both screens.
  const lastViewportEmitRef = useRef(0);
  const pendingViewportRef = useRef<ViewportState | null>(null);
  const viewportEmitTimerRef = useRef<number | null>(null);
  const emitViewportThrottled = useCallback(
    (vp: ViewportState) => {
      const now = Date.now();
      const elapsed = now - lastViewportEmitRef.current;
      if (elapsed >= 50) {
        lastViewportEmitRef.current = now;
        socketRef.current?.emit('viewport-update', { code: roomCode, viewport: vp });
        return;
      }
      pendingViewportRef.current = vp;
      if (viewportEmitTimerRef.current === null) {
        viewportEmitTimerRef.current = window.setTimeout(() => {
          viewportEmitTimerRef.current = null;
          const pending = pendingViewportRef.current;
          pendingViewportRef.current = null;
          if (pending) {
            lastViewportEmitRef.current = Date.now();
            socketRef.current?.emit('viewport-update', {
              code: roomCode,
              viewport: pending,
            });
          }
        }, 50 - elapsed);
      }
    },
    [roomCode]
  );
  const viewportAnimRef = useRef<number | null>(null);
  const lastLocalViewportAtRef = useRef(0);
  const cancelViewportAnim = useCallback(() => {
    if (viewportAnimRef.current !== null) {
      cancelAnimationFrame(viewportAnimRef.current);
      viewportAnimRef.current = null;
    }
  }, []);
  const [remotePresent, setRemotePresent] = useState<boolean | null>(null);
  const [recordingState, setRecordingState] = useState<RecordingState>({ status: 'idle', seconds: 0 });
  const [recordingCommand, setRecordingCommand] = useState<RecordingCommand | null>(null);

  useEffect(() => {
    let cancelled = false;

    let socketStateSeen = false;
    const hydrateViaHttp = async () => {
      try {
        const res = await fetch(`/api/rooms/${roomCode}`);
        if (!res.ok) {
          if (res.status === 404 && !cancelled) {
            setError('Room not found. Check the room code and try again.');
          }
          return;
        }
        const data: RoomState = await res.json();
        if (!cancelled && !socketStateSeen) {
          // Merge, never overwrite: HTTP hydrate landing after a local
          // draw wiped the optimistic stroke and disabled phone Undo.
          setRoomState((prev) => {
            if (!prev) return data;
            const merged: RoomState['strokesByPage'] = { ...data.strokesByPage };
            for (const [key, list] of Object.entries(prev.strokesByPage || {})) {
              const serverList = merged[key] || [];
              const extra = list.filter((st) => !undoneIdsRef.current.has(st.id) && !serverList.some((x) => x.id === st.id));
              if (extra.length) merged[key] = [...serverList, ...extra];
            }
            return { ...data, strokesByPage: merged };
          });
          if (data.viewport) {
            viewportRef.current = clampViewport(data.viewport);
            setViewport(viewportRef.current);
          }
        }
      } catch {
        // Ignore transient offline error
      }
    };

    hydrateViaHttp();

    // Use polling-first transport so mobile networks + Cloudflare/Render proxies connect reliably, then upgrade to WS
    const socket = io({
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
    });
    socketRef.current = socket;

    // Fallback HTTP reconciliation if socket disconnects or stalls
    const fallbackTimer = window.setInterval(() => {
      if (!socket.connected) {
        hydrateViaHttp();
      }
    }, 3000);

    socket.on('connect', () => {
      setConnected(true);
      setError(null);
      socket.emit('join-room', { code: roomCode, role });
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('room-error', ({ message }: { message: string }) => {
      setError(message);
    });

    socket.on('room-state', (state: RoomState) => {
      socketStateSeen = true;
      // Merge, never overwrite optimistic local strokes: a room-state
      // landing before the server stored our stroke-end wiped it and
      // Undo stayed disabled after drawing (locked slide).
      setRoomState((prev) => {
        if (!prev) return state;
        const merged: RoomState['strokesByPage'] = { ...state.strokesByPage };
        for (const [key, list] of Object.entries(prev.strokesByPage || {})) {
          const serverList = merged[key] || [];
          const extra = list.filter((s) => !undoneIdsRef.current.has(s.id) && !serverList.some((x) => x.id === s.id));
          if (extra.length) merged[key] = [...serverList, ...extra];
        }
        return { ...state, strokesByPage: merged };
      });
      if (state.recordingState) setRecordingState(state.recordingState);
      if (typeof state.present === 'boolean') setRemotePresent(state.present);
      if (state.viewport && Date.now() - lastLocalViewportAtRef.current >= 250) {
        viewportRef.current = clampViewport(state.viewport);
        setViewport(viewportRef.current);
      }
    });

    socket.on('file-updated', (state: RoomState) => {
      setRoomState(state);
      setRemoteActiveStrokes({});
      setLaserPoint(null);
    });

    socket.on('pages-updated', ({ totalPages }: { totalPages: number }) => {
      setRoomState((prev) => (prev ? { ...prev, totalPages } : prev));
    });

    socket.on('page-changed', ({ page }: { page: number }) => {
      setRoomState((prev) => (prev ? { ...prev, currentPage: page } : prev));
      setRemoteActiveStrokes({});
      setLaserPoint(null);
    });

    socket.on('presence-update', (presence: RoomPresence) => {
      setRoomState((prev) => (prev ? { ...prev, presence } : prev));
    });

    socket.on('present-toggled', ({ present }: { present: boolean }) => {
      setRemotePresent(present);
    });

    socket.on('recording-state', ({ state }: { state: RecordingState }) => {
      if (state && ['idle', 'recording', 'paused'].includes(state.status)) {
        setRecordingState({ status: state.status, seconds: Math.max(0, Number(state.seconds) || 0) });
      }
    });

    socket.on('recording-command', ({ action, id }: RecordingCommand) => {
      if (action === 'pause' || action === 'resume') setRecordingCommand({ action, id: Number(id) || Date.now() });
    });

    socket.on('stroke-start', ({ page, stroke }: { page: number; stroke: Stroke }) => {
      setRemoteActiveStrokes((prev) => ({
        ...prev,
        [stroke.id]: { page, stroke: { ...stroke, points: [...stroke.points] } },
      }));
    });

    socket.on(
      'stroke-points',
      ({ page, strokeId, points }: { page: number; strokeId: string; points: Point[] }) => {
        setRemoteActiveStrokes((prev) => {
          const entry = prev[strokeId];
          if (!entry || entry.page !== page) return prev;
          return {
            ...prev,
            [strokeId]: {
              page,
              stroke: {
                ...entry.stroke,
                points: [...entry.stroke.points, ...points],
              },
            },
          };
        });
      }
    );

    socket.on('stroke-end', ({ page, stroke }: { page: number; stroke: Stroke }) => {
      if (undoneIdsRef.current.has(stroke.id)) return;
      setRemoteActiveStrokes((prev) => {
        if (!prev[stroke.id]) return prev;
        const next = { ...prev };
        delete next[stroke.id];
        return next;
      });
      setRoomState((prev) => {
        if (!prev) return prev;
        const pageKey = String(page);
        const existing = prev.strokesByPage[pageKey] || [];
        if (existing.some((s) => s.id === stroke.id)) return prev;
        return {
          ...prev,
          strokesByPage: {
            ...prev.strokesByPage,
            [pageKey]: [...existing, stroke],
          },
          redoCountByPage: {
            ...(prev.redoCountByPage || {}),
            [pageKey]: 0,
          },
        };
      });
    });

    socket.on('stroke-cancel', ({ strokeId }: { strokeId: string }) => {
      setRemoteActiveStrokes((prev) => {
        if (!prev[strokeId]) return prev;
        const next = { ...prev };
        delete next[strokeId];
        return next;
      });
    });

    socket.on('laser-move', ({ page, point }: { page: number; point: Point }) => {
      setLaserPoint({ page, point });
    });

    socket.on('laser-end', () => {
      setLaserPoint(null);
    });

    socket.on(
      'canvas-settings-updated',
      ({ canvasSettings }: { canvasSettings: CanvasSettings }) => {
        setRoomState((prev) => (prev ? { ...prev, canvasSettings } : prev));
      }
    );

    socket.on('viewport-updated', ({ viewport: vp }: { viewport: ViewportState }) => {
      const target = clampViewport(vp);
      // While this device is actively zooming/panning, its own gesture is
      // authoritative; a remote frame landing mid-gesture would yank the
      // page back for one frame. The other device's trailing emit after
      // both stop still applies.
      if (Date.now() - lastLocalViewportAtRef.current < 250) return;
      const from = viewportRef.current;
      const jump = Math.abs(target.zoom - from.zoom);
      cancelViewportAnim();
      if (jump < 0.02) {
        viewportRef.current = target;
        setViewport(target);
        return;
      }
      // Remote zooms arrive throttled; interpolate briefly so the other
      // screen glides instead of stepping 20 times a second.
      const startedAt = performance.now();
      const duration = 110;
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const current: ViewportState = {
          zoom: from.zoom + (target.zoom - from.zoom) * eased,
          panX: from.panX + (target.panX - from.panX) * eased,
          panY: from.panY + (target.panY - from.panY) * eased,
        };
        viewportRef.current = current;
        setViewport(current);
        viewportAnimRef.current = t < 1 ? requestAnimationFrame(step) : null;
      };
      viewportAnimRef.current = requestAnimationFrame(step);
    });

    socket.on(
      'strokes-replaced',
      ({
        page,
        strokes,
        redoCount,
      }: {
        page: number;
        strokes: Stroke[];
        redoCount?: number;
      }) => {
        setRemoteActiveStrokes((prev) => {
          const next: Record<string, { page: number; stroke: Stroke }> = {};
          for (const [id, entry] of Object.entries(prev)) {
            if (entry.page !== page) next[id] = entry;
          }
          return next;
        });
        setRoomState((prev) => {
          if (!prev) return prev;
          // Keep this device's just-drawn stroke if the server list
          // predates it (undo/clear of an older stroke landing first
          // wiped it and disabled phone Undo). Undone ids excluded.
          const localExtra = [...localStrokesRef.current.values()]
            .filter((e) => e.page === page && Date.now() - e.at < 15000
              && !undoneIdsRef.current.has(e.stroke.id)
              && !strokes.some((st) => st.id === e.stroke.id))
            .map((e) => e.stroke);
          return {
            ...prev,
            strokesByPage: {
              ...prev.strokesByPage,
              [String(page)]: localExtra.length ? [...strokes, ...localExtra] : strokes,
            },
            redoCountByPage: {
              ...(prev.redoCountByPage || {}),
              [String(page)]: redoCount ?? prev.redoCountByPage?.[String(page)] ?? 0,
            },
          };
        });
      }
    );

    return () => {
      cancelled = true;
      cancelViewportAnim();
      if (viewportEmitTimerRef.current !== null) {
        window.clearTimeout(viewportEmitTimerRef.current);
        viewportEmitTimerRef.current = null;
      }
      pendingViewportRef.current = null;
      window.clearInterval(fallbackTimer);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [roomCode, role, cancelViewportAnim]);

  const setTotalPages = useCallback(
    (totalPages: number) => {
      socketRef.current?.emit('set-total-pages', { code: roomCode, totalPages });
    },
    [roomCode]
  );

  const changePage = useCallback(
    (page: number) => {
      setRoomState((prev) => (prev ? { ...prev, currentPage: page } : prev));
      if (socketRef.current?.connected) {
        socketRef.current.emit('change-page', { code: roomCode, page });
      } else {
        fetch(`/api/rooms/${roomCode}/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ page }),
        }).catch(() => {});
      }
    },
    [roomCode]
  );

  const emitStrokeStart = useCallback(
    (page: number, stroke: Stroke) => {
      // Ledger at START, not only at end (phone Undo, locked slide):
      // if pointerup never lands (scroll takeover / drag out /
      // pointercancel) the painted stroke still has an Undo target.
      undoneIdsRef.current.delete(stroke.id);
      localStrokesRef.current.set(stroke.id, { page, stroke, at: Date.now() });
      refreshLocalUndoPage();
      socketRef.current?.emit('stroke-start', { code: roomCode, page, stroke });
    },
    [roomCode, refreshLocalUndoPage]
  );

  const emitStrokePoints = useCallback(
    (page: number, strokeId: string, points: Point[]) => {
      socketRef.current?.emit('stroke-points', {
        code: roomCode,
        page,
        strokeId,
        points,
      });
    },
    [roomCode]
  );

  const emitStrokeEnd = useCallback(
    (page: number, stroke: Stroke) => {
      undoneIdsRef.current.delete(stroke.id);
      localStrokesRef.current.set(stroke.id, { page, stroke, at: Date.now() });
      refreshLocalUndoPage();
      if (roomStateRef.current) {
        const key = String(page);
        const existing = roomStateRef.current.strokesByPage[key] || [];
        if (!existing.some((x) => x.id === stroke.id)) {
          roomStateRef.current = { ...roomStateRef.current,
            strokesByPage: { ...roomStateRef.current.strokesByPage, [key]: [...existing, stroke] } };
        }
      }
      setRoomState((prev) => {
        if (!prev) return prev;
        const pageKey = String(page);
        const existing = prev.strokesByPage[pageKey] || [];
        if (existing.some((s) => s.id === stroke.id)) return prev;
        return {
          ...prev,
          strokesByPage: {
            ...prev.strokesByPage,
            [pageKey]: [...existing, stroke],
          },
          redoCountByPage: {
            ...(prev.redoCountByPage || {}),
            [pageKey]: 0,
          },
        };
      });
      socketRef.current?.emit('stroke-end', { code: roomCode, page, stroke });
    },
    [roomCode, refreshLocalUndoPage]
  );

  const emitStrokeCancel = useCallback(
    (strokeId: string) => {
      localStrokesRef.current.delete(strokeId);
      refreshLocalUndoPage();
      socketRef.current?.emit('stroke-cancel', { code: roomCode, strokeId });
    },
    [roomCode, refreshLocalUndoPage]
  );

  const emitLaserMove = useCallback(
    (page: number, point: Point) => {
      setLaserPoint({ page, point });
      socketRef.current?.emit('laser-move', { code: roomCode, page, point });
    },
    [roomCode]
  );

  const emitLaserEnd = useCallback(() => {
    setLaserPoint(null);
    socketRef.current?.emit('laser-end', { code: roomCode });
  }, [roomCode]);

  const undoStroke = useCallback(
    (page: number) => {
      const key = String(page);
      const list = roomStateRef.current?.strokesByPage[key] || [];
      // Fallback: roomState may have been wiped by a sync landing
      // before the server stored our stroke — target the ledger.
      const localLatest = [...localStrokesRef.current.values()]
        .filter((e) => e.page === page && !undoneIdsRef.current.has(e.stroke.id))
        .sort((a, b) => b.at - a.at)[0];
      if (!list.length && !localLatest) return; // nothing to undo
      // Newest wins: a just-drawn stroke may not be in roomState yet,
      // and list-last may be an older stroke on the same page.
      const listLast = list[list.length - 1];
      const removedId = localLatest && (!listLast || localLatest.at >= (Number(String(listLast.id).split('-')[0]) || 0))
        ? localLatest.stroke.id
        : listLast.id;
      localStrokesRef.current.delete(removedId);
      refreshLocalUndoPage();
      undoneIdsRef.current.add(removedId);
      if (roomStateRef.current) {
        roomStateRef.current = { ...roomStateRef.current,
          strokesByPage: { ...roomStateRef.current.strokesByPage, [key]: list.filter((x) => x.id !== removedId) } };
      }
      setRoomState((prev) => {
        if (!prev) return prev;
        const cur = prev.strokesByPage[key] || [];
        const idx = cur.findIndex((x) => x.id === removedId);
        if (idx < 0) return prev;
        return { ...prev, strokesByPage: { ...prev.strokesByPage, [key]: cur.filter((_, i) => i !== idx) },
          redoCountByPage: { ...(prev.redoCountByPage || {}), [key]: (prev.redoCountByPage?.[key] || 0) + 1 } };
      });
      socketRef.current?.emit('undo-stroke', { code: roomCode, page, strokeId: removedId });
    },
    [roomCode, refreshLocalUndoPage]
  );

  const redoStroke = useCallback(
    (page: number) => {
      socketRef.current?.emit('redo-stroke', { code: roomCode, page });
    },
    [roomCode]
  );

  const clearPage = useCallback(
    (page: number) => {
      for (const [id, e] of localStrokesRef.current) {
        if (e.page === page) localStrokesRef.current.delete(id);
      }
      refreshLocalUndoPage();
      socketRef.current?.emit('clear-page', { code: roomCode, page });
    },
    [roomCode, refreshLocalUndoPage]
  );

  const emitTogglePresent = useCallback(
    (present: boolean) => {
      setRemotePresent(present);
      socketRef.current?.emit('toggle-present', { code: roomCode, present });
    },
    [roomCode]
  );

  const emitRecordingState = useCallback((state: RecordingState) => {
    setRecordingState(state);
    socketRef.current?.emit('recording-state', { code: roomCode, state });
  }, [roomCode]);

  const emitRecordingCommand = useCallback((action: 'pause' | 'resume') => {
    if (!socketRef.current?.connected) return;
    socketRef.current.emit('recording-command', { code: roomCode, action, id: Date.now() });
  }, [roomCode]);

  const updateCanvasSettings = useCallback(
    (partial: Partial<CanvasSettings>) => {
      setRoomState((prev) =>
        prev
          ? {
              ...prev,
              canvasSettings: {
                pattern: 'grid',
                spacing: 32,
                boardColor: 'auto',
                docScale: 0.85,
                layoutMode: 'continuous',
                ...prev.canvasSettings,
                ...partial,
              },
            }
          : prev
      );
      socketRef.current?.emit('update-canvas-settings', {
        code: roomCode,
        canvasSettings: partial,
      });
    },
    [roomCode]
  );

  const updateViewport = useCallback(
    (nextOrUpdater: ViewportState | ((prev: ViewportState) => ViewportState)) => {
      const prev = viewportRef.current;
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      const clamped = clampViewport(next);
      cancelViewportAnim();
      lastLocalViewportAtRef.current = Date.now();
      viewportRef.current = clamped;
      setViewport(clamped);
      emitViewportThrottled(clamped);
    },
    [emitViewportThrottled, cancelViewportAnim]
  );

  // Button zoom/reset glide over ~180ms anchored at screen centre instead
  // of jumping 15-20% in one frame.
  const animateViewportTo = useCallback(
    (target: ViewportState) => {
      cancelViewportAnim();
      const from = viewportRef.current;
      const startedAt = performance.now();
      const duration = 180;
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        updateViewport({
          zoom: from.zoom + (target.zoom - from.zoom) * eased,
          panX: from.panX + (target.panX - from.panX) * eased,
          panY: from.panY + (target.panY - from.panY) * eased,
        });
        viewportAnimRef.current = t < 1 ? requestAnimationFrame(step) : null;
      };
      viewportAnimRef.current = requestAnimationFrame(step);
    },
    [cancelViewportAnim, updateViewport]
  );

  const animateZoomBy = useCallback(
    (delta: number) => {
      const prev = viewportRef.current;
      animateViewportTo(zoomAtAnchor(prev, prev.zoom + delta, 0, 0));
    },
    [animateViewportTo]
  );

  return {
    connected,
    error,
    roomState,
    setRoomState,
    remoteActiveStrokes,
    laserPoint,
    viewport,
    remotePresent,
    recordingState,
    recordingCommand,
    setTotalPages,
    changePage,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitStrokeCancel,
    emitLaserMove,
    emitLaserEnd,
    undoStroke,
    localUndoPage,
    redoStroke,
    clearPage,
    emitTogglePresent,
    emitRecordingState,
    emitRecordingCommand,
    updateCanvasSettings,
    updateViewport,
    animateViewportTo,
    animateZoomBy,
  };
}
