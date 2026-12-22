import { useSyncExternalStore } from "react";
import {
  createDetailAdapter,
  type DetailChapter,
  type DetailAdapter,
  type CacheResult,
} from "../sources/detailAdapter";
import { refreshCachedAlbums } from "./cachedAlbums";
import { readJsonStorage, writeJsonStorage } from "../utils/storage";
import type { Session } from "../auth/session";

type Task = CacheResult & {
  aid: string;
  title: string;
  series: DetailChapter[];
  state: "排队中" | "下载中" | "已暂停" | "失败" | "已完成";
  error?: string;
};
class Queue {
  jobs: Task[];
  running = false;
  listeners = new Set<() => void>();
  constructor(public key: string) {
    const stored = readJsonStorage<Task[]>(key);
    this.jobs = Array.isArray(stored)
      ? stored.map((j) => ({ ...j, state: j.state === "失败" ? "失败" : "已暂停" }))
      : [];
  }
  listen = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  get = () => this.jobs;
  emit(persist = true) {
    this.jobs = [...this.jobs];
    if (persist)
      writeJsonStorage(
        this.key,
        this.jobs.filter((j) => j.state !== "已完成"),
      );
    this.listeners.forEach((fn) => fn());
  }
  add(session: Session, aid: string, title: string, series: DetailChapter[], adapter: DetailAdapter) {
    this.jobs = this.jobs.filter((j) => j.aid !== aid);
    this.jobs.push({ aid, title, series, state: "排队中", done: 0, total: 0, failed: 0 });
    this.emit();
    void this.pump(session, adapter);
  }
  async pump(session: Session, adapter = createDetailAdapter({ cookies: session.cookies })) {
    if (this.running) return;
    this.running = true;
    try {
      while (true) {
        const job = this.jobs.find((j) => j.state === "排队中");
        if (!job) return;
        job.state = "下载中";
        job.error = undefined;
        this.emit();
        const active = () => this.jobs.includes(job) && job.state === "下载中";
        try {
          const result = await adapter.cacheAll({
            aid: job.aid,
            series: job.series,
            active,
            onProgress: (p) => {
              if (active()) {
                Object.assign(job, p);
                this.emit(p.done % 20 === 0);
              }
            },
          });
          if (!active()) continue;
          await adapter.refreshCacheIndex();
          if (!active()) continue;
          if (result.total === 0 || result.failed)
            throw Error(result.failed ? result.failed + " 张未完成" : "未获得图片");
          job.state = "已完成";
        } catch (e) {
          if (active()) {
            job.state = "失败";
            job.error = String(e).slice(0, 80);
          }
        } finally {
          this.emit();
          void refreshCachedAlbums();
          window.dispatchEvent(new Event("jm-cache-updated"));
        }
      }
    } finally {
      this.running = false;
    }
  }
}
const queues = new Map<string, Queue>();
export function pauseDownloads(uid: unknown) {
  const queue = queues.get("jm_downloads:" + uid);
  if (!queue) return;
  for (const job of queue.jobs) if (job.state === "排队中" || job.state === "下载中") job.state = "已暂停";
  queue.emit();
}
export function useDownloads(session: Session) {
  const key = "jm_downloads:" + session.user.uid;
  if (!queues.has(key)) queues.set(key, new Queue(key));
  const queue = queues.get(key)!;
  const jobs = useSyncExternalStore(queue.listen, queue.get);
  return { jobs, queue };
}
export function DownloadCenter({ session }: { session: Session }) {
  const { queue, jobs } = useDownloads(session);
  return (
    <details className="jm-options rounded-2xl bg-white" open={jobs.some((j) => j.state !== "已完成")}>
      <summary>下载任务 · {jobs.length}</summary>
      <div className="space-y-3 p-4 text-xs">
        <p className="leading-5 text-zinc-500">
          在作品详情选择「一键缓存」。离开详情页后继续下载，暂停会等当前请求结束。重启后可手动继续，已存图片会复用。
        </p>
        {jobs.map((j) => {
          const active = j.state === "排队中" || j.state === "下载中";
          return (
            <div key={j.aid} className="border-t border-zinc-200 pt-3">
              <div className="flex items-center gap-2">
                <strong className="min-w-0 flex-1 truncate text-sm">{j.title}</strong>
                <span>
                  {j.state} · {j.done}/{j.total}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={j.title}
                aria-valuemin={0}
                aria-valuemax={j.total || 1}
                aria-valuenow={j.done}
                className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-100"
              >
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: (100 * j.done) / (j.total || 1) + "%" }}
                />
              </div>
              {j.error && <div className="break-all text-red-500">{j.error}</div>}
              <div className="flex justify-end gap-4">
                {j.state !== "已完成" && (
                  <button
                    className="min-h-10 text-accent"
                    onClick={() => {
                      j.state = active ? "已暂停" : "排队中";
                      queue.emit();
                      if (!active) void queue.pump(session);
                    }}
                  >
                    {active ? "暂停" : j.state === "失败" ? "重试" : "继续下载"}
                  </button>
                )}
                <button
                  className="min-h-10 text-zinc-500"
                  onClick={() => {
                    queue.jobs = queue.jobs.filter((it) => it !== j);
                    queue.emit();
                  }}
                >
                  移除任务
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}
