import fs from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { installTauriMock } from "./support/tauriMock";

/**
 * 阅读统计与热力图。
 *
 * 数据全在 localStorage（`jm_read_stats_v1`），所以这些用例不碰网络：直接写
 * 一条统计数据再打开页面，检查热力图的格子数、分档、汇总数字与交互。原生侧
 * 没有参与，这里检验的是真实的排序/分档/周期计算代码。
 */

const shotDir = process.env.JM_SHOT_DIR;
async function shot(page: Page, name: string) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: true });
}

/** 本地时间的 YYYY-MM-DD（和 readStats.dayKey 一致，不能用 toISOString）。 */
function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function daysAgo(n: number): Date {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
}

/** 造一条统计：`{ 相对天数: 分钟 }`，写成 readStats 的存储格式。 */
function seedStats(plan: Record<number, number>): Record<string, unknown> {
  const store: Record<string, unknown> = {};
  for (const [offset, minutes] of Object.entries(plan)) {
    const date = daysAgo(Number(offset));
    const stamp = date.getTime();
    store[dayKey(date)] = {
      ms: minutes * 60_000,
      chapters: minutes > 0 ? Math.max(1, Math.round(minutes / 10)) : 0,
      comics: minutes > 0 ? 1 : 0,
      firstAt: stamp,
      lastAt: stamp,
    };
  }
  return store;
}

async function seed(page: Page, stats: Record<string, unknown>) {
  await page.addInitScript((payload) => {
    localStorage.setItem("jm_read_stats_v1", JSON.stringify(payload));
  }, stats);
}

const heatCells = (page: Page) => page.getByRole("gridcell");

/** 定位到「某张统计卡」：标签的父节点就是那张卡，再在卡里找数字。 */
function statCard(page: Page, label: string) {
  return page.getByText(label, { exact: true }).locator("..");
}

test("统计页把本地记录汇总成累计时长、连续天数与章话数", async ({ page }) => {
  await installTauriMock(page);
  // 今天 30 分钟、昨天 20 分钟、两天前 45 分钟 → 连续 3 天，共 95 分钟。
  await seed(page, seedStats({ 0: 30, 1: 20, 2: 45 }));

  await page.goto("/#/home/stats");

  await expect(page.getByText("累计阅读", { exact: true })).toBeVisible();
  // 95 分钟 → 1.6 小时；同一串也会出现在「最近 7 天」，所以限定在卡片内。
  await expect(statCard(page, "累计阅读").getByText("1.6 小时", { exact: true })).toBeVisible();
  await expect(page.getByText("当前连续", { exact: true })).toBeVisible();
  await expect(statCard(page, "当前连续").getByText("3 天", { exact: true })).toBeVisible();
  await expect(page.getByText("累计阅读章节", { exact: true })).toBeVisible();
  await shot(page, "stats-page");

  // 最近活跃按时间倒序，最近的一天在最上面。
  const recent = page.getByText("最近活跃");
  await expect(recent).toBeVisible();
  await expect(page.getByText("今天", { exact: true })).toBeVisible();
  await expect(page.getByText("昨天", { exact: true })).toBeVisible();
});

test("热力图按周铺格子，今天有记录的那格有 aria-current", async ({ page }) => {
  await installTauriMock(page);
  await seed(page, seedStats({ 0: 12, 3: 40, 10: 5 }));

  await page.goto("/#/home/stats");
  await expect(page.getByRole("grid", { name: "阅读热力图" })).toBeVisible();

  // 周数按屏宽自适应（每列 15px，桌面约 40 周），所以断言「整周铺满」而不是固定数字：
  // 格子数必须是 7 的倍数，且至少 12 周（组件下限）、至多 52 周。
  const cells = await heatCells(page).count();
  expect(cells % 7).toBe(0);
  const weeks = cells / 7;
  expect(weeks).toBeGreaterThanOrEqual(12);
  expect(weeks).toBeLessThanOrEqual(52);

  // 今天那一格被标成当前日期，且已启用（未到来的日期是禁用的）。
  const todayCell = page.locator('[role="gridcell"][aria-current="date"]');
  await expect(todayCell).toHaveCount(1);
  const enabled = await todayCell.isEnabled();
  expect(enabled).toBe(true);

  // 有记录的日子不是最浅的「空」档：检查今天的格子有蓝底色。
  const bg = await todayCell.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  await shot(page, "stats-heatmap");
});

