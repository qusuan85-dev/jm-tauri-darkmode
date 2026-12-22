import useSWR from "swr";
import type { Session } from "../auth/session";
import { getAllReadProgress, type ReadProgress } from "../reading/progress";
import { useToast } from "../components/Toast";

export type ReadingActions = {
  session: Session;
  onOpenReader: (
    aid: string,
    chapterId: string,
    chapterTitle: string,
    chapters: Array<{ id: string | number; sort?: string | number; name?: string }>,
    startPage?: number,
  ) => void;
};

export function useRecentReading(props: ReadingActions) {
  const { showToast } = useToast();
  const { data: localProgressData, mutate: mutateLocalProgress } = useSWR(
    "read-progress-history",
    async () => {
      const byAid = new Map<string, ReadProgress>();
      for (const item of getAllReadProgress()) {
        if (item.aid) byAid.set(item.aid, item);
      }
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const list = await invoke<ReadProgress[]>("api_read_progress_list");
        for (const item of list) {
          if (!item?.aid) continue;
          const prev = byAid.get(item.aid);
          if (!prev || (item.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
            byAid.set(item.aid, item);
          }
        }
      } catch {
        // The browser copy is enough when the native store is unavailable.
      }
      return [...byAid.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    },
    {
      revalidateOnFocus: true,
      dedupingInterval: 0,
    },
  );

  const formatChapterTitle = (c: { id: string | number; sort?: string | number; name?: string }) =>
    `第${c.sort ?? "?"}话${c.name ? `：${c.name}` : ""}`;

  const openReaderFromAid = async (aid: string, progress: ReadProgress | null) => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const raw = await invoke<any>("api_album", {
        id: aid,
        cookies: props.session.cookies,
      });
      const series = Array.isArray(raw?.series) ? raw.series : [];
      const chapters =
        series.length > 0
          ? [...series].sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0))
          : [
              {
                id: raw?.id ?? aid,
                sort: 1,
                name: "",
              },
            ];

      const first = chapters[0];
      const target =
        progress?.chapterId != null
          ? chapters.find((c) => String(c.id) === String(progress.chapterId))
          : null;
      const next = target && progress?.pageCount && progress.pageIndex === progress.pageCount
        ? chapters[chapters.indexOf(target)+1] : undefined;
      const chosen = next ?? target ?? first ?? { id: aid, sort: 1, name: "" };
      const chapterId = String(chosen.id ?? aid);
      const chapterTitle = formatChapterTitle(chosen);
      const startPage = target && !next ? progress?.pageIndex ?? 1 : 1;
      props.onOpenReader(aid, chapterId, chapterTitle, chapters, startPage);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast({ ok: false, text: `读取漫画信息失败：${msg}` });
    }
  };

  return { localProgressData, mutateLocalProgress, openReaderFromAid };
}
