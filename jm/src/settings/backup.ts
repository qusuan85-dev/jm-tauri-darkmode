import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../auth/session";
import { shelfKey, type Book } from "../reading/library";
import type { ReadProgress } from "../reading/progress";
import { readJsonStorage } from "../utils/storage";

const settings = [
  "jm_accent",
  "jm_theme_mode",
  "jm_shelf_columns",
  "jm_read_wheel_multiplier",
  "jm_read_image_scale",
  "jm_read_max_concurrency",
  "jm_continuous_reading",
  "jm_read_volume_keys",
  "jm_read_immersive",
  "jm_reader_light",
  "jm_reader_rtl",
  "jm_reader_gap",
  "jm_scroll_speed",
  "jm_spread",
  "jm_trim",
  "jm_block_words",
];
const records = ["jm_read_progress_v2", "jm_read_stats_v1", "jm_read_stats_seen_v1"];
type Snapshot = {
  version: 1;
  date: string;
  data: Record<string, string>;
  favorites: { aid: string; title: string }[];
};
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown) => typeof v === "string";
const id = (v: unknown) =>
  typeof v === "string" && /^[\w-]{1,100}$/.test(v) && !Object.hasOwnProperty.call(Object.prototype, v);
const strings = (v: unknown) => Array.isArray(v) && v.every(string);
const numeric = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
function valid(key: string, raw: string) {
  if (!string(raw)) return false;
  if (settings.includes(key)) return raw.length < 5000;
  const v = JSON.parse(raw);
  if (key === "authors") return strings(v);
  if (/^marks:[\w-]+$/.test(key))
    return (
      Array.isArray(v) &&
      v.every(
        (m) => object(m) && id(m.chapterId) && string(m.chapterTitle) && numeric(m.page) && string(m.note),
      )
    );
  if (!object(v)) return false;
  const entries = Object.entries(v);
  if (key === "shelf")
    return entries.every(
      ([k, b]) =>
        id(k) &&
        object(b) &&
        b.aid === k &&
        string(b.title) &&
        (b.later == null || typeof b.later === "boolean") &&
        (b.checked == null || numeric(b.checked)) &&
        (b.updated == null || numeric(b.updated)) &&
        (b.tags == null || strings(b.tags)) &&
        (!b.pending || strings(b.pending)) &&
        (!b.completed || strings(b.completed)) &&
        (!b.status || ["未读", "在读", "已读", "搁置"].includes(b.status)) &&
        (!b.chapters ||
          (Array.isArray(b.chapters) &&
            b.chapters.every(
              (c: unknown) =>
                object(c) &&
                (typeof c.id === "number" || typeof c.id === "string") &&
                id(String(c.id)) &&
                ["string", "number", "undefined"].includes(typeof c.sort) &&
                (!c.name || string(c.name)),
            ))),
    );
  if (key === records[0])
    return entries.every(
      ([k, p]) =>
        object(p) &&
        id(p.aid) &&
        k === "jm:" + p.aid &&
        numeric(p.updatedAt) &&
        ["pageIndex", "pageCount"].every((n) => p[n] == null || numeric(p[n])) &&
        ["chapterId", "chapterSort", "chapterName", "title", "coverUrl"].every(
          (n) => p[n] == null || string(p[n]),
        ),
    );
  if (key === records[1])
    return entries.every(
      ([k, d]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(k) &&
        object(d) &&
        ["ms", "chapters", "comics", "firstAt", "lastAt"].every((n) => numeric(d[n])),
    );
  return key === records[2] && entries.every(([k, t]) => k.includes("|") && string(t));
}
export function parseBackup(text: string): Snapshot {
  if (text.length > 6 * 1024 * 1024) throw Error("文件超过 6 MB");
  const s = JSON.parse(text);
  if (
    s?.version !== 1 ||
    !object(s.data) ||
    !string(s.date) ||
    !Array.isArray(s.favorites) ||
    !s.favorites.every((b: unknown) => object(b) && id(b.aid) && string(b.title)) ||
    Object.entries(s.data).some(([k, v]) => typeof v !== "string" || !valid(k, v))
  )
    throw Error("备份格式不正确");
  return s;
}
export async function backup(session: Session, online: boolean) {
  const data: Record<string, string> = {};
  const key = shelfKey(session);
  for (const k of Object.keys(localStorage)) {
    const name =
      k === key
        ? "shelf"
        : k.startsWith(key + ":")
          ? k.slice(key.length + 1)
          : settings.includes(k) || records.includes(k)
            ? k
            : "";
    if (name) data[name] = localStorage.getItem(k)!;
  }
  const progress = readJsonStorage<Record<string, ReadProgress>>(records[0]) || {};
  try {
    for (const p of await invoke<ReadProgress[]>("api_read_progress_list")) {
      if (p?.aid && (progress["jm:" + p.aid]?.updatedAt ?? 0) < p.updatedAt)
        progress["jm:" + p.aid] = { ...p, source: "jm" };
    }
  } catch {
    /* use local progress */
  }
  data[records[0]] = JSON.stringify(progress);
  const favorites: Snapshot["favorites"] = [];
  if (online) {
    const folders = new Set(["0"]);
    const seen = new Set<string>();
    for (const folderId of folders) {
      let loaded = 0;
      for (let page = 1; ; page++) {
        const result = await invoke<any>("api_favorites", {
          folderId,
          page: String(page),
          sort: "mr",
          cookies: session.cookies,
        });
        if (!Array.isArray(result?.list)) throw Error("收藏读取失败，请检查登录状态");
        if (page === 1 && folderId === "0")
          for (const f of result.folder_list || []) if (f.FID != null) folders.add(String(f.FID));
        for (const b of result.list) {
          const aid = String(b.id ?? b.aid ?? "");
          if (id(aid) && !seen.has(aid)) {
            seen.add(aid);
            favorites.push({ aid, title: String(b.name || b.title || b.album_name || aid) });
          }
        }
        loaded += result.list.length;
        if (!result.list.length || loaded >= Number(result.total ?? 0)) break;
        if (page >= 500) throw Error("收藏分页异常");
      }
    }
  }
  const raw = JSON.stringify({ version: 1, date: new Date().toISOString(), data, favorites });
  parseBackup(raw);
  return raw;
}
export async function restore(session: Session, s: Snapshot) {
  const key = shelfKey(session);
  const before = new Map<string, string | null>();
  const updates = new Map<string, string>();
  for (const [k, v] of Object.entries(s.data)) {
    const dest = k === "shelf" ? key : k.startsWith("marks:") || k === "authors" ? key + ":" + k : k;
    if (settings.includes(k)) {
      updates.set(dest, v);
      continue;
    }
    const old = readJsonStorage<any>(dest);
    const incoming = JSON.parse(v);
    if (Array.isArray(incoming)) {
      const unique = new Map();
      for (const row of [...(Array.isArray(old) ? old : []), ...incoming])
        unique.set(typeof row === "string" ? row : row.chapterId + ":" + row.page, row);
      updates.set(dest, JSON.stringify([...unique.values()]));
    } else {
      const next = { ...old, ...incoming };
      if (k === records[0])
        for (const [id, p] of Object.entries(incoming) as [string, ReadProgress][])
          if (old?.[id]?.updatedAt > p.updatedAt) next[id] = old[id];
      updates.set(dest, JSON.stringify(next));
    }
  }
  if (s.favorites.length) {
    const shelf: Record<string, Book> = JSON.parse(updates.get(key) || localStorage.getItem(key) || "{}");
    for (const b of s.favorites) {
      const row = shelf[b.aid] || { aid: b.aid, title: b.title };
      shelf[b.aid] = { ...row, tags: [...new Set([...(row.tags || []), "备份收藏"])] };
    }
    updates.set(key, JSON.stringify(shelf));
  }
  try {
    for (const [k, v] of updates) {
      before.set(k, localStorage.getItem(k));
      localStorage.setItem(k, v);
    }
  } catch (err) {
    for (const [k, v] of Array.from(before).reverse())
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    throw err;
  }
  window.dispatchEvent(new Event("jm-shelf-change"));
  let missed = 0;
  for (const entry of Object.values(JSON.parse(updates.get(records[0]) || "{}"))) {
    try {
      await invoke("api_read_progress_upsert", { entry });
    } catch {
      missed++;
    }
  }
  return missed;
}
