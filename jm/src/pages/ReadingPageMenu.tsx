import { Home, ArrowLeft, X, Sun, SlidersHorizontal } from "lucide-react";
import { formatChapterTitle, toNavigationId } from "../reading/navigation";
import type { ChapterNavItem } from "../reading/navigation";

function ChapterNavBar(props: {
  chapters: ChapterNavItem[];
  chapterId: string;
  onOpenChapter: (chapterId: string, chapterTitle: string) => void;
}) {
  if (props.chapters.length <= 1) return null;
  const list = [...props.chapters].sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0));
  const currentId = props.chapterId;
  const curIdx = list.findIndex((c) => toNavigationId(c.id) === currentId);
  const prev = curIdx > 0 ? list[curIdx - 1] : null;
  const next = curIdx >= 0 && curIdx < list.length - 1 ? list[curIdx + 1] : null;
  return (
    <div className="mt-2 w-full">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          className="h-11 min-w-0 flex-1 truncate rounded-xl bg-white/10 px-3 text-sm disabled:opacity-40"
          disabled={!prev}
          onClick={() => {
            if (!prev) return;
            props.onOpenChapter(toNavigationId(prev.id), formatChapterTitle(prev));
          }}
        >
          上一话{prev ? ` · ${formatChapterTitle(prev)}` : ""}
        </button>
        <button
          type="button"
          className="h-11 min-w-0 flex-1 truncate rounded-xl bg-white/10 px-3 text-sm disabled:opacity-40"
          disabled={!next}
          onClick={() => {
            if (!next) return;
            props.onOpenChapter(toNavigationId(next.id), formatChapterTitle(next));
          }}
        >
          下一话{next ? ` · ${formatChapterTitle(next)}` : ""}
        </button>
      </div>
    </div>
  );
}

type ReadingPageMenuProps = {
  extras: React.ReactNode;
  layout: ReturnType<typeof import("../reading/layout").usePageLayout>;
  visible: boolean;
  page: number;
  total: number;
  onSeek: (page: number) => void;
  brightness: number;
  setBrightness: (value: number) => void;
  gap: number;
  setGap: (value: number) => void;
  rtl: boolean;
  setRtl: (value: boolean) => void;
  chapterTitle: string;
  chapters: ChapterNavItem[];
  chapterId: string;
  onOpenChapter: (chapterId: string, chapterTitle: string) => void;
  onGoHome: () => void;
  onBack: () => void;
  backLabel?: string;
  onClose: () => void;
  localScale: number | null;
  effectiveScale: number;
  minScalePercent: number;
  maxScalePercent: number;
  defaultScalePercent: number;
  onLocalScaleChange: (value: number) => void;
  onLocalScaleReset: () => void;
  onLocalScaleFollow: () => void;
  wheelMultiplier: number;
  onWheelMultiplierChange: (value: number) => void;
  continuousReading: boolean;
  onContinuousReadingChange: (enabled: boolean) => void;
};

