import { Link } from "react-router-dom";
import { getAllReadProgress } from "../reading/progress";
import { worksOpenedOn } from "../stats/readStats";
/**
 * 阅读热力图：列 = 周，行 = 周一..周日，颜色深浅 = 当天阅读时长。
 *
 * 配色跟着用户自己的数据走（见 `intensityThresholds`），所以第一周用起来
 * 也能看出层次；数据太少时退回固定梯度。整块横向可滚动，手机上滑一下能看完
 * 半年。点击格子会在下面给出那天的详细读数。
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { intensityOf, intensityThresholds, type DayStat } from "../stats/readStats";
import {
  buildHeatmap,
  describeDay,
  WEEKDAY_LABELS,
  type HeatCell,
} from "../stats/heatmap";

/** 0..4 五档底色，深浅主题各一套（CSS 里定义，见 index.css 的 .jm-heat-*）。 */
const LEVEL_CLASS: Record<number, string> = {
  0: "jm-heat-0",
  1: "jm-heat-1",
  2: "jm-heat-2",
  3: "jm-heat-3",
  4: "jm-heat-4",
};

export default function ReadingHeatmap(props: {
  days: Array<{ key: string; stat: DayStat }>;
  /** 画多少周，默认按屏宽自适应 */
  weeks?: number;
  today?: Date;
}) {
  const [selected, setSelected] = useState<HeatCell | null>(null);
  const works = useMemo(() => {
    if (!selected) return [];
    const ids = worksOpenedOn(selected.key);
    const titles = new Map(getAllReadProgress().map((p) => [p.aid, p.title]));
    return ids.map((id) => ({ id, title: titles.get(id) || "AID " + id }));
  }, [selected]);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const adaptiveWeeks = useAdaptiveWeeks();
  const weeks = props.weeks ?? adaptiveWeeks;

  const model = useMemo(
    () => buildHeatmap(props.days, props.today ?? new Date(), weeks),
    [props.days, props.today, weeks],
  );
  const thresholds = useMemo(() => intensityThresholds(props.days), [props.days]);

  // 窄屏放不下整张图：默认滚到最右边（最近的日子），不然一进来看到的是半年前。
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [weeks]);

  const activeDays = model.weeks.reduce((sum, week) =>
    sum + week.cells.filter((c) => !c.future && (c.stat?.ms ?? 0) > 0).length, 0);
  const cellOf = (cell: HeatCell) => (cell.stat?.ms ?? 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-medium text-zinc-900">阅读热力图</div>
        <div className="font-mono text-[11px] text-zinc-500">
          最近 {model.weeks.length} 周 · {activeDays} 天有记录
        </div>
      </div>

      <div className="flex gap-2">
        {/* 行标签：和格子用同样的 12px + 3px 间距，保证「周三」正对第三行 */}
        <div className="flex flex-none flex-col gap-[3px] pt-[18px] text-[9px] leading-3 text-zinc-400">
          {WEEKDAY_LABELS.map((label, index) => (
            <span key={label} className="h-3 w-6 leading-3">
              {index % 2 === 0 ? label : "\u00A0"}
            </span>
          ))}
        </div>

        <div ref={scrollerRef} className="min-w-0 flex-1 overflow-x-auto pb-1">
          <div className="inline-flex flex-col gap-1">
            {/* 月份标签行：和下面的列一一对齐（列宽 12 + 间距 3） */}
            <div className="flex gap-[2px]">
              {model.weeks.map((_, index) => {
                const label = model.monthLabels.find((m) => m.column === index);
                return (
                  <span
                    key={index}
                    className="relative h-[14px] w-3 flex-none whitespace-nowrap text-[9px] leading-[14px] text-zinc-400"
                  >
                    {label ? <span className={index === model.weeks.length - 1 ? "absolute right-0 top-0" : "absolute left-0 top-0"}>{label.label}</span> : null}
                  </span>
                );
              })}
            </div>

            <div className="flex gap-[2px]" role="grid" aria-label="阅读热力图">
              {model.weeks.map((week, weekIndex) => (
                <div key={weekIndex} className="flex flex-col gap-[3px]" role="row">
                  {week.cells.map((cell) => {
                    const level = intensityOf(cellOf(cell), thresholds);
                    const label = describeDay(cell.key, cell.stat);
                    const isSelected = selected?.key === cell.key;
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        role="gridcell"
                        title={label}
                        aria-label={label}
                        aria-current={cell.key === cellOfToday(props.today) ? "date" : undefined}
                        disabled={cell.future}
                        onClick={() => setSelected(isSelected ? null : cell)}
                        className={[
                          "h-3 w-3 flex-none rounded-[3px] transition-transform",
                          cell.future ? "jm-heat-future" : LEVEL_CLASS[level],
                          isSelected ? "ring-2 ring-accent ring-offset-1" : "",
                          cell.future ? "" : "active:scale-90",
                        ].join(" ")}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* `role=status` so the picked day is announced, and so tests can aim at
            this line instead of "somewhere on the page that says 25 分钟". */}
        <div
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1 truncate text-[11px] text-zinc-600"
        >
          {selected ? describeDay(selected.key, selected.stat) : "点一格看那天的阅读详情"}
        </div>
        <div className="flex items-center gap-1 text-[9px] text-zinc-400">
          <span>少</span>
          {[0, 1, 2, 3, 4].map((level) => (
            <span key={level} className={`h-3 w-3 rounded-[3px] ${LEVEL_CLASS[level]}`} />
          ))}
          <span>多</span>
        </div>
      </div>

      {selected && selected.stat?.ms ? (
        <div className="rounded-xl bg-zinc-50 px-3 py-2 text-xs">
          <div className="font-medium">当天阅读</div>
          {works.length ? works.map(({ id, title }) => (
            <Link key={id} to={`/detail/${encodeURIComponent(id)}`} state={{ fromPath: "/home/stats" }}
              className="flex min-h-11 items-center justify-between gap-2 text-accent">
              <span className="truncate">{title}</span><span aria-hidden>›</span>
            </Link>
          )) : <div className="mt-1 text-zinc-500">这一天没有保留作品明细</div>}
        </div>
      ) : null}
      <div className="text-[10px] text-zinc-400">
        只统计 App 在前台时的阅读时长 · 单次最多补记 90 秒
      </div>
    </div>
  );
}

/**
 * 屏宽决定画多少周：一列是 12px 格子 + 3px 间距 = 15px，再留出行标签和边距。
 * 桌面大约能放 40 周（快一年），手机 21 周左右，超出部分横向滚动。
 */
function useAdaptiveWeeks(): number {
  const [weeks, setWeeks] = useState(() => weeksForWidth(window.innerWidth));
  useEffect(() => {
    const onResize = () => setWeeks(weeksForWidth(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return weeks;
}

function weeksForWidth(width: number): number {
  // 内侧卡片留白 + 行标签 ≈ 80px；每列 15px。
  const columns = Math.floor((width - 80) / 15);
  return Math.min(52, Math.max(12, columns));
}

/** 今天的 key（用于给今天的格子加 aria-current）。 */
function cellOfToday(today?: Date): string {
  const d = today ?? new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}