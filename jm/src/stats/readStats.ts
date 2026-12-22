/**
 * 阅读统计：本地活动日志 + 聚合。
 *
 * 只记录「真正读了的时长」，不记录「打开过」。做法是心跳式累加：
 * 阅读页在前台时每 SYNC_STEP 毫秒调用一次 `addActiveReading`，每次只记账
 * `elapsed`（上次记账到现在，封顶 CHUNK_CAP），这样：
 *
 * - 页面在后台、或切走 App，就没有心跳，时间不会被算进去；
 * - 一次性补上的大间隔被 CHUNK_CAP 截断，睡觉/搁置不会刷出几小时；
 * - 跨零点的间隔按两天的比例拆开（见 `addActiveReading`）。
 *
 * 存储是 localStorage 里按天聚合的记录（不是逐事件日志），体积可控：
 *
 *   jm_read_stats_v1       { "2026-11-07": { ms, chapters, comics, firstAt, lastAt } }
 *   jm_read_stats_seen_v1  { "2026-11-07|aid:cid": "1" }   ← 章节去重，只留最近 N 天
 *
 * 天数一年也就 365 个 key，去重表按 120 天滚动清理。
 */
import { readJsonStorage, writeJsonStorage } from "../utils/storage";

const KEY = "jm_read_stats_v1";
const SEEN_KEY = "jm_read_stats_seen_v1";
/** 去重表保留天数。 */
const SEEN_TTL_DAYS = 120;
/** 补记上限：一次心跳最多记这么多，避免搁置后一次性补齐几小时。 */
export const CHUNK_CAP_MS = 90_000;

export type DayStat = {
  /** 该天累计阅读时长（毫秒） */
  ms: number;
  /** 该天打开过的章节数（去重） */
  chapters: number;
  /** 该天打开过的作品数（去重） */
  comics: number;
  /** 该天第一次阅读的时间戳 */
  firstAt: number;
  /** 该天最后一次阅读的时间戳 */
  lastAt: number;
};

type Store = Record<string, DayStat>;
type Seen = Record<string, string>;

/** 本地时间（不是 UTC）的 YYYY-MM-DD —— 热力图按本地日历分组。 */
export function dayKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** `dayKey` 的逆运算，用本地时间构造。 */
export function parseDayKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 本地日历上做日期加减（跨月/跨年交给 Date）。 */
export function shiftDay(date: Date, delta: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + delta);
  return d;
}

function emptyDay(at: number): DayStat {
  return { ms: 0, chapters: 0, comics: 0, firstAt: at, lastAt: at };
}

function load(): Store {
  const parsed = readJsonStorage<unknown>(KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const store: Store = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const v = (value ?? {}) as Partial<DayStat>;
    const ms = Number(v.ms);
    if (!Number.isFinite(ms) || ms < 0) continue;
    store[key] = {
      ms,
      chapters: Math.max(0, Number(v.chapters) || 0),
      comics: Math.max(0, Number(v.comics) || 0),
      firstAt: Number(v.firstAt) || 0,
      lastAt: Number(v.lastAt) || 0,
    };
  }
  return store;
}

function save(store: Store): void {
  writeJsonStorage(KEY, store);
}

