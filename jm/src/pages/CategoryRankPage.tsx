import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import useSWR from "swr";

import {allowed} from "../components/Discovery";
import type { Session } from "../auth/session";
import { isAuthExpiredError } from "../auth/errors";
import CoverImage from "../components/CoverImage";
import EmptyState from "../components/EmptyState";
import ListViewToggle from "../components/ListViewToggle";
import Loading from "../components/Loading";

import { getImgBase } from "../config/endpoints";
import { usePersistedViewMode } from "../hooks/usePersistedViewMode";
import { readJsonStorage, writeJsonStorage } from "../utils/storage";

type CategoryItem = {
  id?: string | number;
  name?: string;
  slug?: string;
  total?: number;
};

type CategoryBlock = {
  title: string;
  content: string[];
};

const CATEGORY_CACHE_KEY = "jm_category_cache_v1";

function loadCategoryCache(): { categories: CategoryItem[]; blocks: CategoryBlock[] } | null {
  const data = readJsonStorage<{ categories?: CategoryItem[]; blocks?: CategoryBlock[] }>(
    CATEGORY_CACHE_KEY,
  );
  if (!data) return null;
  const categories = Array.isArray(data.categories) ? data.categories : [];
  const blocks = Array.isArray(data.blocks) ? data.blocks : [];
  return { categories, blocks };
}

function saveCategoryCache(categories: CategoryItem[], blocks: CategoryBlock[]) {
  writeJsonStorage(CATEGORY_CACHE_KEY, { categories, blocks });
}

function sameCategoryCache(
  a: { categories: CategoryItem[]; blocks: CategoryBlock[] },
  b: { categories: CategoryItem[]; blocks: CategoryBlock[] },
) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

const SORT_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "最新", value: "mr" },
  { label: "总排行", value: "mv" },
  { label: "月排行", value: "mv_m" },
  { label: "周排行", value: "mv_w" },
  { label: "日排行", value: "mv_t" },
  { label: "最多图片", value: "mp" },
  { label: "最多爱心", value: "tf" },
];

