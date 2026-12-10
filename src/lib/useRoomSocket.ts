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

export function useRoomSocket(code: string, role: 'laptop' | 'phone') {
  const roomCode = String(code || '').toUpperCase();
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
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
  // carries at most one update per 100ms, with a trailing emit so the final
  // zoom/pan always reaches the other screen. Emitting on every touchmove
  // flooded the socket and made zooming laggy on both screens.
  const lastViewportEmitRef = useRef(0);
  const pendingViewportRef = useRef<ViewportState | null>(null);
  const viewportEmitTimerRef = useRef<number | null>(null);
  const emitViewportThrottled = useCallback(
    (vp: ViewportState) => {
      const now = Date.now();
      const elapsed = now - lastViewportEmitRef.current;
      if (elapsed >= 100) {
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
        }, 100 - elapsed);
      }
    },
    [roomCode]
  );
  const [remotePresent, setRemotePresent] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;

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
        if (!cancelled) {
          setRoomState(data);
          if (data.viewport) setViewport(data.viewport);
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
      setRoomState(state);
      if (state.viewport) setViewport(state.viewport);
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
      setViewport(vp);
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
          return {
            ...prev,
            strokesByPage: {
              ...prev.strokesByPage,
              [String(page)]: strokes,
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
      window.clearInterval(fallbackTimer);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [roomCode, role]);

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
      socketRef.current?.emit('stroke-start', { code: roomCode, page, stroke });
    },
    [roomCode]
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
    [roomCode]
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
      socketRef.current?.emit('undo-stroke', { code: roomCode, page });
    },
    [roomCode]
  );

  const redoStroke = useCallback(
    (page: number) => {
      socketRef.current?.emit('redo-stroke', { code: roomCode, page });
    },
    [roomCode]
  );

  const clearPage = useCallback(
    (page: number) => {
      socketRef.current?.emit('clear-page', { code: roomCode, page });
    },
    [roomCode]
  );

  const emitTogglePresent = useCallback(
    (present: boolean) => {
      setRemotePresent(present);
      socketRef.current?.emit('toggle-present', { code: roomCode, present });
    },
    [roomCode]
  );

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
      const clamped: ViewportState = {
        zoom: Math.max(0.5, Math.min(2.5, Number(next.zoom) || 1)),
        panX: Math.max(-0.85, Math.min(0.85, Number(next.panX) || 0)),
        panY: Math.max(-0.85, Math.min(0.85, Number(next.panY) || 0)),
      };
      viewportRef.current = clamped;
      setViewport(clamped);
      emitViewportThrottled(clamped);
    },
    [roomCode, emitViewportThrottled]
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
    setTotalPages,
    changePage,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitLaserMove,
    emitLaserEnd,
    undoStroke,
    redoStroke,
    clearPage,
    emitTogglePresent,
    updateCanvasSettings,
    updateViewport,
  };
}
