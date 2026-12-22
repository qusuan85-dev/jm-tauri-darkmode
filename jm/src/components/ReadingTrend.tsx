import { useMemo, useState } from "react";
import { dayKey, shiftDay, type DayStat } from "../stats/readStats";
import { formatDuration } from "../stats/heatmap";

const ranges = ["周", "月", "年"] as const;

export default function ReadingTrend({ days }: { days: Array<{key: string; stat: DayStat}> }) {
  const [range, setRange] = useState<typeof ranges[number]>("周");
  const [picked, setPicked] = useState<number | null>(null);
  const bars = useMemo(() => {
    const now = new Date();
    const count = range === "年" ? 12 : range === "月" ? 6 : 7;
    const width = range === "月" ? 5 : 1;
    return Array.from({ length: count }, (_, i) => {
      const back = count - 1 - i;
      const end = range === "年"
        ? new Date(now.getFullYear(), now.getMonth() - back + 1, 0)
        : shiftDay(now, -back * width);
      const start = range === "年" ? new Date(end.getFullYear(), end.getMonth(), 1) : shiftDay(end, 1 - width);
      const from = dayKey(start);
      const to = dayKey(end);
      const ms = days.reduce((sum, day) => sum + (day.key >= from && day.key <= to ? day.stat.ms : 0), 0);
      const label = range === "年" ? (end.getMonth() + 1) + "月" : (end.getMonth() + 1) + "/" + end.getDate();
      const title = range === "年" ? from.slice(0, 7) : range === "月" ? from.slice(5) + " 至 " + to.slice(5) : to;
      return { label, title, ms };
    });
  }, [days, range]);
  const max = Math.max(1, ...bars.map((b) => b.ms));
  const caption = range === "周" ? "近 7 天" : range === "月" ? "近 30 天 · 每 5 天" : "近 12 个月";
  const selected = picked == null ? null : bars[picked];
  return (
    <section className="rounded-lg bg-white p-4" aria-label="阅读趋势">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">阅读趋势</h2>
        <div className="flex rounded-pill bg-zinc-100 p-1">
          {ranges.map((r) => <button key={r} type="button" aria-pressed={range === r}
            onClick={() => { setRange(r); setPicked(null); }}
            className={`h-10 w-11 rounded-pill text-xs ${range === r ? "bg-accent text-accent-fg" : "text-zinc-600"}`}>{r}</button>)}
        </div>
      </div>
      <div className="mt-2 text-xs text-zinc-600" aria-live="polite">
        {selected?.title ?? caption} · {formatDuration(selected?.ms ?? bars.reduce((sum, b) => sum + b.ms, 0))}
      </div>
      <div className="mt-3 flex gap-1">
        {bars.map((b, i) => (
          <button key={b.title} type="button" aria-label={b.title + " " + formatDuration(b.ms)}
            aria-pressed={picked === i} onClick={() => setPicked(picked === i ? null : i)}
            className="flex min-w-0 flex-1 flex-col items-center gap-2 text-[10px] text-zinc-600">
            <span className="flex h-24 w-full items-end justify-center">
              <span className={`jm-bar w-3/5 max-w-7 rounded-t-md ${b.ms ? "bg-accent" : "bg-zinc-200"}`}
                style={{ height: b.ms ? Math.max(4, 100 * b.ms / max) + "%" : "2px", opacity: picked === null || picked === i ? 1 : 0.35 }}/>
            </span>
            <span className="h-4 whitespace-nowrap">{range === "年" && i % 2 === 0 ? "" : b.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