export default function CategoryRankPage(props: {
  session: Session;
  onAuthExpired: () => void;
  onOpenComic: (aid: string) => void;
  onOpenSearch: (query: string) => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const initRef = useRef(false);
  const viewKey = "jm_view_category_rank";
  const [viewMode, setViewMode] = usePersistedViewMode(viewKey);
  const [tabIndex, setTabIndex] = useState(0);
  const [sortKey, setSortKey] = useState(SORT_OPTIONS[0].value);
  const [page, setPage] = useState(1);
  const [jumpValue, setJumpValue] = useState("1");
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [pageSizes, setPageSizes] = useState<Record<string, number>>({});

  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    const saved = readJsonStorage<string>("jm_discover_params");
    const initial = !searchParams.size && typeof saved === "string" ? new URLSearchParams(saved) : searchParams;
    const tab = initial.get("tab");
    const sort = initial.get("sort");
    const pageParam = Number(initial.get("page"));
    if (sort && SORT_OPTIONS.some((opt) => opt.value === sort)) {
      setSortKey(sort);
    }
    if (Number.isFinite(pageParam) && pageParam > 0) {
      setPage(pageParam);
    }
    setPendingTab(tab);
    setInitialized(true);
  }, [searchParams]);

  const {
    data: categoryData,
    error: categoryError,
    isValidating: categoryValidating,
    mutate: mutateCategories,
  } = useSWR(
    ["categories", props.session.cookies],
    async ([, cookies]) => {
      const { invoke } = await import("@tauri-apps/api/core");
      const raw = await invoke<any>("api_categories", { cookies });
      const list = Array.isArray(raw?.categories) ? raw.categories : [];
      const blockList = Array.isArray(raw?.blocks) ? raw.blocks : [];
      const normalizedBlocks: CategoryBlock[] = [];
      for (const b of blockList) {
        const title = typeof b?.title === "string" ? b.title : "";
        const content = Array.isArray(b?.content)
          ? b.content.filter((x: unknown) => typeof x === "string")
          : [];
        if (title && content.length) normalizedBlocks.push({ title, content });
      }
      return { categories: list, blocks: normalizedBlocks };
    },
    {
      fallbackData: loadCategoryCache() ?? { categories: [], blocks: [] },
      revalidateOnFocus: false,
      onError: (err) => {
        if (isAuthExpiredError(err)) {
          props.onAuthExpired();
        }
      },
      onSuccess: (data) => {
        const cached = loadCategoryCache();
        if (!cached || !sameCategoryCache(cached, data)) {
          saveCategoryCache(data.categories, data.blocks);
        }
      },
    },
  );

  const categories = categoryData?.categories ?? [];
  const blocks = categoryData?.blocks ?? [];
  const categoryErrorText =
    categoryError && !isAuthExpiredError(categoryError)
      ? categoryError instanceof Error
        ? categoryError.message
        : String(categoryError)
      : "";

  const activeCategory = tabIndex > 0 ? categories[tabIndex - 1] : null;

  useEffect(() => {
    if (!pendingTab) return;
    if (pendingTab === "all") {
      setTabIndex(0);
      setPendingTab(null);
      return;
    }
    const idx = categories.findIndex(
      (c: CategoryItem) =>
        String(c?.slug ?? "") === pendingTab ||
        String(c?.id ?? "") === pendingTab,
    );
    if (idx < 0 && categories.length) setPendingTab(null);
    if (idx >= 0) {
      setTabIndex(idx + 1);
      setPendingTab(null);
    }
  }, [categories, pendingTab]);

  useEffect(() => {
    if (!initialized || pendingTab) return;
    const params = new URLSearchParams(searchParams);
    params.set("sort", sortKey);
    params.set("page", String(page));
    if (tabIndex === 0) {
      params.set("tab", "all");
    } else {
      const cat = categories[tabIndex - 1];
      const key = cat?.slug ?? cat?.id;
      if (key != null && String(key).trim()) {
        params.set("tab", String(key));
      } else {
        params.set("tab", "all");
      }
    }
    writeJsonStorage("jm_discover_params", params.toString());
    if (params.toString() === searchParams.toString()) return;
    setSearchParams(params, { replace: true });
  }, [categories, initialized, pendingTab, page, searchParams, setSearchParams, sortKey, tabIndex]);

  const searchKey =
    tabIndex > 0 && activeCategory?.slug
      ? ["category_search", activeCategory.slug, sortKey, page, props.session.cookies]
      : null;
  const categoryKey = activeCategory?.slug ?? "";
  const pageSizeKey = `${categoryKey}:${sortKey}`;
  const requestKey = `${pageSizeKey}:${page}`;

  const {
    data: searchResponse,
    error: searchError,
    isValidating: searchValidating,
    mutate: mutateSearch,
  } = useSWR(
    searchKey,
    async ([, category, sort, pageValue, cookies]) => {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<any>("api_category_search", {
        category: String(category ?? ""),
        page: String(pageValue),
        sort,
        cookies,
      });
      return {
        data,
        requestKey: `${String(category ?? "")}:${String(sort ?? "")}:${String(pageValue ?? "")}`,
        pageSizeKey: `${String(category ?? "")}:${String(sort ?? "")}`,
      };
    },
    {
      keepPreviousData: true,
      revalidateOnFocus: false,
      onError: (err) => {
        if (isAuthExpiredError(err)) {
          props.onAuthExpired();
        }
      },
    },
  );

  useEffect(() => {
    if (!searchResponse) return;
    const length = Array.isArray(searchResponse.data?.content)
      ? searchResponse.data.content.length
      : 0;
    if (length <= 0) return;
    setPageSizes((prev) => {
      const current = prev[searchResponse.pageSizeKey] ?? 0;
      if (current >= length) return prev;
      return { ...prev, [searchResponse.pageSizeKey]: length };
    });
  }, [searchResponse]);

  const currentResponse = searchResponse?.requestKey === requestKey ? searchResponse.data : null;
  const searchErrorText =
    searchError && !isAuthExpiredError(searchError)
      ? searchError instanceof Error
        ? searchError.message
        : String(searchError)
      : "";
  const searchLoading =
    tabIndex > 0 && !searchError && (!currentResponse || searchValidating);

  useEffect(() => {
    setJumpValue(String(page));
  }, [page]);

  const list: any[] = Array.isArray(currentResponse?.content) ? currentResponse.content.filter((item:unknown)=>allowed(item)) : [];
  const total =
    typeof currentResponse?.total === "number"
      ? currentResponse.total
      : typeof currentResponse?.total === "string" && currentResponse.total.trim()
        ? Number(currentResponse.total)
        : null;
  const observedPageSize = pageSizes[pageSizeKey] ?? 0;
  const maxPage = useMemo(() => {
    if (total != null && Number.isFinite(total) && observedPageSize > 0) {
      return Math.max(1, Math.ceil(total / observedPageSize));
    }
    return Math.max(1, page);
  }, [observedPageSize, page, total]);

  // Keep the last scroll offset for the active category across route changes.
  const positionKey = [categoryKey, sortKey, page, viewMode].join(":");
  const restored = useRef(false);
  const ready = initialized && !pendingTab && (tabIndex === 0 || Boolean(currentResponse));
  useLayoutEffect(() => {
    if (!ready) return;
    const saved = readJsonStorage<{ key: string; y: number }>("jm_discover_position");
    window.scrollTo(0, !restored.current && saved?.key === positionKey ? saved.y : 0);
    restored.current = true;
    return () => {
      writeJsonStorage("jm_discover_position", { key: positionKey, y: window.scrollY });
    };
  }, [ready, positionKey]);

  const header = tabIndex === 0 ? "分类标签" : activeCategory?.name;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex items-center justify-between gap-2">
        <h1 className="shrink-0 text-2xl font-semibold">发现</h1>
        <span className="truncate text-xs text-zinc-500">{header}</span>
      </header>
      <div className="min-w-0">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={`min-h-11 rounded-pill border px-3.5 text-xs font-medium ${
              tabIndex === 0 ? "border-accent bg-accent text-accent-fg" : "border-zinc-200 bg-white"
            }`}
            onClick={() => {
              setTabIndex(0);
              setPage(1);
            }}
          >
            分类
          </button>
          {categories.map((c: CategoryItem, i: number) => {
            const name = c?.name ?? `分类${i + 1}`;
            const active = tabIndex === i + 1;
            return (
              <button
                key={`${c?.slug ?? c?.id ?? name}-${i}`}
                type="button"
                className={`min-h-11 rounded-pill border px-3.5 text-xs font-medium ${
                  active ? "border-accent bg-accent text-accent-fg" : "border-zinc-200 bg-white"
                }`}
                onClick={() => {
                  setTabIndex(i + 1);
                  setPage(1);
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
        {categoryErrorText ? (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            <span className="min-w-0 flex-1">{categoryErrorText}</span>
            <button
              type="button"
              className="h-8 rounded-pill border border-red-200 bg-white px-3 text-xs font-medium hover:bg-red-100 disabled:opacity-60"
              onClick={() => void mutateCategories()}
              disabled={categoryValidating}
            >
              重试
            </button>
          </div>
        ) : null}
        {categoryValidating && categories.length === 0 ? (
          <div className="mt-3">
            <Loading />
          </div>
        ) : null}

        {tabIndex === 0 ? (
          <div className="mt-4 space-y-4">
            {blocks.map((block) => (
              <div key={block.title} className="rounded-md border border-zinc-200 p-3">
                <div className="mb-2 text-sm font-medium text-zinc-900">{block.title}</div>
                <div className="flex flex-wrap gap-2">
                  {block.content.map((text) => (
                    <button
                      key={text}
                      type="button"
                      className="min-h-11 rounded-pill border border-zinc-300 bg-white px-3 text-xs text-zinc-800 hover:bg-zinc-50"
                      onClick={() => props.onOpenSearch(text)}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {blocks.length === 0 ? (
              <EmptyState compact title="暂无分类标签" description="分类信息加载后可在这里快速检索。" />
            ) : null}
          </div>
        ) : (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-2">
              <select
                className="h-9 rounded-pill border border-zinc-300 bg-white px-3.5 text-[13px]"
                aria-label="排行方式" value={sortKey}
                onChange={(e) => {
                  setSortKey(e.currentTarget.value);
                  setPage(1);
                }}
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <div className="text-xs text-zinc-500">页 {page}/{maxPage}</div>
              <div className="ml-auto"><ListViewToggle value={viewMode} onChange={setViewMode} /></div>
            </div>

            {searchErrorText ? (
              <div
                role="alert"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
              >
                <span className="min-w-0 flex-1">{searchErrorText}</span>
                <button
                  type="button"
                  className="h-8 rounded-pill border border-red-200 bg-white px-3 text-xs font-medium hover:bg-red-100 disabled:opacity-60"
                  onClick={() => void mutateSearch()}
                  disabled={searchValidating}
                >
                  重试
                </button>
              </div>
            ) : null}

            {searchLoading ? (
              <Loading />
            ) : (
              <div className="mt-3 text-sm text-zinc-600">当前页 {list.length} 条</div>
            )}

            {viewMode === "card" ? (
              <div className="mt-3">
                {list.length === 0 && !searchLoading ? (
                  <EmptyState compact title="暂无数据" description="这个分类暂时没有可展示的作品。" />
                ) : null}
                <div className="grid grid-cols-2 gap-x-3 gap-y-5 min-[360px]:grid-cols-3">
                  {list.map((item, idx) => {
                  const aid =
                    typeof item?.id === "string" || typeof item?.id === "number"
                      ? String(item.id)
                      : "";
                  const title =
                    typeof item?.name === "string"
                      ? item.name
                      : typeof item?.title === "string"
                        ? item.title
                        : `作品 ${idx + 1}`;
                  const author =
                    typeof item?.author === "string"
                      ? item.author
                      : Array.isArray(item?.author)
                        ? item.author.filter((x: unknown) => typeof x === "string").join(", ")
                        : "";
                  const rank = page === 1 && sortKey.startsWith("mv") && idx < 3
                    ? <span className="absolute left-1 top-1 z-10 rounded-md bg-accent px-2 py-1 text-xs font-bold text-accent-fg">#{idx + 1}</span>
                    : null;
                  const cover = aid ? `${getImgBase()}/media/albums/${aid}_3x4.jpg` : "";
                  return (
                    <div
                      key={`${aid}-${idx}`}
                      className="flex flex-col gap-2"
                    >
                      <button
                        type="button"
                        className="relative aspect-[3/4] w-full overflow-hidden rounded-lg bg-zinc-100"
                        onClick={() => aid && props.onOpenComic(aid)}
                        disabled={!aid}
                      >
                        {rank}
                        <CoverImage
                          src={cover}
                          alt={title}
                          aid={aid}
                          className="h-full w-full object-cover"
                        />
                      </button>
                      <div className="flex flex-1 flex-col gap-1">
                        <button
                          type="button"
                          className="line-clamp-2 text-left text-[13px] font-medium leading-snug text-zinc-900 hover:underline"
                          onClick={() => aid && props.onOpenComic(aid)}
                          disabled={!aid}
                        >
                          {title}
                        </button>
                        <div className="truncate text-xs text-zinc-600">
                          {author ? `${author}` : "—"}
                        </div>
                        <div className="truncate text-xs text-zinc-500">#{aid || "—"}</div>
                      </div>
                    </div>
                  );
                  })}
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                {list.length === 0 && !searchLoading ? (
                  <EmptyState compact title="暂无数据" description="这个分类暂时没有可展示的作品。" />
                ) : null}
                {list.map((item, idx) => {
                  const aid =
                    typeof item?.id === "string" || typeof item?.id === "number"
                      ? String(item.id)
                      : "";
                  const title =
                    typeof item?.name === "string"
                      ? item.name
                      : typeof item?.title === "string"
                        ? item.title
                        : `作品 ${idx + 1}`;
                  const author =
                    typeof item?.author === "string"
                      ? item.author
                      : Array.isArray(item?.author)
                        ? item.author.filter((x: unknown) => typeof x === "string").join(", ")
                        : "";
                  const cover = aid ? `${getImgBase()}/media/albums/${aid}_3x4.jpg` : "";
                  return (
                    <div
                      key={`${aid}-${idx}`}
                      className="flex items-center gap-3 rounded-md border border-zinc-200 bg-white px-3 py-2"
                    >
                      {sortKey.startsWith("mv") && page === 1 && (
                        <span className={`w-5 shrink-0 text-center text-sm font-semibold ${idx < 3 ? "text-accent" : "text-zinc-500"}`}>{idx + 1}</span>
                      )}
                      <div className="relative h-16 w-12 flex-none overflow-hidden rounded bg-zinc-100">
                        <CoverImage src={cover} alt={title} aid={aid} className="h-full w-full object-cover" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          className="line-clamp-2 w-full text-left text-sm font-medium text-zinc-900 hover:underline"
                          onClick={() => aid && props.onOpenComic(aid)}
                          disabled={!aid}
                        >
                          {title}
                        </button>
                        <div className="truncate text-xs text-zinc-600">
                          {author ? `${author} · ` : ""}
                          #{aid || "—"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {maxPage > 1 && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={searchLoading || page <= 1}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
                  onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
                  disabled={searchLoading || page >= maxPage}
                >
                  下一页
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={maxPage}
                  className="h-9 w-20 rounded-pill border border-zinc-300 bg-white px-3 text-[13px]"
                  value={jumpValue}
                  onChange={(e) => setJumpValue(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
                  onClick={() => {
                    const next = Number(jumpValue);
                    if (!Number.isFinite(next)) return;
                    if (next < 1 || next > maxPage) return;
                    setPage(next);
                  }}
                  disabled={searchLoading}
                >
                  跳转
                </button>
              </div>

              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
