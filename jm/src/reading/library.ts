import { useEffect, useState } from "react";
import type { Session } from "../auth/session";
import { readJsonStorage, writeJsonStorage } from "../utils/storage";
import { normalizeChapters, type ChapterNavItem } from "./navigation";
import type { ReadProgress } from "./progress";

export type Status = "未读" | "在读" | "已读" | "搁置";
export type Book = {
  aid: string;
  title: string;
  later?: boolean;
  status?: Status;
  tags?: string[];
  chapters?: ChapterNavItem[];
  checked?: number;
  pending?: string[];
  completed?: string[];
  updated?: number;
};
type Library = Record<string, Book>;
const event = "jm-shelf-change";
export const shelfKey = (session: Session) => "jm_shelf_v1:" + session.user.uid;
export function loadShelf(key: string): Library {
  return readJsonStorage<Library>(key) || {};
}
export function change(key: string, book: Book, patch: Partial<Book>) {
  const all = loadShelf(key);
  const row = { ...book, ...all[book.aid], ...patch };
  if (!row.later && !row.checked && !row.status && !row.tags?.length && !row.completed?.length)
    delete all[book.aid];
  else all[book.aid] = row;
  if (!writeJsonStorage(key, all)) return false;
  window.dispatchEvent(new Event(event));
  return true;
}

export function statusOf(book: Book, progress?: ReadProgress): Status {
  if (book.status) return book.status;
  if (!progress) return "未读";
  const last = book.chapters?.[book.chapters.length - 1];
  return last &&
    String(last.id) === progress.chapterId &&
    progress.pageCount &&
    progress.pageIndex === progress.pageCount
    ? "已读"
    : "在读";
}

export function finishChapter(key: string, book: Book, id: string, chapters: ChapterNavItem[]) {
  const row = loadShelf(key)[book.aid];
  if (row?.completed?.includes(id) && !row.pending?.includes(id)) return;
  change(key, book, {
    completed: [...new Set([...(row?.completed || []), id])],
    pending: row?.pending?.filter((x) => x !== id),
    chapters: row?.checked ? row.chapters : chapters.slice(-1),
    status: row?.status === "搁置" ? row.status : undefined,
  });
}

export function follow(chapters: ChapterNavItem[]) {
  return { chapters, checked: Date.now(), pending: [] };
}
type Check = { busy: boolean; failed: number; done: number; total: number };
const runs = new Map<string, Check>();
const idle = { busy: false, failed: 0, done: 0, total: 0 };

async function check(session: Session, seeds: Book[], manual: boolean) {
  const key = shelfKey(session);
  if (runs.get(key)?.busy) return;
  const all = loadShelf(key);
  const queue = seeds.filter((b) => manual || Date.now() - (all[b.aid]?.checked || 0) > 30 * 60_000);
  if (!queue.length) return;
  const job = { ...idle, busy: true, total: queue.length };
  runs.set(key, job);
  const notify = () => window.dispatchEvent(new Event(event));
  notify();
  try {
    for (const book of queue) {
      const before = loadShelf(key)[book.aid]?.checked;
      if (book.checked && !before) {
        job.done++;
        continue;
      }
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const data = await invoke<{ id?: string; series?: unknown[] }>("api_album", {
          id: book.aid,
          cookies: session.cookies,
        });
        const current = loadShelf(key)[book.aid];
        if (current?.checked !== before) continue;
        if (
          !data ||
          (!data.id && !data.series?.length) ||
          (current?.chapters && current.chapters.length > 1 && !data.series?.length)
        )
          throw Error();
        const chapters = normalizeChapters(data.series, String(data.id || book.aid));
        const known = new Set(current?.chapters?.map((c) => String(c.id)));
        const fresh = chapters
          .map((c) => String(c.id))
          .filter((id) => before && !known.has(id) && !current?.completed?.includes(id));
        const pending = chapters
          .map((c) => String(c.id))
          .filter((id) => fresh.includes(id) || current?.pending?.includes(id));
        if (
          !change(key, book, {
            ...follow(chapters),
            pending,
            updated: fresh.length ? Date.now() : current?.updated,
            status: fresh.length && current?.status === "已读" ? undefined : current?.status,
          })
        )
          throw Error();
      } catch {
        job.failed++;
      } finally {
        job.done++;
        notify();
      }
    }
  } finally {
    job.busy = false;
    notify();
  }
}

export function useLibrary(session: Session, auto = false) {
  const key = shelfKey(session);
  const [, refresh] = useState(0);
  useEffect(() => {
    const sync = () => refresh((n) => n + 1);
    window.addEventListener(event, sync);
    if (auto)
      void check(
        session,
        Object.values(loadShelf(key)).filter((b) => b.checked),
        false,
      );
    return () => window.removeEventListener(event, sync);
  }, [key, auto, session]);
  const books = loadShelf(key);
  const tracked = Object.values(books)
    .filter((b) => b.checked)
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const count = tracked.reduce((sum, b) => sum + (b.pending?.length || 0), 0);
  return {
    key,
    books,
    tracked,
    count,
    job: runs.get(key) || idle,
    scan: (list = tracked) => check(session, list, true),
  };
}
