/**
 * 已缓存：everything the local reading cache holds, with covers and titles.
 *
 * The cache list itself only stores ids and byte counts, so each row is enriched
 * with the album metadata the 一键缓存 flow saved alongside it. When that metadata
 * is missing (pages that were cached by simply reading them) the title is filled in
 * from the API when that is possible, and the row falls back to its AID offline.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Play, Trash2 } from "lucide-react";

import type { Session } from "../auth/session";
import Button from "../components/Button";
import ConfirmDialog from "../components/ConfirmDialog";
import CoverImage from "../components/CoverImage";
import EmptyState from "../components/EmptyState";
import ListViewToggle from "../components/ListViewToggle";
import ShelfTabs, { useShelfColumns } from "../components/ShelfTabs";
import Loading from "../components/Loading";
import { useToast } from "../components/Toast";
import {DownloadCenter,useDownloads} from "../cache/downloads";
import {getAllReadProgress} from "../reading/progress";
import { refreshCachedAlbums } from "../cache/cachedAlbums";
import { getImgBase } from "../config/endpoints";
import { usePersistedViewMode } from "../hooks/usePersistedViewMode";
import { getReadProgress } from "../reading/progress";
import { readStorage, writeStorage } from "../utils/storage";

type CachedListItem = {
  aid?: string | number;
  files?: number;
  bytes?: number;
  updatedAt?: number;
  newestMs?: number;
};

type OfflineChapterMeta = {
  chapter?: unknown;
  updatedAt?: number;
};

type OfflineMeta = {
  aid?: string;
  album?: {
    name?: unknown;
    author?: unknown;
    series?: Array<{ id?: string | number; sort?: string | number; name?: string }>;
  } | null;
  chapters?: Record<string, OfflineChapterMeta>;
};

type CachedRow = {
  aid: string;
  bytes: number;
  files: number;
  newestMs: number;
  title: string;
  author: string;
  chapters: Array<{ id: string; sort?: string | number; name?: string }>;
  cachedChapters: number;
};

type CachedSort = "unread" | "newest" | "size" | "title";

const viewKey = "jm_view_cached";
const sortKey = "jm_sort_cached";
/** Titles learned from the API in this session, so revisiting is instant. */
const titleCache = new Map<string, { title: string; author: string }>();

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string").join(" / ");
  return "";
}

function chapterLabel(c: { sort?: string | number; name?: string }): string {
  return `第${c.sort ?? "?"}话${c.name ? `：${c.name}` : ""}`;
}

/** Runs `worker` over `items` with a small concurrency cap. */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      out[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return out;
}

