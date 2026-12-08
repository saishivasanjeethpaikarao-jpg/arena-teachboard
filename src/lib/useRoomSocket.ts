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

  useEffect(() => {
    let cancelled = false;

    // Immediately hydrate room state via HTTP so PDF loading starts without waiting for WS upgrade
    fetch(`/api/rooms/${code}`)
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 404 && !cancelled) {
            setError('Room not found. Check the room code and try again.');
          }
          return;
        }
        const data: RoomState = await res.json();
        if (!cancelled) {
          setRoomState((prev) => prev || data);
          if (data.viewport) setViewport(data.viewport);
        }
      })
      .catch(() => {});

    // Use polling-first transport so mobile networks + Cloudflare/Render proxies connect reliably, then upgrade to WS
    const socket = io({
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setError(null);
      socket.emit('join-room', { code, role });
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
      ({ page, strokes }: { page: number; strokes: Stroke[] }) => {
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
          };
        });
      }
    );

    return () => {
      cancelled = true;
      socket.disconnect();
      socketRef.current = null;
    };
  }, [code, role]);

  const setTotalPages = useCallback(
    (totalPages: number) => {
      socketRef.current?.emit('set-total-pages', { code, totalPages });
    },
    [code]
  );

  const changePage = useCallback(
    (page: number) => {
      setRoomState((prev) => (prev ? { ...prev, currentPage: page } : prev));
      socketRef.current?.emit('change-page', { code, page });
    },
    [code]
  );

  const emitStrokeStart = useCallback(
    (page: number, stroke: Stroke) => {
      socketRef.current?.emit('stroke-start', { code, page, stroke });
    },
    [code]
  );

  const emitStrokePoints = useCallback(
    (page: number, strokeId: string, points: Point[]) => {
      socketRef.current?.emit('stroke-points', { code, page, strokeId, points });
    },
    [code]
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
        };
      });
      socketRef.current?.emit('stroke-end', { code, page, stroke });
    },
    [code]
  );

  const emitLaserMove = useCallback(
    (page: number, point: Point) => {
      setLaserPoint({ page, point });
      socketRef.current?.emit('laser-move', { code, page, point });
    },
    [code]
  );

  const emitLaserEnd = useCallback(() => {
    setLaserPoint(null);
    socketRef.current?.emit('laser-end', { code });
  }, [code]);

  const undoStroke = useCallback(
    (page: number) => {
      socketRef.current?.emit('undo-stroke', { code, page });
    },
    [code]
  );

  const clearPage = useCallback(
    (page: number) => {
      socketRef.current?.emit('clear-page', { code, page });
    },
    [code]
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
                docScale: 0.9,
                layoutMode: 'single',
                ...prev.canvasSettings,
                ...partial,
              },
            }
          : prev
      );
      socketRef.current?.emit('update-canvas-settings', {
        code,
        canvasSettings: partial,
      });
    },
    [code]
  );

  const updateViewport = useCallback(
    (nextOrUpdater: ViewportState | ((prev: ViewportState) => ViewportState)) => {
      setViewport((prev) => {
        const next =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        const clamped: ViewportState = {
          zoom: Math.max(0.5, Math.min(2.5, Number(next.zoom) || 1)),
          panX: Math.max(-0.85, Math.min(0.85, Number(next.panX) || 0)),
          panY: Math.max(-0.85, Math.min(0.85, Number(next.panY) || 0)),
        };
        socketRef.current?.emit('viewport-update', { code, viewport: clamped });
        return clamped;
      });
    },
    [code]
  );

  return {
    connected,
    error,
    roomState,
    setRoomState,
    remoteActiveStrokes,
    laserPoint,
    viewport,
    setTotalPages,
    changePage,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitLaserMove,
    emitLaserEnd,
    undoStroke,
    clearPage,
    updateCanvasSettings,
    updateViewport,
  };
}