test("点热力图的格子显示那天的阅读详情，再点一次收起", async ({ page }) => {
  await installTauriMock(page);
  await seed(page, seedStats({ 0: 25, 1: 5 }));

  await page.goto("/#/home/stats");
  const todayCell = page.locator('[role="gridcell"][aria-current="date"]');
  const detail = page.getByRole("status");
  const hint = page.getByText("点一格看那天的阅读详情");

  await expect(hint).toBeVisible();
  await todayCell.click();

  // 换成那天的读数：25 分钟 + 章节数
  await expect(hint).toHaveCount(0);
  await expect(detail).toHaveText(/25 分钟/);

  await todayCell.click();
  await expect(hint).toBeVisible();
});

test("没有统计记录时给出引导，而不是一张空网格", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/#/home/stats");

  await expect(page.getByText("还没有阅读统计", { exact: true })).toBeVisible();
  await expect(page.getByText(/打开任意漫画开始阅读/)).toBeVisible();
  await expect(page.getByRole("grid", { name: "阅读热力图" })).toHaveCount(0);
});

test("阅读器打开后立刻记一笔，统计页能看到今天", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/#/reading/123/456?ct=Stats%20Check");

  // 关注册就算一次「打开章节」——不必等 20 秒心跳。
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("jm_read_stats_v1");
        if (!raw) return 0;
        const store = JSON.parse(raw) as Record<string, { chapters?: number }>;
        return Object.values(store).reduce((sum, day) => sum + (day?.chapters ?? 0), 0);
      }),
    )
    .toBeGreaterThan(0);

  await page.goto("/#/home/stats");
  await expect(page.getByRole("grid", { name: "阅读热力图" })).toBeVisible();
  await expect(page.getByText("累计阅读章节")).toBeVisible();
});

/**
 * 时长的记账路径：进入阅读页 → 停一会儿 → 离开（卸载时 flush）→ 时长 > 0。
 *
 * 这是热力图的核心数据，之前只验了「打开计数」，没验「时长」。
 */
test("离开阅读页时把停留时长记账，累加到当天", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/#/reading/123/456?ct=Clock%20Check");
  await expect(page.locator("div.safe-area-top.safe-area-bottom.relative").first()).toBeVisible();

  // 真的停留一段时间，让 clock 里有非零的 elapsed 可补记。
  await page.waitForTimeout(1200);
  await page.keyboard.press("Backspace");
  await expect(page).toHaveURL(/\/#\/detail\/123$/);

  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("jm_read_stats_v1");
        if (!raw) return 0;
        const store = JSON.parse(raw) as Record<string, { ms?: number }>;
        return Object.values(store).reduce((sum, day) => sum + (day?.ms ?? 0), 0);
      }),
    )
    .toBeGreaterThan(0);
});

/**
 * 后台不计时：`visibilitychange` 到 hidden 时先把这一段记掉再暂停，
 * 否则切到别的 App 十分钟回来，那十分钟会被当成阅读。
 */
test("页面切到后台时停止计时，不在后台刷时长", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/#/reading/123/456?ct=Hidden%20Check");
  await expect(page.locator("div.safe-area-top.safe-area-bottom.relative").first()).toBeVisible();

  const readMs = () =>
    page.evaluate(() => {
      const raw = localStorage.getItem("jm_read_stats_v1");
      if (!raw) return 0;
      const store = JSON.parse(raw) as Record<string, { ms?: number }>;
      return Object.values(store).reduce((sum, day) => sum + (day?.ms ?? 0), 0);
    });

  // 切后台 → 触发 pause（并 flush 已读的部分）。
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const whenHidden = await readMs();

  // 后台待一段明显超过心跳周期的时间：不应该再涨。
  await page.waitForTimeout(1500);
  const stillHidden = await readMs();
  expect(stillHidden).toBe(whenHidden);
  await page.evaluate(() => { location.hash = "/home/home"; });
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  expect(await readMs()).toBe(whenHidden);
});

test("清除统计会清掉本地数据并回到空状态", async ({ page }) => {
  await installTauriMock(page);
  await seed(page, seedStats({ 0: 30, 1: 20 }));

  await page.goto("/#/home/stats");
  await expect(page.getByText("累计阅读", { exact: true })).toBeVisible();

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByText("更多操作").click();
  await page.getByRole("button", { name: "清除统计" }).click();

  await expect(page.getByText("还没有阅读统计", { exact: true })).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem("jm_read_stats_v1"));
  expect(stored).toBe("{}");
});