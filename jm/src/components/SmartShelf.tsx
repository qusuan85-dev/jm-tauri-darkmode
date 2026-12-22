import { useState } from "react";
import { Bell, BellRing, Bookmark, Check, Dices, RefreshCw } from "lucide-react";
import type { Session } from "../auth/session";
import { getImgBase } from "../config/endpoints";
import { useRecentReading, type ReadingActions } from "../hooks/useRecentReading";
import { change, follow, statusOf, useLibrary, type Book, type Status } from "../reading/library";
import { formatChapterTitle, type ChapterNavItem } from "../reading/navigation";
import CoverImage from "./CoverImage";
import { useToast } from "./Toast";

const statuses: Status[] = ["未读", "在读", "已读", "搁置"];
const pill = "flex min-h-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium";
const accent = "bg-accent text-white";
const quiet = "bg-zinc-100 text-zinc-700";

export function BookActions({
  session,
  book,
  chapters,
}: {
  session: Session;
  book: Book;
  chapters: ChapterNavItem[];
}) {
  const lib = useLibrary(session);
  const row = lib.books[book.aid];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const { showToast } = useToast();
  function patch(data: Partial<Book>) {
    if (!change(lib.key, book, data)) showToast({ ok: false, text: "保存失败，请检查本机存储空间" });
  }
  return (
    <>
      <div className="flex gap-2">
        <button
          className={pill + " flex-1 " + (row?.later ? accent : quiet)}
          aria-pressed={!!row?.later}
          onClick={() => patch({ later: !row?.later })}
        >
          {row?.later ? <Check size={16} /> : <Bookmark size={16} />} {row?.later ? "已加入待看" : "稍后阅读"}
        </button>
        <button
          className={pill + " flex-1 " + (row?.checked ? accent : quiet)}
          aria-pressed={!!row?.checked}
          onClick={() =>
            patch(row?.checked ? { checked: undefined, pending: [], updated: undefined } : follow(chapters))
          }
        >
          {row?.checked ? <BellRing size={16} /> : <Bell size={16} />} {row?.checked ? "已追更" : "追更"}
        </button>
        <button
          className={pill + " " + quiet}
          onClick={() => {
            setDraft((row?.tags || []).join("、"));
            setEditing(!editing);
          }}
        >
          标签{row?.tags?.length || ""}
        </button>
      </div>
      {editing && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const tags = Array.from(
              new Set(
                draft
                  .split(/[,，、]/)
                  .map((t) => t.trim())
                  .filter(Boolean),
              ),
            );
            patch({ tags });
            setEditing(false);
          }}
        >
          <input
            className="h-11 min-w-0 flex-1 rounded-xl bg-white px-3 text-sm"
            maxLength={80}
            placeholder="标签用逗号分隔"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className={pill + " " + accent}>保存标签</button>
        </form>
      )}
    </>
  );
}

export function NewBadge({ count }: { count?: number }) {
  return count ? (
    <span
      className="absolute right-1 bottom-2 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white shadow"
      aria-label={count + " 话更新"}
    >
      +{count}
    </span>
  ) : null;
}

