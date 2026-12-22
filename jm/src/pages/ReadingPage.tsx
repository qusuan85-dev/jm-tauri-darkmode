import {usePageLayout,useMargins} from "../reading/layout";
import {privateMode} from "../settings/privacy";
import { readStorage, writeStorage } from "../utils/storage";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Info, RefreshCw } from "lucide-react";
import type { Session } from "../auth/session";
import { getImgBase } from "../config/endpoints";
import Loading from "../components/Loading";
import { useToast } from "../components/Toast";
import { upsertReadProgress } from "../reading/progress";
import type { ReadProgress } from "../reading/progress";
import { formatChapterTitle, toNavigationId } from "../reading/navigation";
import type { ChapterNavItem } from "../reading/navigation";
import { createReadingAdapter } from "../sources/readingAdapter";
import type { ReadImage, ReadingAdapter } from "../sources/readingAdapter";
import {
  registerBackHandler,
  setImmersive,
  setKeepScreenOn,
  setVolumeKeyPaging,
} from "../platform/shell";
import { startReadingClock } from "../stats/readingClock";
import ReaderExtras from "../components/ReaderExtras";
import { finishChapter, shelfKey } from "../reading/library";
import ReadingPageMenu from "./ReadingPageMenu";
import ReadingPullContainer from "./ReadingPullContainer";
import {
  DEFAULT_READ_IMG_SCALE,
  getContinuousReading,
  getReadImageScale,
  getReadImmersive,
  getReadMaxConcurrency,
  getReadVolumeKeys,
  getReadWheelMultiplier,
  MAX_READ_IMG_SCALE,
  MIN_READ_IMG_SCALE,
  setContinuousReading,
  setReadWheelMultiplier,
  subscribeSettings,
} from "../settings/userSettings";

type LoadInfoStats = {
  done: number;
  inFlight: number;
  errors: number;
};

type ProcessedMap = Record<number, { url?: string; cached?: string; error?: string; retries?: number }>;

type Ref<T> = { current: T };

/**
 * Height of a page that has not been measured yet, used to size the virtual
 * list's placeholders. Vertical manga pages run about 1.4–1.6x their width, and
 * the reader column is `min(900px, viewport - page padding)` — a flat 1060px is
 * calibrated for desktop and overshot a phone page by roughly 2x, which made
 * fast scrolling jump whenever a placeholder got its real height.
 */
function estimatePageHeight(): number {
  const viewport = typeof window === "undefined" ? 412 : window.innerWidth;
  const padding = viewport >= 640 ? 48 : 32;
  const column = Math.max(240, Math.min(900, viewport - padding));
  return Math.round(column * 1.5);
}

type ReadingSchedulerProps = {
  aid: string;
  chapterId: string;
  adapter: ReadingAdapter;
  startPage?: number;
  currentPage: number;
  visibleStart: number;
  visibleEnd: number;
  images: ReadImage[];
  segmentNums: number[] | null;
  processedRef: Ref<ProcessedMap>;
  setProcessed: Dispatch<SetStateAction<ProcessedMap>>;
  objectUrlsByIndex: Ref<Map<number, string>>;
  readKeyRef: Ref<string>;
  genRef: Ref<number>;
  leavingRef: Ref<boolean>;
  maxConcurrencyRef: Ref<number>;
  requestToken: number;
  resetToken: number;
  onInflightChange: (pages: number[], count: number) => void;
};

