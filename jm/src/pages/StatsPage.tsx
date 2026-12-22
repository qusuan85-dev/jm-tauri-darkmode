import ReadingTrend from "../components/ReadingTrend";
/**
 * 阅读统计页。
 *
 * 数据全部来自本地（`src/stats/readStats.ts`）：没有账号也能看，不需要联网，
 * 也不会上报任何东西。热力图是这一页的主角，上面三个大数字是「成就感」入口：
 * 累计时长、连续天数、读完的话数。
 */
import { useMemo, useState } from "react";
import { Clock, Flame, Trophy, BookOpen, Layers, Trash2 } from "lucide-react";

import ReadingHeatmap from "../components/ReadingHeatmap";
import { useToast } from "../components/Toast";
import { clearReadStats, listDays, summarize } from "../stats/readStats";
import { formatDuration, formatRelativeDay } from "../stats/heatmap";

function StatCard(props: {
  Icon: typeof Clock;
  value: string;
  label: string;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-xl border border-zinc-200 bg-white p-3">
      <props.Icon
        className={`h-4 w-4 ${props.accent ? "text-accent" : "text-zinc-400"}`}
        aria-hidden="true"
      />
      <div className="truncate text-lg font-semibold leading-tight text-zinc-900">{props.value}</div>
      <div className="text-[11px] text-zinc-500">{props.label}</div>
      {props.hint ? <div className="text-[10px] text-zinc-400">{props.hint}</div> : null}
    </div>
  );
}

export default function StatsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const { showToast } = useToast();

  const { days, summary } = useMemo(() => {
    void refreshKey;
    const list = listDays();
    return { days: list, summary: summarize(list) };
  }, [refreshKey]);

  const reset = () => {
    if (!window.confirm("清除全部阅读统计？此操作不可撤销（不影响阅读进度）。")) return;
    clearReadStats();
    setRefreshKey((v) => v + 1);
    showToast({ ok: true, text: "已清除阅读统计" });
  };

  if (days.every((d) => d.stat.ms <= 0)) {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-lg border border-zinc-200 bg-white p-6 text-center">
          <div className="text-sm font-medium text-zinc-900">还没有阅读统计</div>
          <div className="mt-2 text-xs text-zinc-500">
            打开任意漫画开始阅读，这里会记录每天读了多久、看了几话。
          </div>
          <div className="mt-4 text-[11px] text-zinc-400">
            只统计 App 在前台时的时长，切走或锁屏不计入。
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">阅读统计</h1>
      <div className="flex gap-2">
        <StatCard
          Icon={Clock}
          value={formatDuration(summary.totalMs)}
          label="累计阅读"
          hint={`${summary.activeDays} 天有记录`}
          accent
        />
        <StatCard
          Icon={Flame}
          value={`${summary.streak} 天`}
          label="当前连续"
          hint={`最长 ${summary.longestStreak} 天`}
        />
        <StatCard
          Icon={BookOpen}
          value={`${summary.chapters} 话`}
          label="累计阅读章节"
          hint={`${summary.comics} 部作品`}
        />
      </div>

      <ReadingTrend days={days} />
      <div className="rounded-lg border border-zinc-200 bg-white p-4">
        <ReadingHeatmap days={days} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-zinc-200 bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
            单日最长
          </div>
          <div className="mt-1 text-base font-semibold text-zinc-900">
            {summary.bestDay ? formatDuration(summary.bestDay.ms) : "—"}
          </div>
          <div className="text-[10px] text-zinc-400">
            {summary.bestDay ? formatRelativeDay(summary.bestDay.key) : "再读一天就有了"}
          </div>
        </div>
        <div className="rounded-lg border border-zinc-200 bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            最近 7 天
          </div>
          <div className="mt-1 text-base font-semibold text-zinc-900">
            {formatDuration(summary.thisWeekMs)}
          </div>
          <div className="text-[10px] text-zinc-400">
            平均每天 {formatDuration(Math.round(summary.thisWeekMs / 7))}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-200 bg-white p-4">
        <div className="mb-2 text-sm font-medium text-zinc-900">最近活跃</div>
        <div className="space-y-2">
          {days
            .filter((d) => d.stat.ms > 0)
            .slice(-5)
            .reverse()
            .map((day) => (
              <div key={day.key} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate text-zinc-700">
                  {formatRelativeDay(day.key)}
                </span>
                <span className="flex-none font-mono text-[11px] text-zinc-500">
                  {day.stat.chapters > 0 ? `${day.stat.chapters} 话 · ` : ""}
                  {formatDuration(day.stat.ms)}
                </span>
              </div>
            ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white p-3">
        <div className="min-w-0 text-[11px] text-zinc-500">统计只存在本机，不联网</div>
        <details>
          <summary className="cursor-pointer py-3 text-xs text-zinc-600">更多操作</summary>
        <button
          type="button"
          onClick={reset}
          className="flex h-9 flex-none items-center gap-1.5 rounded-pill border border-zinc-300 px-3 text-[13px] text-zinc-700 hover:bg-zinc-50"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          清除统计
        </button>
        </details>
      </div>
    </div>
  );
}