type Props = ReadingActions & {
  folder: string;
  sort: string;
  total: number;
  favorites: Book[];
  onOpenComic: (aid: string) => void;
  updates: boolean;
};
export default function SmartShelf(props: Props) {
  const { updates } = props;
  const [folderBooks, setFolderBooks] = useState<Book[]>();
  const [loading, setLoading] = useState(false);
  const favorites = folderBooks || props.favorites;
  const scope = folderBooks || favorites.length === props.total ? "整夹" : "本页";
  const { books, key, tracked, scan, job, count } = useLibrary(props.session);
  const { localProgressData, openReaderFromAid } = useRecentReading(props);
  const progress = new Map(localProgressData?.map((p) => [p.aid, p]));
  const [filter, setFilter] = useState("全部");
  const { showToast } = useToast();
  async function loadFolder() {
    setLoading(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const rows = new Map<string, Book>();
      for (let page = 1; rows.size < props.total; page++) {
        const { list } = await invoke<{
          list: { id?: string; aid?: string; title?: string; name?: string; album_name?: string }[];
        }>("api_favorites", {
          page: String(page),
          folderId: props.folder,
          sort: props.sort,
          cookies: props.session.cookies,
        });
        const before = rows.size;
        for (const item of list) {
          const aid = String(item.id ?? item.aid ?? "");
          if (aid && aid !== "-1")
            rows.set(aid, { aid, title: item.name || item.title || item.album_name || "AID " + aid });
        }
        if (before === rows.size) throw Error();
      }
      setFolderBooks(Array.from(rows.values()));
    } catch {
      showToast({ ok: false, text: "未能载入整个收藏夹，请重试" });
    } finally {
      setLoading(false);
    }
  }
  const merged = new Map<string, Book>();
  for (const p of progress.values()) merged.set(p.aid, { aid: p.aid, title: p.title || "AID " + p.aid });
  for (const b of Object.values(books))
    if (b.later || b.status || b.checked || b.tags?.length || progress.has(b.aid)) merged.set(b.aid, b);
  for (const b of favorites) merged.set(b.aid, { ...merged.get(b.aid), ...b });
  const all = Array.from(merged.values());
  const status = (b: Book) => statusOf(b, progress.get(b.aid));
  const matches = (b: Book, tab: string) => tab === "全部" || (tab === "待看" ? b.later : status(b) === tab);
  const [tag, setTag] = useState("");
  const tags = Array.from(new Set(all.flatMap((b) => b.tags || [])));
  const list = updates
    ? tracked
    : all.filter((b) => matches(b, filter) && (!tag || !tags.includes(tag) || b.tags?.includes(tag)));
  const favoriteIds = new Set(favorites.map((f) => f.aid));
  const pool = all.filter((b) => status(b) === "未读" && favoriteIds.has(b.aid));
  const seeds = favorites.filter((b) => !books[b.aid]?.checked);
  const patch = (b: Book, data: Partial<Book>) => {
    if (!change(key, b, data)) showToast({ ok: false, text: "本机存储空间不足，未能保存" });
  };
  function resume(b: Book) {
    const p = progress.get(b.aid);
    const chapters = b.chapters;
    const next = chapters?.find((c) => b.pending?.includes(String(c.id)));
    const current = chapters?.findIndex((c) => String(c.id) === p?.chapterId) ?? -1;
    const chosen =
      updates && next
        ? next
        : b.checked && current >= 0 && p?.pageCount && p.pageCount === p.pageIndex
          ? chapters?.[current + 1]
          : undefined;
    if (chosen && chapters)
      props.onOpenReader(
        b.aid,
        String(chosen.id),
        formatChapterTitle(chosen),
        chapters,
        String(chosen.id) === p?.chapterId ? p?.pageIndex : 1,
      );
    else void openReaderFromAid(b.aid, p || null);
  }
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 rounded-2xl bg-white p-4">
        <div>
          <h2 className="text-base font-semibold">{updates ? "更新中心" : "我的书单"}</h2>
          <p className="mt-1 text-xs text-zinc-500">
            {updates ? tracked.length + " 部追更 · " + count + " 话新内容" : scope + "收藏 · 本机阅读与待看"}
          </p>
        </div>
        {updates ? (
          <button
            disabled={job.busy || !tracked.length}
            onClick={() => void scan()}
            className={pill + " " + accent + " disabled:opacity-50"}
          >
            <RefreshCw className={job.busy ? "animate-spin" : ""} size={15} />
            {job.busy ? job.done + "/" + job.total : "检查更新"}
          </button>
        ) : (
          <button
            className={pill + " " + accent + " disabled:opacity-50"}
            disabled={!pool.length}
            onClick={() => props.onOpenComic(pool[Math.floor(Math.random() * pool.length)].aid)}
          >
            <Dices size={17} />
            随机一本
          </button>
        )}
      </div>
      {!folderBooks && props.total > favorites.length && (
        <button className={pill + " " + quiet} disabled={loading} onClick={loadFolder}>
          {loading ? "正在加载…" : "载入整个收藏夹 · " + props.total + " 部"}
        </button>
      )}
      {updates ? (
        <div className="text-xs leading-5 text-zinc-500">
          {seeds.length > 0 && (
            <button
              disabled={job.busy}
              className="mb-1 block min-h-10 font-medium text-accent"
              onClick={() => void scan(seeds)}
            >
              ＋ 追更{scope}收藏（{seeds.length} 部）
            </button>
          )}
          首次追更记录当前章节。打开首页或书架时自动检查，间隔 30 分钟。
          {!job.busy && job.total > 0 && (
            <div role="status" className="mt-1 text-zinc-700">
              已检查 {job.done} 部{job.failed ? "，" + job.failed + " 部失败，请重试" : "，检查完成"}
            </div>
          )}
        </div>
      ) : (
        <div className="flex gap-0.5 overflow-x-auto">
          {["全部", "待看", ...statuses].map((tab) => (
            <button
              key={tab}
              aria-pressed={filter === tab}
              onClick={() => setFilter(tab)}
              className={
                "min-h-10 shrink-0 rounded-xl px-1.5 text-xs " + (filter === tab ? accent : "text-zinc-600")
              }
            >
              {tab} {all.filter((b) => matches(b, tab)).length}
            </button>
          ))}
        </div>
      )}
      {!updates && tags.length > 0 && (
        <div className="flex gap-2 overflow-x-auto">
          {tags.map((t) => (
            <button
              key={t}
              className={pill + " max-w-44 shrink-0 " + (tag === t ? accent : "bg-white text-accent")}
              aria-pressed={tag === t}
              onClick={() => setTag(tag === t ? "" : t)}
            >
              <span className="truncate"># {t}</span>
            </button>
          ))}
        </div>
      )}
      {!list.length && (
        <p className="py-12 text-center text-sm text-zinc-500">
          {updates
            ? "在作品详情点「追更」，新章节会显示在这里"
            : filter === "待看"
              ? "在作品详情点「稍后阅读」加入待看"
              : "这里暂时没有作品"}
        </p>
      )}
      {list.map((b) => {
        const p = progress.get(b.aid);
        const tail = b.chapters?.[b.chapters.length - 1];
        const pending = b.pending?.length || 0;
        return (
          <article key={b.aid} className="flex min-w-0 gap-3 rounded-2xl bg-white p-3">
            <button
              className="relative h-28 w-20 shrink-0 overflow-hidden rounded-xl bg-zinc-100"
              onClick={() => props.onOpenComic(b.aid)}
            >
              <CoverImage
                src={getImgBase() + "/media/albums/" + b.aid + "_3x4.jpg"}
                aid={b.aid}
                alt={b.title}
                className="h-full w-full object-cover"
              />
              <NewBadge count={pending} />
            </button>
            <div className="flex min-w-0 flex-1 flex-col justify-between">
              <button
                className="truncate text-left text-sm font-semibold"
                onClick={() => props.onOpenComic(b.aid)}
              >
                {b.title}
              </button>
              <div className="truncate text-xs text-zinc-500">
                {updates && tail ? "更新至第 " + tail.sort + " 话 · " : ""}
                {p
                  ? "读到 " +
                    (p.chapterSort ? "第 " + p.chapterSort + " 话 · " : "") +
                    "第 " +
                    (p.pageIndex || 1) +
                    " 页"
                  : "尚未阅读"}
              </div>
              {updates ? (
                <div className="text-xs text-zinc-500">
                  {pending ? (
                    <span className="font-semibold text-accent">{pending} 话待阅读</span>
                  ) : (
                    "暂无新章"
                  )}{" "}
                  · {new Date(b.checked!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} 检查
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs">
                  <select
                    className="h-10 min-w-0 bg-transparent text-zinc-600"
                    aria-label={b.title + " 阅读状态"}
                    value={b.status || ""}
                    onChange={(e) => patch(b, { status: (e.target.value as Status) || undefined })}
                  >
                    <option value="">自动 · {statusOf({ ...b, status: undefined }, p)}</option>
                    {statuses.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <button className="min-h-10 text-accent" onClick={() => patch(b, { later: !b.later })}>
                    {b.later ? "移出待看" : "稍后读"}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                <button className="min-h-9 font-semibold text-accent" onClick={() => resume(b)}>
                  {updates && pending ? "阅读新章" : p ? "继续阅读" : "开始阅读"} →
                </button>
                {updates && (
                  <button
                    className="min-h-9 text-zinc-500"
                    onClick={() => patch(b, { checked: undefined, pending: [], updated: undefined })}
                  >
                    取消追更
                  </button>
                )}
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
}