const ReadingLoadInfo = memo(function ReadingLoadInfo(props: {
  imagesLength: number;
  imgBase: string;
  scrambleId: number | null;
  scrambleError: string;
  segmentReady: boolean;
  stats: LoadInfoStats | null;
  inflightPages: number[];
  errorCount: number;
  onRetryAllErrors: () => void;
}) {
  const [open, setOpen] = useState(false);
  const maxQueuedShow = 6;
  const inflightDisplay = props.inflightPages.slice(0, maxQueuedShow).map((p) => `p${p}`);
  const inflightTotal = props.stats?.inFlight ?? props.inflightPages.length;
  const inflightMore = Math.max(0, inflightTotal - inflightDisplay.length);
  const loadComplete = Boolean(
    props.stats &&
      props.imagesLength > 0 &&
      props.stats.done >= props.imagesLength &&
      props.stats.inFlight === 0 &&
      props.stats.errors === 0,
  );
  useEffect(() => {
    if (open && loadComplete) {
      setOpen(false);
    }
  }, [open, loadComplete]);
  if (loadComplete && !props.errorCount) return null;
  const infoTone = props.errorCount > 0 ? "text-red-200" : loadComplete ? "text-emerald-200" : "text-white";
  return (
    <div className="fixed right-[calc(var(--safe-area-right,0px)+1rem)] top-[calc(var(--safe-area-top,0px)+2.5rem)] z-40 flex flex-col items-end">
      <button
        type="button"
        className="glass-scrim inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs text-white"
        onClick={() => setOpen((v) => !v)}
      >
        <Info className={`h-3.5 w-3.5 ${infoTone}`} />
        {loadComplete ? "加载完成" : "载入信息"}
        {props.errorCount > 0 ? (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-red-500/90 px-2 py-0.5 text-[10px] font-semibold text-white">
            <AlertTriangle className="h-3 w-3" />
            {props.errorCount}
          </span>
        ) : null}
        <span className="ml-2 opacity-75">{open ? "收起" : "展开"}</span>
      </button>
      {open ? (
        <div className="glass mt-2 max-w-[85vw] rounded-xl p-3 text-xs text-zinc-700">
          <div>共 {props.imagesLength} 张（图片域名：{props.imgBase}）</div>
          {props.scrambleId != null ? <div>scramble_id：{props.scrambleId}</div> : null}
          {props.scrambleError ? <div>scramble获取失败：{props.scrambleError}</div> : null}
          <div>{props.segmentReady ? "已计算分割参数" : "计算分割参数中…"}</div>
          {props.segmentReady && props.stats ? (
            <div>
              已完成 {props.stats.done} · 处理中 {props.stats.inFlight} · 错误{" "}
              {props.stats.errors}
            </div>
          ) : null}
          {props.errorCount > 0 ? (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700 hover:bg-red-100"
              onClick={props.onRetryAllErrors}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重试全部错误
            </button>
          ) : null}
          {props.segmentReady && props.inflightPages.length ? (
            <div>
              处理中：【{inflightDisplay.join(",")}
              {inflightMore > 0 ? `…+${inflightMore}` : ""}】
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

const ReadingScheduler = memo(function ReadingScheduler(props: ReadingSchedulerProps) {
  const inFlight = useRef<Set<number>>(new Set());
  const pumpScheduled = useRef<number | null>(null);
  const pumpFnRef = useRef<(() => void) | null>(null);
  const imagesRef = useRef<ReadImage[]>(props.images);
  const segmentNumsRef = useRef<number[] | null>(props.segmentNums);
  const rampLimitRef = useRef(1);
  const additiveCounterRef = useRef(0);

  useEffect(() => {
    imagesRef.current = props.images;
  }, [props.images]);

  useEffect(() => {
    segmentNumsRef.current = props.segmentNums;
  }, [props.segmentNums]);

  const emitInflight = useCallback(() => {
    const total = imagesRef.current.length;
    const count = inFlight.current.size;
    if (total === 0 || count === 0) {
      props.onInflightChange([], count);
      return;
    }
    const pages: number[] = [];
    inFlight.current.forEach((idx) => {
      if (idx < 0 || idx >= total) return;
      pages.push(idx + 1);
    });
    pages.sort((a, b) => a - b);
    props.onInflightChange(pages, count);
  }, [props.onInflightChange]);

  const clearPump = useCallback(() => {
    if (pumpScheduled.current != null) {
      window.clearTimeout(pumpScheduled.current);
      pumpScheduled.current = null;
    }
  }, []);

  useEffect(() => {
    inFlight.current.clear();
    clearPump();
    imagesRef.current = [];
    segmentNumsRef.current = null;
    rampLimitRef.current = 1;
    additiveCounterRef.current = 0;
    emitInflight();
  }, [props.resetToken, clearPump, emitInflight]);

  useEffect(() => {
    emitInflight();
  }, [props.segmentNums, props.images.length, emitInflight]);

  useEffect(() => {
    return () => {
      clearPump();
      inFlight.current.clear();
    };
  }, [clearPump]);

  const schedulePump = useCallback(() => {
    if (props.leavingRef.current) return;
    if (pumpScheduled.current != null) return;
    pumpScheduled.current = window.setTimeout(() => {
      pumpScheduled.current = null;
      pumpFnRef.current?.();
    }, 0);
  }, [props.leavingRef]);

  const clampRampLimit = useCallback(() => {
    const configuredMax = Math.max(1, props.maxConcurrencyRef.current);
    if (rampLimitRef.current > configuredMax) {
      rampLimitRef.current = configuredMax;
    }
    if (rampLimitRef.current < 1) {
      rampLimitRef.current = 1;
    }
    return configuredMax;
  }, [props.maxConcurrencyRef]);

  const increaseRampLimit = useCallback(() => {
    const configuredMax = clampRampLimit();
    const prev = rampLimitRef.current;
    if (prev >= configuredMax) return false;
    const threshold = Math.min(configuredMax, 4);
    if (prev < threshold) {
      rampLimitRef.current = Math.min(configuredMax, Math.max(1, prev * 2));
      additiveCounterRef.current = 0;
      return rampLimitRef.current !== prev;
    }

    additiveCounterRef.current += 1;
    if (additiveCounterRef.current >= prev) {
      rampLimitRef.current = Math.min(configuredMax, prev + 1);
      additiveCounterRef.current = 0;
    }
    return rampLimitRef.current !== prev;
  }, [clampRampLimit]);

  const decreaseRampLimit = useCallback(() => {
    const configuredMax = clampRampLimit();
    const prev = rampLimitRef.current;
    rampLimitRef.current = Math.max(1, Math.min(configuredMax, Math.floor(prev / 2)));
    additiveCounterRef.current = 0;
    return rampLimitRef.current !== prev;
  }, [clampRampLimit]);

  const pump = useCallback(async () => {
    if (props.leavingRef.current) return;
    const configuredMax = clampRampLimit();
    const maxConcurrency = Math.max(1, Math.min(configuredMax, rampLimitRef.current));

    const currentSegs = segmentNumsRef.current;
    const currentImages = imagesRef.current;
    if (!currentSegs?.length || currentImages.length === 0) return;
    if (currentSegs.length !== currentImages.length) return;
    if (inFlight.current.size >= maxConcurrency) return;

    const total = currentImages.length;
    let page = props.currentPage;
    if (page <= 1 && (props.startPage ?? 1) > 1) {
      page = props.startPage ?? 1;
    }
    page = Math.min(total, Math.max(1, page));
    const cur = page - 1;

    const gen = props.genRef.current;
    const available = maxConcurrency - inFlight.current.size;
    const startNow: number[] = [];
    const visibleStart = Math.max(0, Math.min(total, props.visibleStart));
    const visibleEnd = Math.max(visibleStart, Math.min(total, props.visibleEnd));
    const consider = (idx: number) => {
      if (startNow.length >= available || startNow.includes(idx)) return;
      if (idx < 0 || idx >= total) return;
      const done = props.processedRef.current[idx];
      if (done?.url || done?.error) return;
      if (inFlight.current.has(idx)) return;
      startNow.push(idx);
    };
    consider(cur);
    for (let i = visibleStart; i < visibleEnd && startNow.length < available; i += 1) {
      consider(i);
    }
    for (let i = cur; i < total && startNow.length < available; i += 1) {
      consider(i);
    }
    for (let i = cur - 1; i >= 0 && startNow.length < available; i -= 1) {
      consider(i);
    }
    if (!startNow.length) return;

    for (const idx of startNow) inFlight.current.add(idx);
    emitInflight();
    for (const idx of startNow) {
      (async () => {
        let needBackoff = false;
        let shouldRampUp = false;
        try {
          if (props.leavingRef.current) return;
          const segs = segmentNumsRef.current;
          const imgs = imagesRef.current;
          const img = imgs[idx];
          if (!img) return;
          const num = Math.max(1, segs?.[idx] ?? 1);
          const { convertFileSrc } = await import("@tauri-apps/api/core");
          const fileOrUrl = await props.adapter.resolveImage({
            aid: props.aid,
            chapterId: props.chapterId,
            image: img,
            index: idx,
            num,
            readKey: props.readKeyRef.current,
          });
          if (props.leavingRef.current) return;
          if (gen !== props.genRef.current) return;
          const objectUrl = fileOrUrl.startsWith("http")
            ? fileOrUrl
            : convertFileSrc(fileOrUrl, "jmcache");
          const prevUrl = props.objectUrlsByIndex.current.get(idx);
          if (prevUrl?.startsWith("blob:")) URL.revokeObjectURL(prevUrl);
          props.objectUrlsByIndex.current.set(idx, objectUrl);
          const retries = props.processedRef.current[idx]?.retries;
          props.processedRef.current = {
            ...props.processedRef.current,
            [idx]: { url: objectUrl, cached:fileOrUrl, retries },
          };
          props.setProcessed((prev) => ({ ...prev, [idx]: { url: objectUrl, cached:fileOrUrl, retries } }));
          shouldRampUp = true;
        } catch (e) {
          if (gen !== props.genRef.current) return;
          const msg = e instanceof Error ? e.message : String(e);
          if (msg === "cancelled") return;
          needBackoff = true;
          const retries = props.processedRef.current[idx]?.retries ?? 0;
          props.processedRef.current = {
            ...props.processedRef.current,
            [idx]: { error: msg, retries },
          };
          props.setProcessed((prev) => ({ ...prev, [idx]: { error: msg, retries } }));
        } finally {
          inFlight.current.delete(idx);
          emitInflight();
          if (!props.leavingRef.current && gen === props.genRef.current) {
            if (needBackoff) {
              decreaseRampLimit();
            } else if (shouldRampUp) {
              increaseRampLimit();
            }
          }
          schedulePump();
        }
      })();
    }
  }, [
    clampRampLimit,
    decreaseRampLimit,
    emitInflight,
    increaseRampLimit,
    props.aid,
    props.currentPage,
    props.genRef,
    props.leavingRef,
    props.maxConcurrencyRef,
    props.objectUrlsByIndex,
    props.processedRef,
    props.readKeyRef,
    props.visibleEnd,
    props.visibleStart,
    props.setProcessed,
    props.startPage,
    schedulePump,
  ]);

  useEffect(() => {
    pumpFnRef.current = () => {
      void pump();
    };
  }, [pump]);

  useEffect(() => {
    schedulePump();
  }, [
    schedulePump,
    props.segmentNums,
    props.images.length,
    props.currentPage,
    props.startPage,
    props.requestToken,
  ]);

  return null;
});


type ChapterMeta = {
  chapterId: string;
  chapterSort?: string;
  chapterName: string;
};

type PageLayout={spread:boolean;trim:boolean;rtl:boolean};
type ReadingImageListProps = PageLayout & {
  aid: string;
  chapterId: string;
  readTitle?: string;
  coverUrl?: string;
  startPage?: number;
  images: ReadImage[];
  segmentNums: number[] | null;
  chapterMeta: ChapterMeta;
  effectiveScale: number;
  defaultItemHeight: number;
  itemGap: number;
  single: boolean;
  overscan: number;
  processed: ProcessedMap;
  inflightSet: Set<number>;
  pageIndexRef: Ref<number | null>;
  onRetry: (index: number) => void;
  onPageChange: (page: number) => void;
  onWindowChange: (start: number, end: number) => void;
  seekRef: Ref<((page: number) => void) | null> | null;
  onActivePage: (page: number, total: number) => void;
};

const ReadingImageList = memo(function ReadingImageList(props: ReadingImageListProps) {
  const {
    listRef,
    windowRange,
    currentPage,
    column,
    setItemBaseHeights,
    heightPrefix,
    totalHeight,
    isViewportActive,
  } = useReadingWindow({
    aid: props.aid,
    readTitle: props.readTitle,
    coverUrl: props.coverUrl,
    startPage: props.startPage,
    imagesLength: props.images.length,
    effectiveScale: props.effectiveScale,
    spread:props.spread,
    defaultItemHeight: props.defaultItemHeight,
    itemGap: props.itemGap,
    single: props.single,
    overscan: props.overscan,
    chapterMeta: props.chapterMeta,
    pageIndexRef: props.pageIndexRef,
    resetKey: props.chapterId,
  });

  useLayoutEffect(() => {
    const ref = props.seekRef;
    if (!ref) return;
    ref.current = (page) => {
      const el = listRef.current;
      if (!el || !props.images.length) return;
      const index = Math.max(0, Math.min(props.images.length - 1, page - 1));
      window.scrollTo(0, Math.ceil(el.getBoundingClientRect().top + window.scrollY + heightPrefix[index]));
    };
    return () => { ref.current = null; };
  }, [heightPrefix, listRef, props.images.length, props.seekRef]);

  // A resize can change the number of columns and then the column width in
  // separate renders. Anchor by logical page before the next scroll sample.
  const previousLayout = useRef({spread:props.spread,column,heightPrefix});
  useLayoutEffect(()=>{
    const prev=previousLayout.current;
    previousLayout.current={spread:props.spread,column,heightPrefix};
    if(!props.seekRef || !column || !prev.column || heightPrefix.length<2 ||
       prev.heightPrefix.length!==heightPrefix.length)return;
    const page=props.pageIndexRef.current ?? props.startPage ?? currentPage;
    const index=Math.min(Math.max(0,page-1),heightPrefix.length-2);
    if(prev.spread!==props.spread || column!==prev.column){
      if(index>0)props.seekRef.current?.(page);
      return;
    }
    // Measured ratios, trimming, zoom and spacing can also shift all earlier rows.
    const delta=heightPrefix[index]-prev.heightPrefix[index];
    if(delta && props.pageIndexRef.current)window.scrollBy(0,delta);
  },[props.spread,column,heightPrefix,props.seekRef,props.pageIndexRef,props.startPage,currentPage]);

  useEffect(() => {
    props.onPageChange(currentPage);
  }, [currentPage, props.onPageChange]);

  useEffect(() => {
    props.onWindowChange(windowRange.start, windowRange.end);
  }, [props.onWindowChange, windowRange.end, windowRange.start]);

  useEffect(() => {
    if (isViewportActive) props.onActivePage(currentPage, props.images.length);
  }, [currentPage, isViewportActive, props.images.length, props.onActivePage]);

  const handleMeasured = useCallback(
    (index: number, height: number) => {
      setItemBaseHeights((prev) => (prev[index] === height ? prev : { ...prev, [index]: height }));
    },
    [setItemBaseHeights],
  );


  return (
    <div className="flex flex-col">
      <div ref={listRef} data-spread={props.spread} style={props.spread?{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",columnGap:"4px",direction:props.rtl?"rtl":"ltr"}:undefined}>
        <div style={{ gridColumn:"1/-1",height: `${heightPrefix[windowRange.start] ?? 0}px` }} />
        {props.images.slice(windowRange.start, windowRange.end).map((img, offset) => {
          const idx = windowRange.start + offset;
          const done = props.processed[idx];
          const isQueued = !done?.url && !done?.error && !props.inflightSet.has(idx);
          const row=props.spread?idx-idx%2:idx;
          const height = heightPrefix[Math.min(props.images.length,row+(props.spread?2:1))] - heightPrefix[row] - props.itemGap;
          const num = props.segmentNums?.[idx] ?? 0;
          return (
            <div key={`${idx}-${img.url}`} data-reader-page={idx+1} data-cached={done?.cached} style={{ paddingBottom: `${props.itemGap}px` }}>
              <ProcessedImage
                src={img.url}
                num={num}
                alt={`p${idx + 1}`}
                index={idx}
                height={height}
                onRetry={props.onRetry}
                onMeasured={handleMeasured}
                trimPath={props.trim?done?.cached:undefined}
                processedUrl={props.processed[idx]?.url}
                error={props.processed[idx]?.error}
                retries={props.processed[idx]?.retries}
                isQueued={isQueued}
              />
            </div>
          );
        })}
        <div
          style={{
            gridColumn:"1/-1",
            height: `${Math.max(0, totalHeight - (heightPrefix[windowRange.end] ?? 0))}px`,
          }}
        />
      </div>
    </div>
  );
});

function isEditingKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}

function getLocalImageScaleKey(aid: string) {
  return `jm_read_image_scale_local_${aid}`;
}

function loadLocalImageScale(aid: string): number | null {
  if (!aid) return null;
  try {
    const raw = localStorage.getItem(getLocalImageScaleKey(aid));
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.min(MAX_READ_IMG_SCALE, Math.max(MIN_READ_IMG_SCALE, n));
  } catch {
    return null;
  }
}

function saveLocalImageScale(aid: string, v: number | null) {
  if (!aid) return;
  try {
    const key = getLocalImageScaleKey(aid);
    if (v == null) {
      localStorage.removeItem(key);
      return;
    }
    const n = Math.min(MAX_READ_IMG_SCALE, Math.max(MIN_READ_IMG_SCALE, v));
    localStorage.setItem(key, String(n));
  } catch {
    // ignore
  }
}

function makeReadKey(aid: string, chapterId: string) {
  const base = `${aid}-${chapterId}-${Date.now()}`;
  try {
    // webview should support crypto, but keep fallback.
    const rand = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2);
    return `${base}-${rand}`;
  } catch {
    return `${base}-${Math.random().toString(16).slice(2)}`;
  }
}

function ProcessedImage(props: {
  src: string;
  num: number;
  alt: string;
  index: number;
  height: number;
  onRetry: (index: number) => void;
  onMeasured: (index: number, height: number) => void;
  processedUrl?: string;
  trimPath?:string;
  error?: string;
  retries?: number;
  isQueued: boolean;
}) {
  const [left,top,right,bottom]=useMargins(props.trimPath);
  const [ratio,setRatio]=useState(0);
  const cropped=ratio*(1-top-bottom)/(1-left-right);
  useLayoutEffect(()=>{
    if(cropped)props.onMeasured(props.index,cropped);
  },[cropped,props.index,props.onMeasured]);
  const ref = useRef<HTMLDivElement | null>(null);
  const containerClass = props.error
    ? "relative w-full overflow-hidden rounded-md border border-zinc-200 bg-white"
    : "relative w-full overflow-hidden bg-white";
  const containerStyle = { height: `${props.height}px` };

  if (props.error) {
    const retryCount = props.retries ?? 0;
    const retryNote = `重试次数：${retryCount}`;
    return (
      <div ref={ref} className={containerClass} style={containerStyle}>
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-sm text-red-600">
          <div>图片加载失败：{props.error}</div>
          <div className="text-xs text-red-500">{retryNote}</div>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-xs text-red-600 hover:bg-red-50"
            onClick={() => props.onRetry(props.index)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!props.processedUrl) {
    return (
      <div
        ref={ref}
        className={containerClass}
        style={containerStyle}
      >
        <div className="flex h-full w-full items-center justify-between p-3 text-sm text-zinc-600">
          <div>图片处理中…</div>
          <div>{props.isQueued ? "队列中" : "等待进入首屏/可视区"}</div>
        </div>
      </div>
    );
  }

  return (
    // `pointer-events-none` on the image: Android pops its own "save image /
    // search image" sheet on a long press, and `draggable` only covers the
    // desktop drag (`-webkit-touch-callout` is ignored there). Taps still reach
    // the container that owns the menu toggle.
    <div ref={ref} className={containerClass} style={containerStyle}>
      <div className="absolute inset-x-0 top-1/2 mx-auto -translate-y-1/2 overflow-hidden" style={cropped?{width:Math.round(props.height/cropped),maxWidth:"100%",aspectRatio:String(1/cropped)}:{height:"100%"}}>
      <img
        style={ratio?{position:"absolute",maxWidth:"none",width:100/(1-left-right)+"%",height:100/(1-top-bottom)+"%",left:-100*left/(1-left-right)+"%",top:-100*top/(1-top-bottom)+"%"}:undefined}
        src={props.processedUrl}
        loading="lazy"
        decoding="async"
        className="pointer-events-none h-full w-full object-contain"
        alt={props.alt}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalWidth && img.naturalHeight) {
            setRatio(img.naturalHeight/img.naturalWidth);
          }
        }}
      />
      </div>
    </div>
  );
}

function useReadSettingsState(aid: string) {
  const wheelMultiplierRef = useRef<number>(getReadWheelMultiplier());
  const maxConcurrencyRef = useRef<number>(getReadMaxConcurrency());
  const [wheelMultiplier, setWheelMultiplier] = useState(() => getReadWheelMultiplier());
  const [globalScale, setGlobalScale] = useState(() => getReadImageScale());
  const [localScale, setLocalScale] = useState<number | null>(() => loadLocalImageScale(aid));
  const [continuousReading, setContinuousReadingState] = useState(() => getContinuousReading());

  const effectiveScale = useMemo(
    () => localScale ?? globalScale ?? DEFAULT_READ_IMG_SCALE,
    [globalScale, localScale],
  );

  const handleLocalScaleChange = useCallback(
    (v: number) => {
      setLocalScale(v);
      saveLocalImageScale(aid, v);
    },
    [aid],
  );

  const handleLocalScaleReset = useCallback(() => {
    setLocalScale(DEFAULT_READ_IMG_SCALE);
    saveLocalImageScale(aid, DEFAULT_READ_IMG_SCALE);
  }, [aid]);

  const handleLocalScaleFollow = useCallback(() => {
    setLocalScale(null);
    saveLocalImageScale(aid, null);
  }, [aid]);

  const handleWheelMultiplierChange = useCallback((v: number) => {
    setWheelMultiplier(v);
    setReadWheelMultiplier(v);
  }, []);

  const handleContinuousReadingChange = useCallback((enabled: boolean) => {
    setContinuousReadingState(enabled);
    setContinuousReading(enabled);
  }, []);

  useEffect(() => {
    wheelMultiplierRef.current = getReadWheelMultiplier();
    maxConcurrencyRef.current = getReadMaxConcurrency();
    return subscribeSettings(() => {
      wheelMultiplierRef.current = getReadWheelMultiplier();
      maxConcurrencyRef.current = getReadMaxConcurrency();
      setGlobalScale(getReadImageScale());
      setWheelMultiplier(getReadWheelMultiplier());
      setContinuousReadingState(getContinuousReading());
    });
  }, []);

  return {
    wheelMultiplierRef,
    maxConcurrencyRef,
    wheelMultiplier,
    localScale,
    setLocalScale,
    effectiveScale,
    handleLocalScaleChange,
    handleLocalScaleReset,
    handleLocalScaleFollow,
    handleWheelMultiplierChange,
    continuousReading,
    handleContinuousReadingChange,
  };
}

function useInflightTracker() {
  const [inflightPages, setInflightPages] = useState<number[]>([]);
  const [inflightCount, setInflightCount] = useState(0);

  const handleInflightChange = useCallback((pages: number[], count: number) => {
    setInflightCount((prev) => (prev === count ? prev : count));
    setInflightPages((prev) => {
      if (prev.length === pages.length && prev.every((v, i) => v === pages[i])) return prev;
      return pages;
    });
  }, []);

  const inflightSet = useMemo(() => {
    return new Set(inflightPages.map((p) => p - 1));
  }, [inflightPages]);

  const resetInflight = useCallback(() => {
    setInflightCount(0);
    setInflightPages([]);
  }, []);

  return { inflightPages, inflightCount, inflightSet, handleInflightChange, resetInflight };
}

function useLoadInfoStats(
  processed: ProcessedMap,
  inflightCount: number,
  segmentNums: number[] | null,
) {
  const processedStats = useMemo(() => {
    let done = 0;
    let errors = 0;
    for (const v of Object.values(processed)) {
      if (v.url) done += 1;
      if (v.error) errors += 1;
    }
    return { done, errors };
  }, [processed]);

  const loadInfoStats = useMemo<LoadInfoStats | null>(() => {
    if (!segmentNums) return null;
    return { done: processedStats.done, inFlight: inflightCount, errors: processedStats.errors };
  }, [inflightCount, processedStats, segmentNums]);

  return { loadInfoStats, errorCount: processedStats.errors };
}

function useChapterLoad(params: {
  aid: string;
  chapterId: string;
  adapter: ReadingAdapter;
  showToast: (payload: { ok: boolean; text: string }) => void;
}) {
  const [raw, setRaw] = useState<unknown>(null);
  const [images, setImages] = useState<ReadImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [scrambleId, setScrambleId] = useState<number | null>(null);
  const [scrambleError, setScrambleError] = useState<string>("");
  const [segmentNums, setSegmentNums] = useState<number[] | null>(null);
  const chapterLoadToken = useRef(0);

  // Everything source-specific — which images exist, their order, how each one
  // becomes renderable, and the offline replay — lives behind the adapter.
  const loadChapter = useCallback(async () => {
    const token = ++chapterLoadToken.current;
    setLoading(true);
    try {
      const result = await params.adapter.loadSegment({
        aid: params.aid,
        chapterId: params.chapterId,
      });
      if (token !== chapterLoadToken.current) return;
      setRaw(result.raw);
      setImages(result.images);
      setScrambleId(result.scrambleId);
      setSegmentNums(result.segmentNums);
    } catch (e) {
      if (token !== chapterLoadToken.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      params.showToast({ ok: false, text: `章节加载失败：${msg}` });
      setRaw(null);
      setImages([]);
      setScrambleId(null);
      setSegmentNums(null);
    } finally {
      if (token === chapterLoadToken.current) setLoading(false);
    }
  }, [params.adapter, params.aid, params.chapterId, params.showToast]);

  useEffect(() => {
    setRaw(null);
    setImages([]);
    setScrambleId(null);
    setScrambleError("");
    setSegmentNums(null);
  }, [params.chapterId]);

  useEffect(() => {
    void loadChapter();
  }, [loadChapter]);

  useEffect(() => {
    if (!images.length || scrambleId == null) return;
    if (segmentNums?.length === images.length) return;
    let cancelled = false;
    const run = async () => {
      try {
        const nums = await params.adapter.computeSegmentNums({
          aid: params.aid,
          chapterId: params.chapterId,
          scrambleId,
          images,
          raw,
        });
        if (cancelled) return;
        setSegmentNums(nums?.length === images.length ? nums : images.map(() => 1));
      } catch (e) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setScrambleError(msg);
        // The scheduler needs a full-length array before it starts, and seed 1
        // is a no-op for the backend, so a failed lookup still lets pages load.
        setSegmentNums(images.map(() => 1));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [images, params.adapter, params.aid, params.chapterId, raw, scrambleId, segmentNums]);

  return { chapter: raw, images, loading, scrambleId, scrambleError, segmentNums, loadChapter };
}

function useReadingWindow(params: {
  spread:boolean;
  aid: string;
  readTitle?: string;
  coverUrl?: string;
  startPage?: number;
  imagesLength: number;
  effectiveScale: number;
  defaultItemHeight: number;
  itemGap: number;
  single: boolean;
  overscan: number;
  chapterMeta: ChapterMeta;
  pageIndexRef: Ref<number | null>;
  resetKey: string;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(() => ({
    start: 0,
    end: 0,
  }));
  const [currentPage, setCurrentPage] = useState(1);
  const [isViewportActive, setIsViewportActive] = useState(false);
  const [column,setColumn]=useState(0);
  useLayoutEffect(()=>{
    const el=listRef.current;
    if(!el)return;
    const resize=()=>setColumn(params.spread?(el.clientWidth-4)/2:el.clientWidth);
    resize();
    const watcher=new ResizeObserver(resize);
    watcher.observe(el);
    return ()=>watcher.disconnect();
  },[params.spread]);
  const [itemBaseHeights, setItemBaseHeights] = useState<Record<number, number>>({});
  const savePageTimerRef = useRef<number | null>(null);
  /**
   * The progress write that is still waiting out the debounce window. Android
   * freezes timers once the WebView is backgrounded — and a kill runs no
   * cleanup at all — so the pending write is kept as a closure (`visibilitychange`,
   * `pagehide` and unmount flush it) instead of being dropped by `clearTimeout`.
   */
  const pendingPageWriteRef = useRef<(() => void) | null>(null);
  const initialScrollDoneRef = useRef(false);
  const viewportActiveRef = useRef(false);

  const heightPrefix = useMemo(() => {
    const prefix = new Array(params.imagesLength + 1);
    prefix[0] = 0;
    // Both pages of a spread share a scroll offset. Store aspect ratios
    // instead of pixels so rotation does not invalidate prior measurements.
    const width=column || params.defaultItemHeight/1.5/(params.spread?2:1);
    const stride=params.spread?2:1;
    const ratios=Object.values(itemBaseHeights);
    const fallback=ratios[ratios.length-1]||1.5;
    for(let i=0;i<params.imagesLength;i+=stride){
      let ratio=itemBaseHeights[i]??fallback;
      if(params.spread && i+1<params.imagesLength){
        ratio=Math.max(ratio,itemBaseHeights[i+1]??fallback);
        prefix[i+1]=prefix[i];
      }
      prefix[Math.min(i+stride,params.imagesLength)]=prefix[i]+Math.max(1,Math.round(width*ratio*params.effectiveScale))+params.itemGap;
    }
    return prefix;
  },[column,itemBaseHeights,params.defaultItemHeight,params.imagesLength,params.itemGap,params.effectiveScale,params.spread]);

  const totalHeight = heightPrefix[params.imagesLength] ?? 0;

  useEffect(() => {
    setItemBaseHeights({});
    setWindowRange({ start: 0, end: 0 });
    setCurrentPage(1);
    setIsViewportActive(false);
    viewportActiveRef.current = false;
    initialScrollDoneRef.current = false;
  }, [params.resetKey]);

  useEffect(() => {
    let raf = 0;
    const recompute = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const total = params.imagesLength;
        if (!total) {
          setWindowRange({ start: 0, end: 0 });
          return;
        }
        const el = listRef.current;
        if (!el) {
          setWindowRange({ start: 0, end: Math.min(total, params.overscan * 2) });
          return;
        }
        const rect = el.getBoundingClientRect();
        const listTop = rect.top + window.scrollY;
        const y = window.scrollY;
        const viewportH = window.innerHeight;
        const visibleTop = Math.max(0, y - listTop);
        const visibleBottom = visibleTop + viewportH;
        // A cached page may already have shrunk in the DOM while this frame
        // still holds its old estimated height. Only the actual box can own
        // the viewport; using the estimate can activate two chapters at once.
        const listBottom = listTop + rect.height;
        const viewportCenter = y + viewportH / 2;
        const active = params.single || (viewportCenter >= listTop && viewportCenter < listBottom);
        const becameActive = active && !viewportActiveRef.current;
        viewportActiveRef.current = active;
        setIsViewportActive((prev) => (prev === active ? prev : active));

        const findIndex = (offset: number) => {
          let lo = 0;
          let hi = total;
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (heightPrefix[mid + 1] <= offset) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          return Math.min(total - 1, Math.max(0, lo));
        };

        const startIdx = params.spread?2*Math.floor(findIndex(visibleTop)/2):findIndex(visibleTop);
        const endIdx = findIndex(visibleBottom);
        let start = Math.max(0, startIdx - params.overscan);
        let end = Math.min(total, endIdx + params.overscan + 1);
        if(params.spread){start-=start%2;end=Math.min(total,end+end%2)}
        if (end <= start) end = Math.min(total, start + 1);
        setWindowRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));

        const atEnd = y > 0 && y + viewportH >= listBottom - 1;
        // Prefer the next spread when the previous one only leaves a thin strip.
        const row = params.spread && heightPrefix[startIdx+2] - visibleTop < Math.min(70,viewportH*0.1)
          && startIdx+2<total ? startIdx+2 : startIdx;
        const nextPage = atEnd ? total : row + 1;
        if (active && (becameActive || nextPage !== params.pageIndexRef.current)) {
          params.pageIndexRef.current = nextPage;
          setCurrentPage(nextPage);
          if (savePageTimerRef.current) window.clearTimeout(savePageTimerRef.current);
          const entry: ReadProgress = {
            aid: params.aid,
            source: "jm",
            updatedAt: Date.now(),
            title: params.readTitle,
            coverUrl: params.coverUrl || undefined,
            chapterId: params.chapterMeta.chapterId,
            chapterSort: params.chapterMeta.chapterSort,
            chapterName: params.chapterMeta.chapterName,
            pageIndex: nextPage,
            pageCount: total,
          };
          pendingPageWriteRef.current = () => {
            // An adjacent segment may still have a debounced write queued.
            if (privateMode() || (!params.single && !viewportActiveRef.current)) return;
            try {
              upsertReadProgress(entry);
              void (async () => {
                try {
                  const { invoke } = await import("@tauri-apps/api/core");
                  await invoke("api_read_progress_upsert", { entry });
                } catch {
                  // ignore
                }
              })();
            } catch {
              // ignore
            }
          };
          savePageTimerRef.current = window.setTimeout(() => {
            savePageTimerRef.current = null;
            const write = pendingPageWriteRef.current;
            pendingPageWriteRef.current = null;
            write?.();
          }, 400);
        }
      });
    };

    recompute();
    window.addEventListener("scroll", recompute, { passive: true });
    window.addEventListener("resize", recompute);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", recompute);
      window.removeEventListener("resize", recompute);
    };
  }, [
    heightPrefix,
    params.aid,
    params.chapterMeta.chapterId,
    params.chapterMeta.chapterName,
    params.chapterMeta.chapterSort,
    params.coverUrl,
    params.imagesLength,
    params.overscan,
    params.spread,
    params.single,
    params.pageIndexRef,
    params.readTitle,
    totalHeight,
  ]);

  useEffect(() => {
    if (!params.startPage || params.startPage <= 1) return;
    if (initialScrollDoneRef.current) return;
    if (params.imagesLength === 0) return;
    const targetIndex = Math.min(params.imagesLength - 1, Math.max(0, params.startPage - 1));
    const offset = heightPrefix[targetIndex] ?? 0;
    const listTop = (listRef.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
    initialScrollDoneRef.current = true;
    window.scrollTo({ top: listTop + offset, behavior: "instant" as ScrollBehavior });
  }, [heightPrefix, params.imagesLength, params.startPage]);

  useEffect(() => {
    const flush = () => {
      if (savePageTimerRef.current) {
        window.clearTimeout(savePageTimerRef.current);
        savePageTimerRef.current = null;
      }
      const write = pendingPageWriteRef.current;
      pendingPageWriteRef.current = null;
      write?.();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      // Walking away is as final as a kill: write whatever is still pending.
      flush();
    };
  }, []);

  return {
    listRef,
    windowRange,
    currentPage,
    column,
    setItemBaseHeights,
    heightPrefix,
    totalHeight,
    isViewportActive,
  };
}

type ReadingSegmentActivity = {
  chapterId: string;
  chapterTitle: string;
  page: number;
  total: number;
};

const ReadingChapterSegment = memo(function ReadingChapterSegment(props: {
  session: Session;
  aid: string;
  adapter: ReadingAdapter;
  layout:PageLayout;
  chapterItem: ChapterNavItem;
  startPage?: number;
  readTitle: string;
  coverUrl: string;
  effectiveScale: number;
  active: boolean;
  showBoundary: boolean;
  gap: number;
  seekRef: Ref<((page: number) => void) | null>;
  maxConcurrencyRef: Ref<number>;
  showToast: (payload: { ok: boolean; text: string }) => void;
  onActivity: (activity: ReadingSegmentActivity) => void;
  onRegisterReload: (chapterId: string, reload: (() => Promise<void>) | null) => void;
  onRegisterReadKey: (chapterId: string, readKey: string | null) => void;
  sectionRef: (chapterId: string, node: HTMLElement | null) => void;
}) {
  const chapterId = toNavigationId(props.chapterItem.id);
  const chapterTitle = formatChapterTitle(props.chapterItem);
  const pageIndexRef = useRef<number | null>(null);
  const [processed, setProcessed] = useState<ProcessedMap>({});
  const processedRef = useRef(processed);
  const objectUrlsByIndex = useRef<Map<number, string>>(new Map());
  const readKeyRef = useRef(makeReadKey(props.aid, chapterId));
  const genRef = useRef(0);
  const leavingRef = useRef(false);
  const segmentConcurrencyRef = useRef(1);
  const { inflightPages, inflightCount, inflightSet, handleInflightChange, resetInflight } =
    useInflightTracker();
  const [pumpToken, setPumpToken] = useState(0);
  const [visibleWindow, setVisibleWindow] = useState({ start: 0, end: 0 });
  const [currentPage, setCurrentPage] = useState(1);

  segmentConcurrencyRef.current = props.active
    ? Math.max(1, props.maxConcurrencyRef.current)
    : 1;

  const chapterMeta = useMemo<ChapterMeta>(
    () => ({
      chapterId,
      chapterSort: props.chapterItem.sort != null ? String(props.chapterItem.sort) : undefined,
      chapterName: props.chapterItem.name ?? chapterTitle,
    }),
    [chapterId, chapterTitle, props.chapterItem.name, props.chapterItem.sort],
  );
  const { chapter, images, loading, scrambleId, scrambleError, segmentNums, loadChapter } =
    useChapterLoad({
      aid: props.aid,
      chapterId,
      adapter: props.adapter,
      showToast: props.showToast,
    });
  const { loadInfoStats, errorCount } = useLoadInfoStats(processed, inflightCount, segmentNums);

  useEffect(() => {
    if (props.active) setPumpToken((value) => value + 1);
  }, [props.active]);

  useEffect(() => {
    processedRef.current = processed;
  }, [processed]);

  useEffect(() => {
    props.onRegisterReload(chapterId, loadChapter);
    return () => props.onRegisterReload(chapterId, null);
  }, [chapterId, loadChapter, props.onRegisterReload]);

  useEffect(() => {
    const readKey = makeReadKey(props.aid, chapterId);
    readKeyRef.current = readKey;
    props.onRegisterReadKey(chapterId, readKey);
    leavingRef.current = false;
    return () => {
      props.onRegisterReadKey(chapterId, null);
      leavingRef.current = true;
      genRef.current += 1;
      resetInflight();
      for (const url of objectUrlsByIndex.current.values()) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      }
      objectUrlsByIndex.current.clear();
      void invoke("api_read_cancel", { readKey }).catch(() => {
        // ignore segment cancellation failures
      });
    };
  }, [chapterId, props.aid, props.onRegisterReadKey, resetInflight]);

  const handleWindowChange = useCallback((start: number, end: number) => {
    setVisibleWindow((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end },
    );
  }, []);

  const onRetry = useCallback((index: number) => {
    setProcessed((prev) => {
      const current = prev[index] ?? {};
      return {
        ...prev,
        [index]: { ...current, error: undefined, retries: (current.retries ?? 0) + 1 },
      };
    });
    setPumpToken((value) => value + 1);
  }, []);

  const handleRetryAllErrors = useCallback(() => {
    if (errorCount === 0) return;
    setProcessed((prev) => {
      let changed = false;
      const next: ProcessedMap = { ...prev };
      for (const [key, value] of Object.entries(prev)) {
        if (!value?.error) continue;
        next[Number(key)] = {
          ...value,
          error: undefined,
          retries: (value.retries ?? 0) + 1,
        };
        changed = true;
      }
      return changed ? next : prev;
    });
    setPumpToken((value) => value + 1);
  }, [errorCount]);

  const handleActivePage = useCallback(
    (page: number, total: number) => {
      props.onActivity({ chapterId, chapterTitle, page, total });
    },
    [chapterId, chapterTitle, props.onActivity],
  );

  return (
    <section
      ref={(node) => props.sectionRef(chapterId, node)}
      data-reading-chapter={chapterId}
      data-reading-active={props.active ? "true" : "false"}
      className="relative scroll-mt-4"
    >
      {props.showBoundary ? (
        <div className="pointer-events-none sticky top-[calc(var(--safe-area-top,0px)+0.5rem)] z-20 mb-2 flex justify-center">
          <div className="rounded-pill bg-black/60 px-3 py-1 text-[11px] text-white shadow backdrop-blur">
            {chapterTitle}
          </div>
        </div>
      ) : null}

      <ReadingScheduler
        aid={props.aid}
        chapterId={chapterId}
        adapter={props.adapter}
        startPage={props.startPage}
        currentPage={currentPage}
        visibleStart={visibleWindow.start}
        visibleEnd={visibleWindow.end}
        images={images}
        segmentNums={segmentNums}
        processedRef={processedRef}
        setProcessed={setProcessed}
        objectUrlsByIndex={objectUrlsByIndex}
        readKeyRef={readKeyRef}
        genRef={genRef}
        leavingRef={leavingRef}
        maxConcurrencyRef={segmentConcurrencyRef}
        requestToken={pumpToken}
        resetToken={0}
        onInflightChange={handleInflightChange}
      />

      {loading ? (
        <div className="rounded-lg bg-white p-3 text-sm text-zinc-600">
          <Loading />
        </div>
      ) : null}

      {!loading && chapter && images.length === 0 ? (
        <div className="rounded-lg bg-white p-3 text-sm text-zinc-600">
          没有图片数据（chapter.images 为空）
        </div>
      ) : null}

      {props.active && !loading && chapter && images.length ? (
        <ReadingLoadInfo
          imagesLength={images.length}
          imgBase={getImgBase()}
          scrambleId={scrambleId}
          scrambleError={scrambleError}
          segmentReady={Boolean(segmentNums)}
          stats={loadInfoStats}
          inflightPages={inflightPages}
          errorCount={errorCount}
          onRetryAllErrors={handleRetryAllErrors}
        />
      ) : null}

      <ReadingImageList
        {...props.layout}
        aid={props.aid}
        chapterId={chapterId}
        readTitle={props.readTitle}
        coverUrl={props.coverUrl}
        startPage={props.startPage}
        images={images}
        segmentNums={segmentNums}
        chapterMeta={chapterMeta}
        effectiveScale={props.effectiveScale}
        defaultItemHeight={estimatePageHeight()}
        single={!props.showBoundary}
        itemGap={props.gap}
        seekRef={props.active ? props.seekRef : null}
        overscan={props.active ? 8 : 3}
        processed={processed}
        inflightSet={inflightSet}
        pageIndexRef={pageIndexRef}
        onRetry={onRetry}
        onPageChange={setCurrentPage}
        onWindowChange={handleWindowChange}
        onActivePage={handleActivePage}
      />
    </section>
  );
});

export default function ReadingPage(props: {
  session: Session;
  aid: string;
  chapterId: string;
  chapterTitle: string;
  chapters: ChapterNavItem[];
  startPage?: number;
  backLabel?: string;
  /** Pre-built adapter; when omitted the JM one is created. */
  adapter?: ReadingAdapter;
  onBack: () => void;
  onGoHome: () => void;
  onOpenChapter: (chapterId: string, chapterTitle: string, page?: number) => void;
}) {
  const {
    wheelMultiplierRef,
    maxConcurrencyRef,
    wheelMultiplier,
    localScale,
    setLocalScale,
    effectiveScale,
    handleLocalScaleChange,
    handleLocalScaleReset,
    handleLocalScaleFollow,
    handleWheelMultiplierChange,
    continuousReading,
    handleContinuousReadingChange,
  } = useReadSettingsState(props.aid);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const leavingRef = useRef(false);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const reloadRefs = useRef(new Map<string, () => Promise<void>>());
  const readKeysRef = useRef(new Map<string, string>());
  const pendingAnchorRef = useRef<{ chapterId: string; top: number } | null>(null);
  const pendingScrollChapterRef = useRef<string | null>(null);
  const [brightness, setBrightness] = useState(() => Math.max(25, Math.min(100, Number(readStorage("jm_reader_light")) || 100)));
  const [gap, setGap] = useState(() => {
    const value = Number(readStorage("jm_reader_gap"));
    return [4, 8, 16, 24].includes(value) ? value : 0;
  });
  const layout=usePageLayout();
  const [rtl, setRtl] = useState(() => readStorage("jm_reader_rtl") === "1");
  const seekRef = useRef<((page: number) => void) | null>(null);
  useEffect(() => {
    writeStorage("jm_reader_light", String(brightness));
    writeStorage("jm_reader_gap", String(gap));
    writeStorage("jm_reader_rtl", rtl ? "1" : "0");
  }, [brightness, gap, rtl]);
  const [headerVisible, setHeaderVisible] = useState(false);
  const [volumeKeys, setVolumeKeys] = useState(() => getReadVolumeKeys());
  const [immersive, setImmersiveState] = useState(() => getReadImmersive());
  const [albumMeta, setAlbumMeta] = useState<{ title: string; author: string } | null>(null);
  const { showToast } = useToast();

  // One adapter drives every segment in this reader, so nothing else about the
  // scrolling or preloading machinery depends on it.
  const adapter = useMemo(
    () => props.adapter ?? createReadingAdapter({ cookies: props.session.cookies }),
    [props.adapter, props.session.cookies],
  );

  const sortedChapters = useMemo(() => {
    const seen = new Set<string>();
    const list = (Array.isArray(props.chapters) ? props.chapters : [])
      .filter((chapter) => {
        const id = toNavigationId(chapter.id);
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0));
    if (!seen.has(props.chapterId)) {
      list.push({ id: props.chapterId, sort: list.length + 1, name: props.chapterTitle });
    }
    return list;
  }, [props.chapterId, props.chapterTitle, props.chapters]);

  const chapterSignature = useMemo(
    () => sortedChapters.map((chapter) => toNavigationId(chapter.id)).join("\u0000"),
    [sortedChapters],
  );
  const routeChapterIndex = useMemo(
    () =>
      Math.max(
        0,
        sortedChapters.findIndex((chapter) => toNavigationId(chapter.id) === props.chapterId),
      ),
    [props.chapterId, sortedChapters],
  );
  const initialSegmentIndices = useMemo(() => {
    if (!continuousReading || routeChapterIndex >= sortedChapters.length - 1) {
      return [routeChapterIndex];
    }
    return [routeChapterIndex, routeChapterIndex + 1];
  }, [continuousReading, routeChapterIndex, sortedChapters.length]);
  const [segmentIndices, setSegmentIndices] = useState<number[]>(initialSegmentIndices);
  const segmentIndicesRef = useRef(segmentIndices);
  const [activeActivity, setActiveActivity] = useState<ReadingSegmentActivity>({
    chapterId: props.chapterId,
    chapterTitle: props.chapterTitle,
    page: 1,
    total: 0,
  });

  const chapterWindow = useCallback(
    (centerIndex: number) => {
      const start = Math.max(0, centerIndex - 1);
      const end = Math.min(sortedChapters.length - 1, centerIndex + 1);
      const next: number[] = [];
      for (let index = start; index <= end; index += 1) next.push(index);
      return next;
    },
    [sortedChapters.length],
  );

  const commitSegmentIndices = useCallback((next: number[], anchorChapterId?: string) => {
    const prev = segmentIndicesRef.current;
    if (prev.length === next.length && prev.every((value, index) => value === next[index])) return;
    if (anchorChapterId) {
      const node = sectionRefs.current.get(anchorChapterId);
      if (node) {
        pendingAnchorRef.current = {
          chapterId: anchorChapterId,
          top: node.getBoundingClientRect().top,
        };
      }
    }
    segmentIndicesRef.current = next;
    setSegmentIndices(next);
  }, []);

  useLayoutEffect(() => {
    const scrollChapter = pendingScrollChapterRef.current;
    if (scrollChapter) {
      const node = sectionRefs.current.get(scrollChapter);
      if (node) {
        pendingScrollChapterRef.current = null;
        pendingAnchorRef.current = null;
        node.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }

    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const node = sectionRefs.current.get(anchor.chapterId);
    if (!node) return;
    const delta = node.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, left: 0, behavior: "auto" });
  }, [segmentIndices]);

  // The previous chapter can be inserted before its image heights are known.
  // Compensate only for growth above the active chapter, never for user scroll.
  useLayoutEffect(() => {
    if (!continuousReading) return;
    const current = sectionRefs.current.get(activeActivity.chapterId);
    if (!current) return;
    const before = [...sectionRefs.current.values()].filter((el) =>
      Boolean(el.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (!before.length) return;
    const height = () => before.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
    let last = height();
    const compensate = () => {
      const next = height();
      if (Math.abs(next - last) >= 1) {
        window.scrollBy(0, next - last);
        last = next;
      }
    };
    // A newly inserted segment can expand before the next animation frame.
    // Restore the anchor before viewport sampling attributes the page to it.
    const mutations = new MutationObserver(compensate);
    const observer = new ResizeObserver(compensate);
    before.forEach((el) => {
      mutations.observe(el, {childList:true, subtree:true, attributes:true, attributeFilter:["style"]});
      observer.observe(el);
    });
    return () => { mutations.disconnect(); observer.disconnect(); };
  }, [activeActivity.chapterId, continuousReading, segmentIndices]);

  const routeKey = props.aid + "\u0000" + props.chapterId + "\u0000" + chapterSignature;
  const previousRouteKeyRef = useRef(routeKey);
  useEffect(() => {
    if (previousRouteKeyRef.current === routeKey) return;
    previousRouteKeyRef.current = routeKey;
    leavingRef.current = false;
    const next =
      continuousReading && routeChapterIndex < sortedChapters.length - 1
        ? [routeChapterIndex, routeChapterIndex + 1]
        : [routeChapterIndex];
    pendingAnchorRef.current = null;
    pendingScrollChapterRef.current = null;
    segmentIndicesRef.current = next;
    setSegmentIndices(next);
    setActiveActivity({
      chapterId: props.chapterId,
      chapterTitle: props.chapterTitle,
      page: 1,
      total: 0,
    });
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [
    continuousReading,
    props.chapterId,
    props.chapterTitle,
    routeChapterIndex,
    routeKey,
    sortedChapters.length,
  ]);

  const previousContinuousReadingRef = useRef(continuousReading);
  useEffect(() => {
    if (previousContinuousReadingRef.current === continuousReading) return;
    previousContinuousReadingRef.current = continuousReading;
    const activeIndex = sortedChapters.findIndex(
      (chapter) => toNavigationId(chapter.id) === activeActivity.chapterId,
    );
    if (activeIndex < 0) return;
    commitSegmentIndices(
      continuousReading ? chapterWindow(activeIndex) : [activeIndex],
      activeActivity.chapterId,
    );
  }, [
    activeActivity.chapterId,
    chapterWindow,
    commitSegmentIndices,
    continuousReading,
    sortedChapters,
  ]);

  useEffect(() => {
    setLocalScale(loadLocalImageScale(props.aid));
  }, [props.aid, setLocalScale]);

  const handleSectionRef = useCallback((chapterId: string, node: HTMLElement | null) => {
    if (node) sectionRefs.current.set(chapterId, node);
    else sectionRefs.current.delete(chapterId);
  }, []);

  const handleRegisterReload = useCallback(
    (chapterId: string, reload: (() => Promise<void>) | null) => {
      if (reload) reloadRefs.current.set(chapterId, reload);
      else reloadRefs.current.delete(chapterId);
    },
    [],
  );

  const handleRegisterReadKey = useCallback((chapterId: string, readKey: string | null) => {
    if (readKey) readKeysRef.current.set(chapterId, readKey);
    else readKeysRef.current.delete(chapterId);
  }, []);

  const cancelRegisteredReads = useCallback(() => {
    const readKeys = [...readKeysRef.current.values()];
    readKeysRef.current.clear();
    for (const readKey of readKeys) {
      void invoke("api_read_cancel", { readKey }).catch(() => {
        // ignore segment cancellation failures
      });
    }
  }, []);

  const handleSegmentActivity = useCallback(
    (activity: ReadingSegmentActivity) => {
      setActiveActivity((prev) =>
        prev.chapterId === activity.chapterId &&
        prev.chapterTitle === activity.chapterTitle &&
        prev.page === activity.page &&
        prev.total === activity.total
          ? prev
          : activity,
      );
      if (!continuousReading) return;
      const activeIndex = sortedChapters.findIndex(
        (chapter) => toNavigationId(chapter.id) === activity.chapterId,
      );
      if (activeIndex >= 0) {
        commitSegmentIndices(chapterWindow(activeIndex), activity.chapterId);
      }
    },
    [chapterWindow, commitSegmentIndices, continuousReading, sortedChapters],
  );

  const activeChapterIndex = useMemo(
    () =>
      sortedChapters.findIndex(
        (chapter) => toNavigationId(chapter.id) === activeActivity.chapterId,
      ),
    [activeActivity.chapterId, sortedChapters],
  );
  const previousChapter =
    activeChapterIndex > 0 ? sortedChapters[activeChapterIndex - 1] : null;
  const nextChapter =
    activeChapterIndex >= 0 && activeChapterIndex < sortedChapters.length - 1
      ? sortedChapters[activeChapterIndex + 1]
      : null;

  const handleOpenChapter = useCallback(
    (chapterId: string, chapterTitle: string, feedbackText?: string) => {
      const targetIndex = sortedChapters.findIndex(
        (chapter) => toNavigationId(chapter.id) === chapterId,
      );
      if (targetIndex < 0 || !continuousReading) {
        showToast({
          ok: true,
          text: feedbackText ?? "正在切换到 " + chapterTitle,
          durationMs: 1200,
        });
        props.onOpenChapter(chapterId, chapterTitle);
        return;
      }

      showToast({
        ok: true,
        text: feedbackText ?? "正在滚动到 " + chapterTitle,
        durationMs: 1200,
      });
      const node = sectionRefs.current.get(chapterId);
      if (node) {
        node.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      pendingScrollChapterRef.current = chapterId;
      commitSegmentIndices(chapterWindow(targetIndex));
    },
    [
      chapterWindow,
      commitSegmentIndices,
      continuousReading,
      props.onOpenChapter,
      showToast,
      sortedChapters,
    ],
  );

  const rootAid = props.aid;
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!rootAid) {
        if (!cancelled) setAlbumMeta(null);
        return;
      }
      try {
        const meta = await adapter.loadAlbumMeta({ aid: rootAid });
        if (cancelled) return;
        setAlbumMeta(meta);
      } catch {
        if (!cancelled) setAlbumMeta(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adapter, rootAid]);

  const localFavTitle = useMemo(
    () => albumMeta?.title || "AID " + rootAid,
    [albumMeta?.title, rootAid],
  );
  const coverUrl = useMemo(() => adapter.coverUrl(rootAid), [adapter, rootAid]);

  const bookmarkJump = useRef<{chapterId:string;page:number}|null>(null);
  useEffect(()=>{
    const jump=bookmarkJump.current;
    if (jump && activeActivity.chapterId===jump.chapterId && activeActivity.total && seekRef.current) {
      bookmarkJump.current=null;
      seekRef.current(jump.page);
    }
  },[activeActivity]);
  const libraryKey = shelfKey(props.session);
  useEffect(() => {
    if (!privateMode() && activeActivity.total > 0 && activeActivity.page === activeActivity.total) {
      finishChapter(libraryKey, {aid:rootAid,title:localFavTitle}, activeActivity.chapterId, sortedChapters);
    }
  }, [libraryKey, rootAid, localFavTitle, activeActivity, sortedChapters]);

  const handleGoHome = useCallback(() => {
    leavingRef.current = true;
    cancelRegisteredReads();
    props.onGoHome();
  }, [cancelRegisteredReads, props.onGoHome]);

  const handleBack = useCallback(() => {
    leavingRef.current = true;
    cancelRegisteredReads();
    props.onBack();
  }, [cancelRegisteredReads, props.onBack]);

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (leavingRef.current || event.ctrlKey || event.metaKey || event.shiftKey) return;
      let deltaPx = event.deltaY;
      if (event.deltaMode === 1) deltaPx *= 16;
      else if (event.deltaMode === 2) deltaPx *= window.innerHeight;
      if (event.deltaMode !== 1 && Math.abs(deltaPx) < 60) return;
      event.preventDefault();
      window.scrollBy({
        top: deltaPx * wheelMultiplierRef.current,
        left: 0,
        behavior: "auto",
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [wheelMultiplierRef]);

  const triggerMenu = useCallback(() => setHeaderVisible((visible) => !visible), []);


  /**
   * Immersive reader: hide the system bars and keep the panel lit while a
   * chapter is open. Hiding them also collapses the insets the edge-to-edge
   * plugin reports, so the safe-area padding above disappears with them. The
   * bars come back on the way out, and an edge swipe reveals them transiently.
   */
  useEffect(() => {
    setKeepScreenOn(true);
    return () => setKeepScreenOn(false);
  }, []);

  useEffect(() => {
    if (!immersive) return;
    setImmersive(true);
    return () => setImmersive(false);
  }, [immersive]);

  /**
   * 阅读统计的心跳。换章节时先停旧表再开新表（`markOpened` 会把新章节记进当天
   * 的去重表）；离开阅读页时 `stop()` 会把最后一段补记掉。计时器只在前台走，
   * 具体取舍见 src/stats/readingClock.ts。
   */
  useEffect(() => {
    if(privateMode()) return;
    const clock = startReadingClock(props.aid, activeActivity.chapterId);
    return () => clock.stop();
  }, [props.aid, activeActivity.chapterId]);

  /**
   * Android back, asked before the WebView history is touched: an open menu
   * answers the gesture itself, so back closes the menu instead of leaving the
   * chapter (and, on Android 15+, instead of leaving the app).
   */
  useEffect(() => {
    if (!headerVisible) return;
    return registerBackHandler(() => {
      setHeaderVisible(false);
      return true;
    });
  }, [headerVisible]);

  /** Volume rocker as a page turn — opt-in, see 设置 · 阅读. */
  useEffect(
    () =>
      subscribeSettings(() => {
        setVolumeKeys(getReadVolumeKeys());
        setImmersiveState(getReadImmersive());
      }),
    [],
  );

  useEffect(() => {
    if (!volumeKeys) {
      setVolumeKeyPaging(null);
      return;
    }
    setVolumeKeyPaging((delta) => {
      if (leavingRef.current) return;
      const step = Math.max(240, Math.round(window.innerHeight * 0.86));
      window.scrollBy({ top: delta * step, left: 0, behavior: "smooth" });
    });
    return () => setVolumeKeyPaging(null);
  }, [volumeKeys]);

  /**
   * Layout effect on purpose: the listener has to be live before the reader is
   * ever painted, otherwise a key pressed in the frame right after the chapter
   * container appears — exactly what a hard-pressed shortcut (or a fast phone
   * client, or a slow first paint) produces — falls on the floor and the menu
   * never opens.
   */
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[data-reader-tools][open]") || event.defaultPrevented || event.isComposing || isEditingKeyTarget(event.target)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        triggerMenu();
        return;
      }
      if (
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        window.matchMedia("(min-width: 768px)").matches
      ) {
        event.preventDefault();
        const target = event.key === "ArrowLeft" ? previousChapter : nextChapter;
        if (target) {
          const title = formatChapterTitle(target);
          handleOpenChapter(
            toNavigationId(target.id),
            title,
            "正在切换到" + (event.key === "ArrowLeft" ? "上一话 " : "下一话 ") + title,
          );
        }
        return;
      }
      if (
        event.key === "Backspace" &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        handleBack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleBack, handleOpenChapter, nextChapter, previousChapter, triggerMenu]);

  const handleRefresh = useCallback(async () => {
    const reload = reloadRefs.current.get(activeActivity.chapterId);
    if (reload) await reload();
  }, [activeActivity.chapterId]);

  return (
    <ReadingPullContainer
      rootRef={rootRef}
      className="safe-area-top safe-area-bottom select-none relative [overflow-anchor:none] min-h-screen bg-zinc-100 p-4 text-zinc-900 sm:p-6"
      loading={false}
      onRefresh={handleRefresh}
      canPullUp={Boolean(nextChapter)}
      onPullUp={() => {
        if (nextChapter) {
          handleOpenChapter(toNavigationId(nextChapter.id), formatChapterTitle(nextChapter));
        }
      }}
      resetKey={props.chapterId + "-" + (continuousReading ? "continuous" : "single")}
      onRootClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, select, textarea")) return;
        const x = (event as unknown as MouseEvent).clientX;
        const y = (event as unknown as MouseEvent).clientY;
        const inCenter =
          x > window.innerWidth * 0.22 &&
          x < window.innerWidth * 0.78 &&
          y > window.innerHeight * 0.2 &&
          y < window.innerHeight * 0.85;
        if (headerVisible || inCenter) {
          triggerMenu();
        } else if (x <= window.innerWidth * 0.22 || x >= window.innerWidth * 0.78) {
          const forward = (x > window.innerWidth / 2) !== rtl;
          const step = Math.round(window.innerHeight * 0.86);
          const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          window.scrollBy({ top: forward ? step : -step, behavior: reduced ? "instant" : "smooth" });
        }
      }}
    >
      <div className={"mx-auto flex w-full min-w-0 flex-col gap-4 "+(layout.spread?"max-w-[1440px]":"max-w-[900px]")}>
        {brightness < 100 && <div data-reader-dimmer className="pointer-events-none fixed inset-0 z-30 bg-black" style={{ opacity: 1 - brightness / 100 }} />}
        <ReadingPageMenu layout={layout}
          extras={<ReaderExtras key={rootAid} storageKey={libraryKey+":marks:"+rootAid}
            current={activeActivity} chapters={sortedChapters} visible={headerVisible}
            close={()=>setHeaderVisible(false)}
            jump={m=>{
              if(m.chapterId===activeActivity.chapterId) seekRef.current?.(m.page);
              else if (continuousReading && sortedChapters.some(c=>String(c.id)===m.chapterId)){
                bookmarkJump.current=m;
                const section=sectionRefs.current.get(m.chapterId);
                if(section) section.scrollIntoView({behavior:"instant",block:"start"});
                else handleOpenChapter(m.chapterId,m.chapterTitle);
              } else props.onOpenChapter(m.chapterId,m.chapterTitle,m.page);
            }}/>}
          page={activeActivity.page}
          total={activeActivity.total}
          onSeek={(page) => seekRef.current?.(page)}
          brightness={brightness}
          setBrightness={setBrightness}
          gap={gap}
          setGap={setGap}
          rtl={rtl}
          setRtl={setRtl}
          visible={headerVisible}
          chapterTitle={activeActivity.chapterTitle}
          chapters={sortedChapters}
          chapterId={activeActivity.chapterId}
          onOpenChapter={(id, title) => {
            setHeaderVisible(false);
            handleOpenChapter(id, title);
          }}
          onGoHome={handleGoHome}
          onBack={handleBack}
          backLabel={props.backLabel}
          onClose={() => setHeaderVisible(false)}
          localScale={localScale}
          effectiveScale={effectiveScale}
          minScalePercent={Math.round(MIN_READ_IMG_SCALE * 100)}
          maxScalePercent={Math.round(MAX_READ_IMG_SCALE * 100)}
          defaultScalePercent={Math.round(DEFAULT_READ_IMG_SCALE * 100)}
          onLocalScaleChange={handleLocalScaleChange}
          onLocalScaleReset={handleLocalScaleReset}
          onLocalScaleFollow={handleLocalScaleFollow}
          wheelMultiplier={wheelMultiplier}
          onWheelMultiplierChange={handleWheelMultiplierChange}
          continuousReading={continuousReading}
          onContinuousReadingChange={handleContinuousReadingChange}
        />

        {segmentIndices.map((chapterIndex) => {
          const chapterItem = sortedChapters[chapterIndex];
          if (!chapterItem) return null;
          const chapterId = toNavigationId(chapterItem.id);
          return (
            <ReadingChapterSegment
              layout={{spread:layout.spread,trim:layout.trim,rtl}}
              key={chapterId}
              session={props.session}
              aid={props.aid}
              adapter={adapter}
              chapterItem={chapterItem}
              startPage={chapterId === props.chapterId ? props.startPage : undefined}
              readTitle={localFavTitle}
              coverUrl={coverUrl}
              effectiveScale={effectiveScale}
              active={chapterId === activeActivity.chapterId}
              gap={gap}
              seekRef={seekRef}
              showBoundary={continuousReading}
              maxConcurrencyRef={maxConcurrencyRef}
              showToast={showToast}
              onActivity={handleSegmentActivity}
              onRegisterReload={handleRegisterReload}
              onRegisterReadKey={handleRegisterReadKey}
              sectionRef={handleSectionRef}
            />
          );
        })}

        {!headerVisible && activeActivity.total > 0 ? (
          <div className="glass-scrim fixed bottom-[calc(var(--safe-area-bottom,0px)+1.5rem)] right-[calc(var(--safe-area-right,0px)+1rem)] z-30 rounded-full px-3 py-1 text-xs tabular-nums text-white">
            {activeActivity.page}/{activeActivity.total}
          </div>
        ) : null}
      </div>
    </ReadingPullContainer>
  );
}