export default function CachedPage(props: {
  session: Session;
  onOpenComic: (aid: string) => void;
  onOpenReader: (
    aid: string,
    chapterId: string,
    chapterTitle: string,
    chapters: Array<{ id: string | number; sort?: string | number; name?: string }>,
    startPage?: number,
  ) => void;
}) {
  const grid = useShelfColumns();
  const [viewMode, setViewMode] = usePersistedViewMode(viewKey);
  const [analysisOpen,setAnalysisOpen]=useState(false);
  const [sortMode, setSortMode] = useState<CachedSort>(() => {
    const v = readStorage(sortKey);
    return v==="unread" || v === "size" || v === "title" ? v : "newest";
  });
  const [rows, setRows] = useState<CachedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<Record<string, boolean>>({});
  const [pendingDelete, setPendingDelete] = useState<CachedRow | null>(null);
  const [openReaderLoading, setOpenReaderLoading] = useState<Record<string, boolean>>({});
  const mounted = useRef(true);
  const loadIdRef = useRef(0);
  const { showToast } = useToast();

  useEffect(() => {
    writeStorage(sortKey, sortMode);
  }, [sortMode]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setError("");
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const list = await invoke<CachedListItem[]>("api_read_cache_list");
      const items = (Array.isArray(list) ? list : []).filter(
        (item) => item?.aid != null && String(item.aid).trim(),
      );

      const built = await mapLimited(items, 6, async (item): Promise<CachedRow> => {
        const aid = String(item.aid).trim();
        let meta: OfflineMeta | null = null;
        try {
          meta = await invoke<OfflineMeta | null>("api_read_offline_cache_get", { aid });
        } catch {
          meta = null;
        }
        const series = Array.isArray(meta?.album?.series) ? meta!.album!.series : [];
        const chapters = series
          .map((c) => ({
            id: c?.id != null ? String(c.id) : "",
            sort: c?.sort,
            name: typeof c?.name === "string" ? c.name : undefined,
          }))
          .filter((c) => c.id);

        const offlineTitle = toText(meta?.album?.name).trim();
        const offlineAuthor = toText(meta?.album?.author).trim();
        let title = offlineTitle;
        let author = offlineAuthor;
        if (!title || !author) {
          const learned = titleCache.get(aid);
          if (learned) {
            title = title || learned.title;
            author = author || learned.author;
          }
        }
        return {
          aid,
          bytes: Number(item.bytes ?? 0) || 0,
          files: Number(item.files ?? 0) || 0,
          newestMs: Number(item.newestMs ?? item.updatedAt ?? 0) || 0,
          title,
          author,
          chapters: chapters.length
            ? chapters
            : [{ id: aid, sort: 1, name: "" }],
          cachedChapters: meta?.chapters ? Object.keys(meta.chapters).length : 0,
        };
      });

      if (!mounted.current || loadId !== loadIdRef.current) return;
      setRows(built);

      // Best effort: fill in titles the cache does not know about. Failures are
      // expected offline and simply leave the AID as the label.
      const missing = built.filter((row) => !row.title || !row.author);
      if (missing.length) {
        const learned = await mapLimited(missing, 4, async (row) => {
          try {
            const album = await invoke<{ name?: unknown; author?: unknown }>("api_album", {
              id: row.aid,
              cookies: props.session.cookies,
            });
            const title = toText(album?.name).trim();
            const author = toText(album?.author).trim();
            if (!title && !author) return null;
            const entry = { title, author };
            titleCache.set(row.aid, entry);
            return { aid: row.aid, ...entry };
          } catch {
            return null;
          }
        });
        if (!mounted.current || loadId !== loadIdRef.current) return;
        const found = learned.filter((v): v is { aid: string; title: string; author: string } => !!v);
        if (found.length) {
          const byAid = new Map(found.map((v) => [v.aid, v]));
          setRows((prev) =>
            prev.map((row) => {
              const hit = byAid.get(row.aid);
              return hit
                ? {
                    ...row,
                    title: hit.title || row.title,
                    author: hit.author || row.author,
                  }
                : row;
            }),
          );
        }
      }
    } catch (e) {
      if (!mounted.current || loadId !== loadIdRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      if (mounted.current && loadId === loadIdRef.current) setLoading(false);
    }
  }, [props.session.cookies]);

  useEffect(() => {
    void load();
    const sync=()=>void load();
    window.addEventListener("jm-cache-updated",sync);
    return ()=>window.removeEventListener("jm-cache-updated",sync);
  }, [load]);
  const {jobs}=useDownloads(props.session);
  const dates=useMemo(()=>new Map(getAllReadProgress().map(p=>[p.aid,p.updatedAt])),[]);

  const visible = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    const filtered = keyword
      ? rows.filter(
          (row) =>
            row.title.toLowerCase().includes(keyword) ||
            row.author.toLowerCase().includes(keyword) ||
            row.aid.toLowerCase().includes(keyword),
        )
      : rows;
    const sorted = [...filtered];
    if(sortMode==="unread")sorted.sort((a,b)=>(dates.get(a.aid)||0)-(dates.get(b.aid)||0));
    else if (sortMode === "size") sorted.sort((a, b) => b.bytes - a.bytes);
    else if (sortMode === "title") sorted.sort((a, b) => (a.title || a.aid).localeCompare(b.title || b.aid));
    else sorted.sort((a, b) => b.newestMs - a.newestMs);
    return sorted;
  }, [filter, rows, sortMode, dates]);

  const totalBytes = useMemo(() => rows.reduce((sum, row) => sum + row.bytes, 0), [rows]);

  const openReader = async (row: CachedRow) => {
    setOpenReaderLoading((prev) => ({ ...prev, [row.aid]: true }));
    try {
      const progress = getReadProgress("jm", row.aid);
      const chapters = row.chapters.length ? row.chapters : [{ id: row.aid, sort: 1, name: "" }];
      const target =
        progress?.chapterId != null
          ? chapters.find((c) => String(c.id) === String(progress.chapterId))
          : null;
      const chosen = target ?? chapters[0];
      props.onOpenReader(
        row.aid,
        String(chosen.id),
        chapterLabel(chosen),
        chapters,
        target ? progress?.pageIndex ?? 1 : 1,
      );
    } finally {
      setOpenReaderLoading((prev) => ({ ...prev, [row.aid]: false }));
    }
  };

  const confirmDelete = async () => {
    const row = pendingDelete;
    if(row&&jobs.some(j=>j.aid===row.aid && (j.state==="下载中"||j.state==="排队中"))){
      setError("请先暂停该作品的下载任务");setPendingDelete(null);return;
    }
    if (!row || deleting[row.aid]) return;
    setDeleting((prev) => ({ ...prev, [row.aid]: true }));
    let deleted = false;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("api_read_cache_remove", { aid: row.aid });
      setRows((prev) => prev.filter((r) => r.aid !== row.aid));
      void refreshCachedAlbums();
      showToast({ ok: true, text: `已删除缓存：${row.title || row.aid}` });
      deleted = true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast({ ok: false, text: `删除缓存失败：${msg}` });
    } finally {
      setDeleting((prev) => ({ ...prev, [row.aid]: false }));
      if (deleted) setPendingDelete(null);
    }
  };

  const pendingDeleteBusy = pendingDelete ? !!deleting[pendingDelete.aid] : false;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ShelfTabs grid={viewMode === "card" ? grid : undefined} />
      <DownloadCenter session={props.session}/>
      {rows.length>0&&<details onToggle={e=>setAnalysisOpen(e.currentTarget.open)} className="jm-options rounded-2xl bg-white">
       <summary>空间分析 · {formatBytes(totalBytes)}</summary>
       <div className="space-y-3 p-4 text-xs">
        <p className="text-zinc-500">占用最多的 5 部 · 可按最久未读排序后逐项清理</p>
        {analysisOpen&&[...rows].sort((a,b)=>b.bytes-a.bytes).slice(0,5).map(r=><div key={r.aid}>
         <div className="flex justify-between gap-3"><span className="truncate">{r.title||r.aid} · {dates.has(r.aid)?new Date(dates.get(r.aid)!).toLocaleDateString():"无阅读记录"}</span><span className="shrink-0">{formatBytes(r.bytes)}</span></div>
         <div className="mt-2 h-1.5 rounded-full bg-zinc-100"><div className="h-full rounded-full bg-accent" style={{width:(100*r.bytes/(totalBytes||1))+"%"}}/></div>
        </div>)}
        <button className="min-h-10 text-accent" onClick={()=>setSortMode("unread")}>按最久未读排列 ↓</button>
       </div>
      </details>}
      <div className="font-mono text-[11px] tracking-wide text-zinc-500">
        已缓存 · {rows.length} 个本子 · 共 {formatBytes(totalBytes)}
        {visible.length !== rows.length ? ` · 筛选出 ${visible.length} 个` : ""}
        {loading && rows.length > 0 ? " · 正在刷新…" : ""}
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="h-9 min-w-[160px] flex-1 rounded-pill border border-zinc-300 px-3.5 text-[13px]"
            placeholder="按标题、作者或 AID 筛选"
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
          />
          <select
            className="h-9 rounded-md border border-zinc-200 bg-white px-2 text-sm"
            value={sortMode}
            onChange={(e) => setSortMode(e.currentTarget.value as CachedSort)}
          >
            <option value="newest">最近缓存</option>
            <option value="unread">最久未读</option>
            <option value="size">占用大小</option>
            <option value="title">标题</option>
          </select>
          <button
            type="button"
            className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50 disabled:opacity-60"
            onClick={() => void load()}
            disabled={loading}
          >
            刷新
          </button>
          <ListViewToggle value={viewMode} onChange={setViewMode} />
        </div>

        {error && rows.length > 0 ? (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              className="h-8 rounded-pill border border-red-200 bg-white px-3 text-xs font-medium hover:bg-red-100 disabled:opacity-60"
              onClick={() => void load()}
              disabled={loading}
            >
              重试
            </button>
          </div>
        ) : null}

        {loading && rows.length === 0 ? (
          <Loading />
        ) : error && rows.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="无法读取缓存"
              description={error}
              action={
                <button
                  type="button"
                  className="h-8 rounded-pill border border-zinc-300 bg-surface px-3 text-xs font-medium hover:bg-zinc-50"
                  onClick={() => void load()}
                >
                  重试
                </button>
              }
            />
          </div>
        ) : visible.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title={rows.length === 0 ? "还没有缓存的本子" : "没有符合筛选条件的本子"}
              description={
                rows.length === 0
                  ? "在漫画详情页点「一键缓存」，或在阅读时让它自动缓存即可。"
                  : "换一个标题、作者或 AID 再试试。"
              }
              action={
                rows.length > 0 ? (
                  <button
                    type="button"
                    className="h-8 rounded-pill border border-zinc-300 bg-surface px-3 text-xs font-medium hover:bg-zinc-50"
                    onClick={() => setFilter("")}
                  >
                    清除筛选
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : viewMode === "card" ? (
          <div className={`mt-3 grid gap-2 ${grid.columns === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
            {visible.map((row) => (
              <div
                key={row.aid}
                className="flex h-full flex-col overflow-hidden rounded-md border border-zinc-200 bg-surface"
              >
                <button
                  type="button"
                  className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-100"
                  onClick={() => props.onOpenComic(row.aid)}
                >
                  <CoverImage
                    src={`${getImgBase()}/media/albums/${row.aid}_3x4.jpg`}
                    alt={row.title || row.aid}
                    className="h-full w-full object-cover"
                  />
                </button>
                <div className="flex flex-1 flex-col gap-1 p-2">
                  <button
                    type="button"
                    className="line-clamp-2 text-left text-sm font-medium text-zinc-900 hover:underline"
                    onClick={() => props.onOpenComic(row.aid)}
                  >
                    {row.title || `本子 ${row.aid}`}
                  </button>
                  <div className="truncate text-xs text-zinc-600">
                    {row.author ? `${row.author}` : `#${row.aid}`}
                  </div>
                  <div className="truncate text-xs text-zinc-500">
                    {formatBytes(row.bytes)} · {row.files} 个文件
                    {row.cachedChapters ? ` · 已存 ${row.cachedChapters} 话` : ""}
                  </div>
                  <div className="mt-auto flex flex-col gap-1">
                    <Button
                      className="min-h-10 flex-1 rounded-md border border-zinc-200 bg-surface text-xs text-zinc-900 hover:bg-zinc-50"
                      onClick={() => void openReader(row)}
                      loading={!!openReaderLoading[row.aid]}
                    >
                      阅读
                    </Button>
                    <Button
                      className="min-h-10 flex-1 rounded-md border border-zinc-200 bg-surface text-xs text-red-600 hover:bg-zinc-50"
                      onClick={() => setPendingDelete(row)}
                      loading={!!deleting[row.aid]}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-3 flex min-w-0 flex-col gap-2">
            {visible.map((row) => (
              <div
                key={row.aid}
                className="flex min-w-0 items-center gap-3 overflow-hidden rounded-md border border-zinc-200 bg-surface px-3 py-2"
              >
                <div className="relative h-16 w-12 flex-none overflow-hidden rounded bg-zinc-100">
                  <CoverImage
                    src={`${getImgBase()}/media/albums/${row.aid}_3x4.jpg`}
                    alt={row.title || row.aid}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="line-clamp-2 w-full text-left text-sm font-medium text-zinc-900 hover:underline"
                    onClick={() => props.onOpenComic(row.aid)}
                  >
                    {row.title || `本子 ${row.aid}`}
                  </button>
                  <div className="truncate text-xs text-zinc-600">
                    {row.author ? `${row.author} · ` : ""}#{row.aid}
                  </div>
                  <div className="truncate text-xs text-zinc-500">
                    {formatBytes(row.bytes)} · {row.files} 个文件
                    {row.cachedChapters ? ` · 已存 ${row.cachedChapters} 话` : ""}
                    {row.newestMs ? ` · ${new Date(row.newestMs).toLocaleDateString()}` : ""}
                  </div>
                </div>
                <div className="flex flex-none items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-200 bg-surface px-2 text-sm text-zinc-900 hover:bg-zinc-50 disabled:opacity-60"
                    onClick={() => void openReader(row)}
                    disabled={!!openReaderLoading[row.aid]}
                  >
                    {openReaderLoading[row.aid] ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    阅读
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-200 bg-surface px-2 text-sm text-red-600 hover:bg-zinc-50 disabled:opacity-60"
                    onClick={() => setPendingDelete(row)}
                    disabled={!!deleting[row.aid]}
                  >
                    {deleting[row.aid] ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={!!pendingDelete}
        title="确认删除缓存"
        description={
          pendingDelete
            ? `将删除「${pendingDelete.title || pendingDelete.aid}」的本地缓存。阅读进度不会被清除。`
            : undefined
        }
        confirmLabel="确认删除"
        danger
        busy={pendingDeleteBusy}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
