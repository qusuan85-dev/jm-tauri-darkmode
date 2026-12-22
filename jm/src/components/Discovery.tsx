import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../auth/session";
import { shelfKey } from "../reading/library";
import { readStorage, readJsonStorage, writeStorage, writeJsonStorage } from "../utils/storage";
import { createSearchAdapter } from "../sources/searchAdapter";
import CoverImage from "./CoverImage";

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[，,、\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);
const dataText = (item: any) =>
  [item.name, item.title, item.author, item.tags, item.tag, item.category?.title, item.category?.name]
    .flat()
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
export function allowed(item: unknown, blocked = readStorage("jm_block_words") || "") {
  return !blocked || !words(blocked).some((t) => dataText(item).includes(t));
}
const chip = "min-h-10 rounded-xl bg-zinc-100 px-3 text-xs font-medium text-accent";
const field = "min-h-11 min-w-0 rounded-xl bg-zinc-100 px-3 text-sm";
const defaults = { author: "", tags: "", min: "", max: "" };
const authorKey = (session: Session) => shelfKey(session) + ":authors";
export function useFilters(
  items: unknown[],
  visible: number,
  session: Session,
  search: (author: string) => void,
) {
  const [authors, setAuthors] = useState(() => readJsonStorage<string[]>(authorKey(session)) || []);
  const [applied, setApplied] = useState(defaults);
  const [draft, setDraft] = useState(defaults);
  const [blocked, setBlocked] = useState(() => readStorage("jm_block_words") || "");
  const [blockDraft, setBlockDraft] = useState(blocked);
  const [meta, setMeta] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = useMemo(() => items.slice(0, visible) as any[], [items, visible]);
  const needTags = !!applied.tags.trim(),
    needPages = !!(applied.min || applied.max);
  useEffect(() => {
    let cancelled = false;
    setBusy(false);
    if (!needTags && !needPages) return;
    let index = 0,
      failed = 0;
    setBusy(true);
    async function worker() {
      while (!cancelled && index < shown.length) {
        const item = shown[index++],
          id = String(item.id || "");
        if (!id || !allowed(item, blocked)) continue;
        // Appending another page should not requery all preceding results.
        const detail: any = { ...meta[id] };
        try {
          if (needTags && !item.tags && !item.tag && !detail.tags) {
            const raw = await invoke<any>("api_album", { id, cookies: session.cookies });
            detail.tags = raw?.tags || [];
          }
          if (needPages && !item.page_count && !item.pages && detail.page_count == null) {
            detail.page_count = await invoke<number>("api_comic_page_count", {
              id,
              cookies: session.cookies,
            });
          }
          if (!cancelled && (detail.tags !== meta[id]?.tags || detail.page_count !== meta[id]?.page_count))
            setMeta((prev) => ({ ...prev, [id]: detail }));
        } catch {
          failed++;
        }
      }
    }
    void Promise.all([worker(), worker()]).then(() => {
      if (!cancelled) {
        setBusy(false);
        setError(failed ? failed + " 条缺少详细信息，已跳过" : "");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [applied, shown, session.cookies, blocked, needTags, needPages]);
  const list = shown.filter((raw) => {
    const it = { ...raw, ...meta[raw.id] };
    const pages = Number(it.page_count ?? it.pages);
    const tags = String(it.tags ?? it.tag ?? "").toLowerCase();
    return (
      allowed(it, blocked) &&
      String(it.author ?? "")
        .toLowerCase()
        .includes(applied.author.trim().toLowerCase()) &&
      words(applied.tags).every((t) => tags.includes(t)) &&
      (!needPages ||
        (Number.isFinite(pages) &&
          pages >= Number(applied.min || 0) &&
          pages <= Number(applied.max || Infinity)))
    );
  });
  const panel = (
    <details className="jm-options rounded-2xl bg-white">
      <summary>高级筛选与关注{list.length !== shown.length ? " · 匹配 " + list.length + " 部" : ""}</summary>
      <div className="space-y-3 p-3 text-xs text-zinc-600">
        <div className="grid grid-cols-2 gap-2">
          {(["author", "tags", "min", "max"] as const).map((k, i) => (
            <input
              key={k}
              type={i < 2 ? "text" : "number"}
              min={0}
              className={field}
              value={draft[k]}
              placeholder={["作者名称", "标签，逗号分隔", "最少页数", "最多页数"][i]}
              onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
            />
          ))}
        </div>
        <input
          className={field + " w-full"}
          placeholder="屏蔽词或标签，逗号分隔"
          value={blockDraft}
          maxLength={500}
          onChange={(e) => setBlockDraft(e.target.value)}
        />
        <p className="leading-5">
          筛选已加载的作品，标签与页数缺失时会查询详情。屏蔽词会匹配首页、发现和搜索列表中已有的信息。
        </p>
        <div className="flex items-center gap-3">
          <button
            className={chip}
            onClick={() => {
              if (draft.min && draft.max && Number(draft.min) > Number(draft.max)) {
                setError("最少页数不能大于最多页数");
                return;
              }
              setError("");
              setApplied({ ...draft });
              setBlocked(blockDraft);
              writeStorage("jm_block_words", blockDraft);
            }}
          >
            应用筛选
          </button>
          <button
            className={chip}
            onClick={() => {
              setApplied(defaults);
              setDraft(defaults);
              setError("");
            }}
          >
            重置筛选
          </button>
          <span>{busy ? "查询中…" : "匹配 " + list.length + " 部"}</span>
        </div>
        {error && <p className="text-red-500">{error}</p>}
        <h3 className="font-semibold">关注的作者</h3>
        {!authors.length && <p>在作品详情关注作者，可在这里查看新作。</p>}
        <div className="flex flex-wrap gap-2">
          {authors.map((a) => (
            <div key={a} className="flex items-center rounded-xl bg-zinc-100">
              <button
                className={chip}
                onClick={() => {
                  const next = { ...defaults, author: a };
                  setApplied(next);
                  setDraft(next);
                  search(a);
                }}
              >
                {a} · 最新
              </button>
              <button
                className="size-10"
                aria-label={"取消关注 " + a}
                onClick={() => {
                  const next = authors.filter((x) => x !== a);
                  setAuthors(next);
                  writeJsonStorage(authorKey(session), next);
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
  return { list, panel, busy };
}
export function Related({
  session,
  authors,
  tags,
  aid,
}: {
  session: Session;
  authors: string[];
  tags: string[];
  aid: string;
}) {
  const key = authorKey(session);
  const [following, setFollowing] = useState(() => readJsonStorage<string[]>(key) || []);
  const [list, setList] = useState<unknown[]>([]);
  const [status, setStatus] = useState("");
  const adapter = useMemo(() => createSearchAdapter(), []);
  const terms = Array.from(new Set(tags.filter((t) => typeof t === "string" && t.trim()))).slice(0, 3);
  async function load() {
    setStatus("查询中…");
    const hits = new Map<string, { item: unknown; score: number }>();
    let errors = 0;
    for (const term of terms) {
      try {
        const result = await adapter.fetchPage({
          query: term,
          sort: "mr",
          page: 1,
          cookies: session.cookies,
        });
        for (const item of result.list) {
          const id = adapter.itemId(item);
          if (!id || id === aid || !allowed(item)) continue;
          hits.set(id, { item, score: (hits.get(id)?.score || 0) + 1 });
        }
      } catch {
        errors++;
      }
    }
    setList(
      [...hits.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, 9)
        .map((r) => r.item),
    );
    setStatus(hits.size ? "" : errors ? "未能加载，请重试" : "暂时没有相似作品");
  }
  if (!authors.length && !terms.length) return null;
  return (
    <details className="jm-options rounded-xl bg-white">
      <summary>关注作者与相似作品</summary>
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap gap-2">
          {authors.map((a) => (
            <button
              key={a}
              className={chip}
              aria-pressed={following.includes(a)}
              onClick={() => {
                const next = following.includes(a) ? following.filter((x) => x !== a) : [...following, a];
                if (writeJsonStorage(key, next)) setFollowing(next);
              }}
            >
              {following.includes(a) ? "已关注" : "＋ 关注"} {a}
            </button>
          ))}
        </div>
        {terms.length > 0 && (
          <>
            <p className="text-xs text-zinc-500">按 {terms.join("、")} 检索，匹配多个标签的作品优先。</p>
            <button className={chip} disabled={status === "查询中…"} onClick={load}>
              查看相似作品
            </button>
          </>
        )}
        <p className="text-xs">{status}</p>
        <div className="grid grid-cols-3 gap-3 md:grid-cols-5">
          {list.map((item) => (
            <Link key={adapter.itemId(item)} to={adapter.detailPath(item)} className="min-w-0 text-xs">
              <div className="relative mb-2 aspect-[3/4] overflow-hidden rounded-xl">
                <CoverImage
                  aid={adapter.itemId(item)}
                  alt={adapter.itemTitle(item)}
                  src={adapter.itemCover(item)}
                  className="size-full object-cover"
                />
              </div>
              <div className="truncate">{adapter.itemTitle(item)}</div>
            </Link>
          ))}
        </div>
      </div>
    </details>
  );
}
