/**
 * Per-slide background AI engine (Shiv, 23 Dec 2026): do not make the
 * whole PPT matter at once. Make it one by one in the background —
 * current slide first, next slides prefetched, landed pages cached.
 * The panel is instant (Smart Plan) and each AI page swaps in as it
 * lands. Priority is re-evaluated before every pick, so when Sir
 * jumps to another slide that slide becomes next in the queue.
 */

export function slidePriorityOrder(
  total: number,
  currentIndex: number,
  pending: Iterable<number>,
): number[] {
  const cur = Math.min(Math.max(currentIndex, 0), Math.max(total - 1, 0));
  return [...pending].sort((a, b) => {
    const rank = (i: number) => (i >= cur ? i - cur : total + (cur - i));
    return rank(a) - rank(b);
  });
}

export interface LectureAiEngineOptions {
  total: number;
  /** Already-landed AI points (cache accumulation); never re-requested. */
  existingPoints?: (string | null)[];
  /** Live current slide index — queue reprioritizes around it. */
  getCurrentIndex: () => number;
  /** Fetch ONE slide's AI point. Null/throw = keep Smart for it. */
  fetchSlide: (index: number) => Promise<string | null>;
  onPoint?: (index: number, point: string, done: number, total: number) => void;
  isCancelled?: () => boolean;
  concurrency?: number;
}

export interface LectureAiEngineResult {
  points: (string | null)[];
  aiCount: number;
  failed: number[];
}

export async function runLectureAiEngine(
  opts: LectureAiEngineOptions,
): Promise<LectureAiEngineResult> {
  const { total } = opts;
  const points: (string | null)[] = Array.from(
    { length: total },
    (_, i) => opts.existingPoints?.[i] || null,
  );
  const pending = new Set<number>();
  for (let i = 0; i < total; i++) if (!points[i]) pending.add(i);
  const failed: number[] = [];
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 2, pending.size || 1));

  async function worker() {
    for (;;) {
      if (opts.isCancelled?.()) return;
      if (!pending.size) return;
      const [next] = slidePriorityOrder(total, opts.getCurrentIndex(), pending);
      pending.delete(next);
      try {
        const point = await opts.fetchSlide(next);
        if (opts.isCancelled?.()) return;
        if (point) {
          points[next] = point;
          opts.onPoint?.(next, point, points.filter(Boolean).length, total);
        } else {
          failed.push(next);
        }
      } catch {
        // One slide failing never blocks the queue; Smart stays there
        // and the next open retries it from cache accumulation.
        failed.push(next);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  return { points, aiCount: points.filter(Boolean).length, failed };
}