function loadSeen(): Seen {
  const parsed = readJsonStorage<unknown>(SEEN_KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Seen = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/** Use existing deduplication keys without extending the title history retention period. */
export function worksOpenedOn(key: string): string[] {
  const prefix = key + "|";
  return Object.keys(loadSeen())
    .filter((k) => k.startsWith(prefix) && k.endsWith(":*"))
    .map((k) => k.slice(prefix.length, -2));
}

/** 顺手把超过保留期的去重标记丢掉，避免无限增长。 */
function pruneSeen(seen: Seen): Seen {
  const oldest = dayKey(shiftDay(new Date(), -SEEN_TTL_DAYS));
  const out: Seen = {};
  for (const [k, v] of Object.entries(seen)) {
    const day = k.slice(0, 10);
    if (day >= oldest) out[k] = v;
  }
  return out;
}

/**
 * 记账一次「活跃阅读」（心跳）。
 *
 * @param elapsedMs 距上次记账经过的毫秒数；调用方只在前台时累计。
 * @param now       记账时刻（测试可注入）
 * @returns 实际记入的毫秒数
 */
export function addActiveReading(elapsedMs: number, now: Date = new Date()): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const chunk = Math.min(elapsedMs, CHUNK_CAP_MS);
  const store = load();
  const stamp = now.getTime();

  // 跨零点的间隔按比例拆到两天：避免「23:59 读到 00:01」把一整块都算给今天。
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const msToday = stamp - midnight.getTime();
  const inToday = Math.min(chunk, Math.max(0, msToday));
  const inYesterday = chunk - inToday;
  if (inYesterday > 0) {
    const yKey = dayKey(shiftDay(now, -1));
    const yDay = store[yKey] ?? emptyDay(midnight.getTime());
    yDay.ms += inYesterday;
    yDay.lastAt = Math.max(yDay.lastAt, midnight.getTime());
    if (!yDay.firstAt) yDay.firstAt = midnight.getTime() - inYesterday;
    store[yKey] = yDay;
  }

  const key = dayKey(now);
  const day = store[key] ?? emptyDay(stamp);
  day.ms += inToday;
  day.lastAt = stamp;
  if (!day.firstAt) day.firstAt = stamp - inToday;
  store[key] = day;
  save(store);
  return chunk;
}

/**
 * 记录「今天开过某个作品/章节」，用于去重计数。
 *
 * 和时长分开记，因为时长是心跳累加、计数只在首次打开时 +1。
 */
export function markOpened(aid: string, chapterId: string, now: Date = new Date()): void {
  const trimmedAid = String(aid ?? "").trim();
  const trimmedCid = String(chapterId ?? "").trim();
  if (!trimmedAid) return;
  const day = dayKey(now);
  const seen = loadSeen();
  const chapterTag = `${day}|${trimmedAid}:${trimmedCid}`;
  const comicTag = `${day}|${trimmedAid}:*`;
  const isNewChapter = !seen[chapterTag];
  const isNewComic = !seen[comicTag];
  if (!isNewChapter && !isNewComic) return;

  const store = load();
  const dayStat = store[day] ?? emptyDay(now.getTime());
  if (isNewChapter) dayStat.chapters += 1;
  if (isNewComic) dayStat.comics += 1;
  store[day] = dayStat;
  save(store);

  seen[chapterTag] = "1";
  seen[comicTag] = "1";
  writeJsonStorage(SEEN_KEY, pruneSeen(seen));
}

/** 供 UI 读取：按天升序返回。 */
export function listDays(): Array<{ key: string; stat: DayStat }> {
  const store = load();
  return Object.keys(store)
    .sort()
    .map((key) => ({ key, stat: store[key] }));
}

export type ReadSummary = {
  totalMs: number;
  /** 有阅读记录的天数 */
  activeDays: number;
  /** 连续阅读天数（含今天；今天没读则从昨天往前数） */
  streak: number;
  /** 最长连续天数 */
  longestStreak: number;
  bestDay: { key: string; ms: number } | null;
  /** 最近 7 天时长 */
  thisWeekMs: number;
  /** 累计章节数（按天加和，同一天同章只算一次） */
  chapters: number;
  /** 累计作品数（同上） */
  comics: number;
};

export function summarize(
  days?: Array<{ key: string; stat: DayStat }>,
  today: Date = new Date(),
): ReadSummary {
  const list = days ?? listDays();
  const byKey = new Map(list.map((d) => [d.key, d.stat.ms]));
  let totalMs = 0;
  let chapters = 0;
  let comics = 0;
  let bestDay: { key: string; ms: number } | null = null;
  for (const d of list) {
    totalMs += d.stat.ms;
    chapters += d.stat.chapters;
    comics += d.stat.comics;
    if (!bestDay || d.stat.ms > bestDay.ms) bestDay = { key: d.key, ms: d.stat.ms };
  }

  // 连续天数：今天读了就从今天数，否则从昨天数（今天还有机会）。
  let streak = 0;
  let cursor = byKey.has(dayKey(today)) ? new Date(today) : shiftDay(today, -1);
  while ((byKey.get(dayKey(cursor)) ?? 0) > 0) {
    streak += 1;
    cursor = shiftDay(cursor, -1);
  }

  // 最长连续：按时间顺序扫一遍。
  let longestStreak = 0;
  let run = 0;
  let prev: Date | null = null;
  for (const d of list) {
    const date = parseDayKey(d.key);
    if (!date || d.stat.ms <= 0) {
      run = 0;
      prev = null;
      continue;
    }
    const consecutive = prev !== null && dayKey(shiftDay(prev, 1)) === d.key;
    run = consecutive ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    prev = date;
  }

  let thisWeekMs = 0;
  for (let i = 0; i < 7; i += 1) thisWeekMs += byKey.get(dayKey(shiftDay(today, -i))) ?? 0;

  return {
    totalMs,
    activeDays: list.filter((d) => d.stat.ms > 0).length,
    streak,
    longestStreak,
    bestDay: bestDay && bestDay.ms > 0 ? bestDay : null,
    thisWeekMs,
    chapters,
    comics,
  };
}

/** 清空统计（设置页的「清除阅读统计」用）。 */
export function clearReadStats(): void {
  writeJsonStorage(KEY, {});
  writeJsonStorage(SEEN_KEY, {});
}

/**
 * 热力图配色分档：0 = 无记录，1..4 = 由浅到深。
 *
 * 阈值跟着用户自己的数据走（取活跃日的分位数），避免「一天 5 分钟」和
 * 「一天 5 小时」被画成同一档；数据太少时退回固定梯度。
 */
export function intensityThresholds(days: Array<{ key: string; stat: DayStat }>): number[] {
  const active = days
    .map((d) => d.stat.ms)
    .filter((ms) => ms > 0)
    .sort((a, b) => a - b);
  if (active.length < 4) return [5 * 60_000, 15 * 60_000, 30 * 60_000];
  const at = (q: number) => active[Math.min(active.length - 1, Math.floor(active.length * q))];
  return [at(0.25), at(0.5), at(0.75)];
}

export function intensityOf(ms: number, thresholds: number[]): number {
  if (!ms || ms <= 0) return 0;
  let level = 1;
  for (const threshold of thresholds) {
    if (ms >= threshold) level += 1;
  }
  return Math.min(4, level);
}