export default function ReadingPageMenu(props: ReadingPageMenuProps) {
  return (
    <>
      <div data-reader-tools inert={!props.visible} onClick={(e) => e.stopPropagation()}
        className={`jm-reader-glass fixed inset-x-3 top-[calc(var(--safe-area-top)+8px)] z-50 mx-auto flex max-w-[740px] items-center gap-1 rounded-2xl px-2 py-1 transition duration-200 ${props.visible ? "opacity-100" : "pointer-events-none -translate-y-2 opacity-0"}`}>
        <button aria-label={props.backLabel ?? "返回详情"} onClick={props.onBack} className="grid h-11 w-11 shrink-0 place-items-center"><ArrowLeft size={21}/></button>
        <strong className="min-w-0 flex-1 truncate text-sm">{props.chapterTitle || "阅读"}</strong>
        <button aria-label="返回主页" onClick={props.onGoHome} className="grid h-11 w-11 place-items-center"><Home size={20}/></button>
        <button aria-label="关闭菜单" onClick={props.onClose} className="grid h-11 w-11 place-items-center"><X size={20}/></button>
      </div>
      <div data-reader-tools inert={!props.visible} onClick={(e) => e.stopPropagation()}
        className={`jm-sheet-bottom fixed left-0 right-0 bottom-0 z-50 px-3 pb-2 transition duration-200 ${props.visible ? "opacity-100" : "pointer-events-none translate-y-2 opacity-0"}`}>
        <div className="jm-reader-glass mx-auto max-h-[min(72dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-86px))] max-w-[740px] overflow-y-auto overscroll-contain rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">章节进度</span>
            <span className="tabular-nums">{props.total ? props.page + " / " + props.total : "等待加载"}</span>
          </div>
          <input type="range" aria-label="章节进度" min={1} max={Math.max(1, props.total)}
            value={props.page} disabled={props.total <= 1} onChange={(e) => props.onSeek(Number(e.currentTarget.value))}
            className="h-10 w-full" />
          {props.extras}
          <ChapterNavBar
            chapters={props.chapters}
            chapterId={props.chapterId}
            onOpenChapter={props.onOpenChapter}
          />
          <label className="mt-2 flex items-center gap-3 text-xs">
            <Sun size={18}/><span className="shrink-0">亮度</span>
            <input type="range" min={25} max={100} step={5} aria-label="阅读亮度" value={props.brightness}
              onChange={(e) => props.setBrightness(Number(e.currentTarget.value))} className="h-11 min-w-0 flex-1"/>
            <span className="w-10 text-right tabular-nums">{props.brightness}%</span>
          </label>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <label>翻页方向
              <select className="mt-1 h-11 w-full rounded-xl px-2" value={props.rtl ? "rtl" : "ltr"} onChange={(e) => props.setRtl(e.target.value === "rtl")}>
                <option value="ltr">点右侧前进</option><option value="rtl">点左侧前进</option>
              </select>
            </label>
            <label>图片间距
              <select className="mt-1 h-11 w-full rounded-xl px-2" value={props.gap} onChange={(e) => props.setGap(Number(e.target.value))}>
                {[0, 4, 8, 16, 24].map(n => <option key={n} value={n}>{n ? n + " px" : "无间距"}</option>)}
              </select>
            </label>
          </div>
          <label className="mt-3 flex min-h-11 cursor-pointer items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-sm font-medium text-white">连续阅读</span>
              <span className="block text-xs text-white/70">相邻章节预加载并保留滚动边界</span>
            </span>
            <input
              type="checkbox"
              checked={props.continuousReading}
              onChange={(event) => props.onContinuousReadingChange(event.currentTarget.checked)}
              className="h-5 w-5 flex-none"
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <select className="h-11 rounded-xl px-3" aria-label="页面布局" value={props.layout.mode} onChange={e=>props.layout.setMode(e.target.value)}>
              <option value="single">单页阅读</option>
              <option value="double">双页阅读</option>
              <option value="auto">横屏或平板双页</option>
            </select>
            <label className="flex h-11 items-center gap-2">智能裁边<input type="checkbox" className="size-5" checked={props.layout.trim} onChange={e=>props.layout.setTrim(e.target.checked)}/></label>
          </div>
          <details className="mt-2 border-t border-white/20">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm"><SlidersHorizontal size={15}/>缩放与滚动</summary>
          <div className="mt-2">
            <div className="text-sm text-white/90">
              当前漫画大小（局部）：{" "}
              <span className="font-medium text-white">
                {props.localScale != null ? Math.round(props.localScale * 100) : 100}%
              </span>
              <span className="ml-2 text-xs text-white/70">
                实际 {Math.round(props.effectiveScale * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={props.minScalePercent}
              max={props.maxScalePercent}
              step={5}
              value={Math.round((props.localScale ?? 1) * 100)}
              onChange={(e) => {
                const v = Number(e.currentTarget.value) / 100;
                props.onLocalScaleChange(v);
              }}
              className="mt-2 w-full"
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                className="h-8 rounded-md border border-white/20 bg-white/10 px-2 text-xs hover:bg-white/20"
                onClick={props.onLocalScaleReset}
              >
                重置局部（{props.defaultScalePercent}%）
              </button>
              <button
                type="button"
                className="h-8 rounded-md border border-white/20 bg-white/10 px-2 text-xs hover:bg-white/20"
                onClick={props.onLocalScaleFollow}
              >
                跟随全局
              </button>
            </div>
          </div>

          <div className="mt-4 hidden sm:block">
            <div className="text-sm text-white/90">
              滚动倍率（全局）：{" "}
              <span className="font-medium text-white">
                {props.wheelMultiplier.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={6}
              step={0.1}
              value={props.wheelMultiplier}
              onChange={(e) => props.onWheelMultiplierChange(Number(e.currentTarget.value))}
              className="mt-2 w-full"
            />
            <div className="mt-2 flex items-center gap-2 text-xs text-white/70">
              <div>1.0x</div>
              <div>6.0x</div>
            </div>
          </div>
          </details>
        </div>
      </div>
    </>
  );
}
