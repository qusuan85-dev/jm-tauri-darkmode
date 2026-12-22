/**
 * 阅读心跳：只有「页面真的在前台」才累计时间。
 *
 * 用法（在阅读页里）：
 *
 * ```ts
 * const stop = startReadingClock(aid, chapterId);
 * return stop;   // 换章节时先停再开；离开阅读页时 stop
 * ```
 *
 * 两个容易做错的点，这里都处理了：
 *
 * 1. `visibilitychange` 到 `hidden` 时把当前这一段记掉再暂停 —— 用户切到微信
 *    再回来，中间那几分钟不该算成阅读。
 * 2. `elapsed` 封顶在 `CHUNK_CAP_MS` —— 手机锁屏后 JS 计时器会被节流甚至暂停，
 *    回到前台时 `Date.now()` 的差可能是一整夜，直接用会把一夜算成阅读。
 */
import { addActiveReading, markOpened } from "./readStats";

export const HEARTBEAT_MS = 20_000;

export type ReadingClock = {
  stop: () => void;
  /** 当前这一段累计（测试用） */
  elapsed: () => number;
};

function isHidden(): boolean {
  return document.visibilityState === "hidden";
}

/**
 * 开始计时。同一时间只应有一个；重复调用前请先 `stop()`。
 */
export function startReadingClock(
  aid: string,
  chapterId: string,
  options: { heartbeatMs?: number; onTick?: (ms: number) => void } = {},
): ReadingClock {
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  let lastActiveAt = Date.now();
  let lastReported = 0;
  let stopped = false;
  let timer: number | null = null;

  // 打开章节本身就是一次「阅读行为」，立刻记一次计数（去重由 markOpened 做）。
  markOpened(aid, chapterId);

  const flush = () => {
    if (stopped) return;
    const now = Date.now();
    const elapsed = now - lastActiveAt;
    lastActiveAt = now;
    if (elapsed <= 0) return;
    const recorded = addActiveReading(elapsed);
    if (recorded > 0) {
      lastReported += recorded;
      options.onTick?.(recorded);
    }
  };

  const pause = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    flush();
  };

  const resume = () => {
    if (stopped || timer !== null) return;
    lastActiveAt = Date.now();
    timer = window.setInterval(flush, heartbeatMs);
  };

  const onVisibility = () => {
    if (isHidden()) pause();
    else resume();
  };

  if (!isHidden()) {
    lastActiveAt = Date.now();
    timer = window.setInterval(flush, heartbeatMs);
  }
  document.addEventListener("visibilitychange", onVisibility);

  return {
    stop() {
      if (stopped) return;
      // A paused clock has already flushed its foreground interval.
      if (timer !== null) flush();
      stopped = true;
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisibility);
    },
    elapsed() {
      return lastReported;
    },
  };
}