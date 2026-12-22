import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";

import { isAuthExpiredError } from "../auth/errors";
import CoverImage from "../components/CoverImage";
import ListViewToggle from "../components/ListViewToggle";
import ShelfTabs, { useShelfColumns } from "../components/ShelfTabs";
import Loading from "../components/Loading";
import { getImgBase } from "../config/endpoints";
import { usePersistedViewMode } from "../hooks/usePersistedViewMode";
import { useRecentReading, type ReadingActions } from "../hooks/useRecentReading";

export default function HistoryPage(props: ReadingActions & {
  onAuthExpired: () => void;
  onOpenComic: (aid: string) => void;
}) {
  const viewKey = "jm_view_history";
  const grid = useShelfColumns();
  const [viewMode, setViewMode] = usePersistedViewMode(viewKey);
  const [historyPage, setHistoryPage] = useState(1);
  const [jumpValue, setJumpValue] = useState("1");


  const {
    data: historyData,
    error: historyError,
    isValidating: historyValidating,
    mutate,
  } = useSWR(
    ["history", historyPage, props.session.cookies],
    async ([, pageValue, cookies]) => {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<any>("api_history", {
        page: String(pageValue),
        cookies,
      });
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

  const { localProgressData, mutateLocalProgress, openReaderFromAid } = useRecentReading(props);
  const localProgress = useMemo(
    () => (localProgressData ?? []).filter((p) => p.source === "jm"),
    [localProgressData],
  );

  const progressByAid = useMemo(() => new Map(localProgress.map((p) => [p.aid, p])), [localProgress]);
  const historyErrorText =
    historyError && !isAuthExpiredError(historyError)
      ? historyError instanceof Error
        ? historyError.message
        : String(historyError)
      : "";
  const historyLoading = historyValidating && !historyData;

  useEffect(() => {
    setJumpValue(String(historyPage));
  }, [historyPage]);

  const apiHistoryList: any[] = Array.isArray(historyData?.list) ? historyData.list : [];
  const historyList: any[] = useMemo(() => {
    const seen = new Set<string>();
    const out: any[] = [];
    const add = (item: any) => {
      const aid =
        typeof item?.id === "string" || typeof item?.id === "number"
          ? String(item.id)
          : typeof item?.aid === "string" || typeof item?.aid === "number"
            ? String(item.aid)
            : "";
      if (aid) {
        if (seen.has(aid)) return;
        seen.add(aid);
      }
      out.push(item);
    };

    for (const item of apiHistoryList) add(item);
    for (const progress of localProgress ?? []) {
      if (!progress.aid) continue;
      add({
        id: progress.aid,
        aid: progress.aid,
        name: progress.title || `AID ${progress.aid}`,
        title: progress.title || `AID ${progress.aid}`,
        coverUrl: progress.coverUrl,
        localUpdatedAt: progress.updatedAt,
        localReadProgress: true,
      });
    }
    return out;
  }, [apiHistoryList, localProgress]);
  const total =
    typeof historyData?.total === "number"
      ? historyData.total
      : typeof historyData?.total === "string"
        ? Number(historyData.total)
        : null;

  const maxPage = useMemo(() => {
    if (total != null && apiHistoryList.length > 0) {
      return Math.max(1, Math.floor((total - 1) / apiHistoryList.length) + 1);
    }
    return Math.max(1, historyPage);
  }, [apiHistoryList.length, historyPage, total]);

  const header = useMemo(() => {
    if (total != null) return `第 ${historyPage} 页 · 共 ${String(total)} 条`;
    return `第 ${historyPage} 页`;
  }, [historyPage, total]);

  const renderHistoryItem = (item: any, idx: number) => {
    const aid =
      typeof item?.id === "string" || typeof item?.id === "number"
        ? String(item.id)
        : typeof item?.aid === "string" || typeof item?.aid === "number"
          ? String(item.aid)
          : "";
    const title =
      typeof item?.name === "string"
        ? item.name
        : typeof item?.title === "string"
          ? item.title
          : typeof item?.album_name === "string"
            ? item.album_name
            : `记录 ${idx + 1}`;
    const author =
      typeof item?.author === "string"
        ? item.author
        : typeof item?.author_name === "string"
          ? item.author_name
          : "";
    const progress = progressByAid.get(aid) ?? null;
    const cover =
      typeof item?.coverUrl === "string" && item.coverUrl
        ? item.coverUrl
        : aid
          ? `${getImgBase()}/media/albums/${aid}_3x4.jpg`
          : progress?.coverUrl || "";

    if (viewMode === "card") {
      return (
        <div
          key={`${aid}-${idx}`}
          className="flex h-full flex-col overflow-hidden rounded-md border border-zinc-200 bg-white"
        >
          <button
            type="button"
            className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-100"
            onClick={() => aid && props.onOpenComic(aid)}
            disabled={!aid}
          >
            <CoverImage
              src={cover}
              alt={title}
              aid={aid}
              className="h-full w-full object-cover"
            />
          </button>
          <div className="flex flex-1 flex-col gap-1 p-2">
            <button
              type="button"
              className="line-clamp-2 text-left text-sm font-medium text-zinc-900 hover:underline"
              onClick={() => aid && props.onOpenComic(aid)}
              disabled={!aid}
            >
              {title}
            </button>
            {item?.localReadProgress ? (
              <div>
                <span className="inline-flex h-5 items-center rounded border border-amber-200 bg-amber-50 px-1.5 text-xs text-amber-700">
                  本地
                </span>
              </div>
            ) : null}
            <div className="truncate text-xs text-zinc-600">
              {author ? `${author}` : "—"}
            </div>
            <div className="truncate text-xs text-zinc-500">
              #{aid || "—"}
            </div>
            <button
              type="button"
              className="mt-auto min-h-10 rounded-md border border-zinc-200 bg-white text-xs text-zinc-900 hover:bg-zinc-50"
              onClick={() => aid && openReaderFromAid(aid, progress)}
              disabled={!aid}
            >
              {progress?.chapterId ? "继续阅读" : "阅读"}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={`${aid}-${idx}`}
        className="flex items-center gap-3 rounded-md border border-zinc-200 bg-white px-3 py-2"
      >
        <div className="relative h-16 w-12 flex-none overflow-hidden rounded bg-zinc-100">
          <CoverImage
            src={cover}
            alt={title}
            aid={aid}
            className="h-full w-full object-cover"
          />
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
          {item?.localReadProgress ? (
            <div className="mt-1">
              <span className="inline-flex h-5 items-center rounded border border-amber-200 bg-amber-50 px-1.5 text-xs text-amber-700">
                本地
              </span>
            </div>
          ) : null}
          <div className="truncate text-xs text-zinc-600">
            {author ? `${author} · ` : ""}
            #{aid || "—"}
          </div>
        </div>
        <div className="flex flex-none items-center gap-2">
          <button
            type="button"
            className="h-8 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-2 text-sm text-zinc-900 hover:bg-zinc-50"
            onClick={() => aid && openReaderFromAid(aid, progress)}
            disabled={!aid}
          >
            {progress?.chapterId ? "继续阅读" : "阅读"}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <ShelfTabs grid={viewMode === "card" ? grid : undefined} />
      <div className="font-mono text-[11px] tracking-wide text-zinc-500">浏览记录 · {header}</div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
            onClick={() => {
              void mutate();
              void mutateLocalProgress();
            }}
            disabled={historyLoading}
          >
            刷新
          </button>

          <ListViewToggle value={viewMode} onChange={setViewMode} />
        </div>

        {historyErrorText ? (
          <div className="mt-3 rounded-md border border-zinc-200 bg-white p-2 text-sm text-red-600">
            {historyErrorText}
          </div>
        ) : null}

        {historyLoading ? (
          <Loading />
        ) : (
          <div className="mt-3 text-sm text-zinc-600">当前页 {historyList.length} 条</div>
        )}

        {viewMode === "card" ? (
          <div className="mt-3">
            {historyList.length === 0 && !historyLoading ? (
              <div className="rounded-md border border-dashed border-zinc-200 p-3 text-center text-sm text-zinc-500">
                暂无浏览记录
              </div>
            ) : null}
            <div className={`grid gap-2 ${grid.columns === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
              {historyList.map((item, idx) => renderHistoryItem(item, idx))}
            </div>
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {historyList.length === 0 && !historyLoading ? (
              <div className="rounded-md border border-dashed border-zinc-200 p-3 text-center text-sm text-zinc-500">
                暂无浏览记录
              </div>
            ) : null}
            {historyList.map((item, idx) => renderHistoryItem(item, idx))}
          </div>
        )}
        {maxPage > 1 && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
            onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
            disabled={historyLoading || historyPage <= 1}
          >
            上一页
          </button>
          <button
            type="button"
            className="h-9 rounded-pill border border-zinc-300 px-3.5 text-[13px] hover:bg-zinc-50"
            onClick={() => setHistoryPage((p) => p + 1)}
            disabled={historyLoading || historyPage >= maxPage}
          >
            下一页
          </button>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={maxPage}
              className="h-9 w-20 rounded-md border border-zinc-200 bg-white px-2 text-sm"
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
                setHistoryPage(next);
              }}
              disabled={historyLoading}
            >
              跳转
            </button>
            <div className="text-xs text-zinc-500">共 {maxPage} 页</div>
          </div>
          </div>
        )}
      </div>
    </div>
  );
}
