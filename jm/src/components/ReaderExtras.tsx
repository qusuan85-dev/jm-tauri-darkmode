import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bookmark, ChevronsDown, Download, Pause, Play, Timer, Trash2, X, ZoomIn } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { registerBackHandler } from "../platform/shell";
import { resolveDefaultDir } from "../settings/exportDir";
import { readJsonStorage, writeJsonStorage } from "../utils/storage";
import { formatChapterTitle, type ChapterNavItem } from "../reading/navigation";

type Page = { chapterId: string; chapterTitle: string; page: number };
type Mark = Page & { note: string };
type Picture = Page & { src: string; cached: string };
type Panel = "书签" | "自动滚动" | "休息提醒" | "图片" | "放大查看" | "休息一下";
const button = "flex min-h-11 items-center justify-center gap-1 rounded-xl bg-white/10 px-2 text-xs";
const primary =
  "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold";
function same(a: Page, b: Page) {
  return a.chapterId === b.chapterId && a.page === b.page;
}

export default function ReaderExtras(props: {
  storageKey: string;
  current: Page;
  chapters: ChapterNavItem[];
  visible: boolean;
  close: () => void;
  jump: (page: Page) => void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [speed, setSpeed] = useState(() => readJsonStorage<number>("jm_scroll_speed") || 1);
  const [running, setRunning] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [marks, setMarks] = useState<Mark[]>(() => readJsonStorage<Mark[]>(props.storageKey) || []);
  const [note, setNote] = useState("");
  const [picture, setPicture] = useState<Picture | null>(null);
  const [message, setMessage] = useState("");
  const [zoom, setZoom] = useState(2);
  const dialog = useRef<HTMLDialogElement>(null);
  const target = picture || props.current;
  const marked = marks.find((m) => same(m, target));
  const clock = Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0");

  useEffect(() => {
    if (!panel) return;
    const el = dialog.current!;
    el.showModal();
    const off = registerBackHandler(() => {
      setPanel(null);
      return true;
    });
    return () => {
      off();
      el.close();
    };
  }, [panel]);
  useEffect(() => {
    if (!panel) {
      setPicture(null);
      setMessage("");
    }
  }, [panel]);
  useEffect(() => {
    if (props.visible || panel) setRunning(false);
  }, [props.visible, panel]);
  useEffect(() => {
    if (!remaining) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (remaining === 1) setPanel("休息一下");
      setRemaining((n) => n - 1);
    }, 1000);
    return () => clearInterval(id);
  }, [remaining]);
  useEffect(() => {
    if (!running) return;
    let frame = 0,
      last = performance.now(),
      carry = 0;
    const stop = () => setRunning(false);
    const tick = (time: number) => {
      if (window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1) return stop();
      carry += Math.min(64, time - last) * speed * 0.055;
      last = time;
      if (carry >= 1) {
        window.scrollBy({ top: Math.floor(carry), behavior: "instant" });
        carry %= 1;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("wheel", stop, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("wheel", stop, true);
    };
  }, [running, speed]);

  useEffect(() => {
    if (panel || props.visible) return;
    let timer = 0,
      x = 0,
      y = 0,
      held = false;
    const cancel = () => clearTimeout(timer);
    function down(e: PointerEvent) {
      cancel();
      held = false;
      const el = (e.target as Element).closest<HTMLElement>("[data-reader-page]");
      const img = el?.querySelector("img");
      const id = el?.closest<HTMLElement>("[data-reading-chapter]")?.dataset.readingChapter;
      if (!el || !img || !id || !e.isPrimary || e.button !== 0) return;
      x = e.clientX;
      y = e.clientY;
      timer = window.setTimeout(() => {
        if (!el.isConnected) return;
        held = true;
        const chapter = props.chapters.find((c) => String(c.id) === id);
        setPicture({
          src: img.src,
          cached: el.dataset.cached || "",
          page: Number(el.dataset.readerPage),
          chapterId: id,
          chapterTitle: chapter ? formatChapterTitle(chapter) : id,
        });
        setPanel("图片");
      }, 500);
    }
    function move(e: PointerEvent) {
      if (Math.hypot(e.clientX - x, e.clientY - y) > 9) cancel();
    }
    function block(e: MouseEvent) {
      if (held) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    const suppressHoldMenu = (e: MouseEvent) => {
      if ((e.target as Element).closest("[data-reader-page]")) e.preventDefault();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("contextmenu", suppressHoldMenu);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cancel);
    window.addEventListener("pointercancel", cancel);

    window.addEventListener("click", block, true);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("contextmenu", suppressHoldMenu);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cancel);
      window.removeEventListener("pointercancel", cancel);

      window.removeEventListener("click", block, true);
      window.removeEventListener("blur", cancel);
    };
  }, [props.chapters, props.visible, panel]);

  function save(list: Mark[]) {
    if (!writeJsonStorage(props.storageKey, list)) return setMessage("空间不足，未保存");
    setMarks(list);
    setMessage("");
  }
  async function download() {
    if (!picture) return;
    setMessage("正在保存…");
    try {
      const dest = await resolveDefaultDir();
      const path = await invoke<string>("api_save_page", {
        cached: picture.cached,
        dest,
        page: picture.page,
      });
      setMessage("已保存到 " + path);
    } catch {
      setMessage("未能保存，请检查可用空间或重新加载图片");
    }
  }
  const bookmarks = () => {
    setNote(marked?.note || "");
    setPanel("书签");
  };
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <button className={button} onClick={bookmarks}>
          <Bookmark size={15} />
          书签{marks.length || ""}
        </button>
        <button className={button} onClick={() => setPanel("自动滚动")}>
          <ChevronsDown size={15} />
          自动滚动
        </button>
        <button className={button} onClick={() => setPanel("休息提醒")}>
          <Timer size={15} />
          {remaining ? clock : "计时"}
        </button>
      </div>
      {createPortal(
        <>
          {running && (
            <button
              data-reader-tools
              aria-label="暂停滚动"
              className="jm-reader-glass fixed bottom-[calc(24px+var(--safe-area-bottom))] right-5 z-50 flex h-11 items-center gap-1 rounded-full px-4 text-xs"
              onClick={() => setRunning(false)}
            >
              <Pause size={16} />
              {speed}×
            </button>
          )}
          <dialog
            ref={dialog}
            data-reader-tools
            className="jm-reader-glass fixed inset-0 m-auto max-h-[80dvh] w-[min(92vw,440px)] overflow-auto overscroll-contain rounded-3xl border-0 p-5 backdrop:bg-black/60"
            onCancel={(e) => {
              e.preventDefault();
              setPanel(null);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.target === e.currentTarget) setPanel(null);
            }}
          >
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <strong>{panel}</strong>
                <button
                  className="grid size-10 place-items-center"
                  aria-label="关闭工具"
                  onClick={() => setPanel(null)}
                >
                  <X size={20} />
                </button>
              </div>
              {panel === "自动滚动" && (
                <>
                  <p className="text-xs opacity-80">轻触页面即可暂停，切到后台时自动停止。</p>
                  <div className="grid grid-cols-4 gap-2">
                    {[0.5, 1, 1.5, 2].map((v) => (
                      <button
                        key={v}
                        aria-pressed={speed === v}
                        className={button + (v === speed ? " ring-2 ring-blue-300" : "")}
                        onClick={() => {
                          setSpeed(v);
                          writeJsonStorage("jm_scroll_speed", v);
                        }}
                      >
                        {v}×
                      </button>
                    ))}
                  </div>
                  <button
                    className={primary}
                    onClick={() => {
                      setPanel(null);
                      props.close();
                      setRunning(true);
                    }}
                  >
                    <Play size={17} />
                    开始滚动
                  </button>
                </>
              )}
              {panel === "休息提醒" && (
                <>
                  <p className="text-sm">{remaining ? "还剩 " + clock : "只计算本次阅读的前台时间"}</p>
                  <div className="grid grid-cols-4 gap-2">
                    {[5, 15, 30, 60].map((m) => (
                      <button
                        key={m}
                        className={button}
                        onClick={() => {
                          setRemaining(m * 60);
                          setPanel(null);
                        }}
                      >
                        {m} 分
                      </button>
                    ))}
                  </div>
                  {remaining > 0 && (
                    <button
                      className={button}
                      onClick={() => {
                        setRemaining(0);
                        setPanel(null);
                      }}
                    >
                      取消计时
                    </button>
                  )}
                </>
              )}
              {panel === "休息一下" && (
                <>
                  <p>到休息时间了，看看远处，放松一下眼睛。</p>
                  <button className={primary} onClick={() => setPanel(null)}>
                    知道了
                  </button>
                </>
              )}
              {panel === "图片" && picture && (
                <>
                  <p className="truncate text-sm">
                    {picture.chapterTitle} · 第 {picture.page} 页
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      className={button}
                      onClick={() => {
                        setZoom(2);
                        setPanel("放大查看");
                      }}
                    >
                      <ZoomIn size={16} />
                      放大
                    </button>
                    <button className={button} onClick={bookmarks}>
                      <Bookmark size={16} />
                      书签
                    </button>
                    <button className={button} onClick={download}>
                      <Download size={16} />
                      保存
                    </button>
                  </div>
                </>
              )}
              {panel === "放大查看" && picture && (
                <>
                  <input
                    type="range"
                    min={1}
                    max={4}
                    step={0.25}
                    value={zoom}
                    aria-label="缩放图片"
                    onChange={(e) => setZoom(Number(e.target.value))}
                  />
                  <div className="max-h-[52dvh] overflow-auto">
                    <img
                      src={picture.src}
                      className="max-w-none"
                      style={{ width: zoom * 100 + "%" }}
                      alt="放大图片"
                    />
                  </div>
                </>
              )}
              {panel === "书签" && (
                <>
                  <p className="truncate text-xs opacity-80">
                    {target.chapterTitle} · 第 {target.page} 页
                  </p>
                  <input
                    className="h-11 rounded-xl bg-white/10 px-3 text-sm"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={100}
                    placeholder="书签备注（选填）"
                  />
                  <button
                    className={primary}
                    onClick={() =>
                      save([
                        {
                          chapterId: target.chapterId,
                          chapterTitle: target.chapterTitle,
                          page: target.page,
                          note: note.trim(),
                        },
                        ...marks.filter((m) => !same(m, target)),
                      ])
                    }
                  >
                    {marked ? "更新备注" : "添加书签"}
                  </button>
                  {marks.map((m) => (
                    <div
                      className="flex items-center gap-2 border-t border-white/10 pt-2"
                      key={m.chapterId + ":" + m.page}
                    >
                      <button
                        className="min-h-11 min-w-0 flex-1 text-left text-sm"
                        onClick={() => {
                          setPanel(null);
                          props.close();
                          props.jump(m);
                        }}
                      >
                        <div className="truncate">
                          {m.chapterTitle} · 第 {m.page} 页
                        </div>
                        <div className="break-all text-xs opacity-75">{m.note}</div>
                      </button>
                      <button
                        aria-label={"删除第" + m.page + "页书签"}
                        className="grid size-11 place-items-center"
                        onClick={() => save(marks.filter((x) => x !== m))}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </>
              )}
              {message && (
                <p role="status" className="break-all text-xs">
                  {message}
                </p>
              )}
            </div>
          </dialog>
        </>,
        document.body,
      )}
    </>
  );
}
