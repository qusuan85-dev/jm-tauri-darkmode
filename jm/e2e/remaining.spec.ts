import { test, expect } from "@playwright/test";
import { installTauriMock } from "./support/tauriMock";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
const chapterImages = { "456": Array.from({ length: 25 }, (_, i) => i + ".jpg") };

test("无痕模式不写搜索、进度或统计", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.goto("/#/home/settings");
  const previous = await page.evaluate(() => localStorage.jm_read_progress_v2);
  await page.getByText("隐私与安全", { exact: true }).click();
  await page.getByLabel("无痕阅读", { exact: true }).check();
  await page.goto("/#/home/search");
  await page.getByPlaceholder(/输入关键词/).fill("蓝色");
  await page.getByPlaceholder(/输入关键词/).press("Enter");
  await expect(page.getByText("清空结果")).toBeVisible();
  expect(page.url()).not.toContain("q=");
  await page.goto("/#/reading/123/456");
  await expect(page.getByAltText("p1", { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollBy(0, 600));
  await page.waitForTimeout(700);
  await page.goto("/#/home/settings");
  expect(await page.evaluate(() => localStorage.jm_read_progress_v2)).toBe(previous);
  const leaked = await page.evaluate(() =>
    ["jm_search_state_v1", "jm_search_history", "jm_read_stats_v1", "jm_read_stats_seen_v1"].filter((k) =>
      localStorage.getItem(k),
    ),
  );
  expect(leaked).toEqual([]);
  expect(
    await page.evaluate(() =>
      (window as any).__mockInvokeCalls.some((c: any) => c.cmd === "api_read_progress_upsert"),
    ),
  ).toBe(false);
});

test("导出不含凭据，合并需确认并拒绝非白名单", async ({ page }) => {
  await installTauriMock(page);
  await page.addInitScript(() => {
    localStorage.jm_login_password_b64 = "secret";
    localStorage.jm_reader_light = "75";
    (window as any).JMShell = {
      writeBackup: (s: string) => {
        (window as any).backup = s;
      },
    };
  });
  await page.goto("/#/home/settings");
  await page.getByText("备份与恢复", { exact: true }).click();
  await page.getByText("导出备份", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).backup)).toBeTruthy();
  const text = await page.evaluate(() => (window as any).backup);
  expect(text).not.toContain("secret");
  expect(text).not.toContain("jm_session");
  const data = JSON.parse(text);
  data.data.jm_reader_light = "55";
  const file = page.locator("input[type=file]");
  const upload = () =>
    file.setInputFiles({
      name: "jm.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await upload();
  await expect(page.getByText("确认恢复")).toBeVisible();
  expect(await page.evaluate(() => localStorage.jm_reader_light)).toBe("75");
  await page.getByText("确认恢复").click();
  await expect(page.getByText(/已合并本机数据/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.jm_reader_light)).toBe("55");
  data.data.jm_session_v1 = "{}";
  await upload();
  await expect(page.getByText(/无法读取备份/)).toBeVisible();
});

test("双页成对排版、左右方向、裁边及单页切换", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.addInitScript(() => {
    const b = (window as any).__TAURI_INTERNALS__,
      old = b.invoke;
    b.invoke = (c: string, a: any) =>
      c === "api_page_margins" ? Promise.resolve([0.1, 0, 0.1, 0]) : old(c, a);
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/#/reading/123/456");
  const a = page.getByAltText("p1", { exact: true }),
    b = page.getByAltText("p2", { exact: true });
  await expect(a).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("页面布局").selectOption("auto");
  await expect(page.locator("[data-spread=true]")).toBeVisible();
  await expect
    .poll(async () => Math.abs((await a.boundingBox())!.y - (await b.boundingBox())!.y))
    .toBeLessThan(2);
  expect((await a.boundingBox())!.x).toBeLessThan((await b.boundingBox())!.x);
  await page.getByLabel("翻页方向").selectOption("rtl");
  await expect.poll(async () => (await a.boundingBox())!.x).toBeGreaterThan(450);
  await page.getByLabel("智能裁边").check();
  await expect.poll(() => a.evaluate((el) => el.style.width)).toBe("125%");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("[data-spread=false]")).toBeVisible();
  await expect.poll(async () => (await b.boundingBox())!.y - (await a.boundingBox())!.y).toBeGreaterThan(200);
});

test("筛选、屏蔽、关注及相似作品", async ({ page }) => {
  await installTauriMock(page, {
    searchItems: [
      { id: "1", name: "夏日", author: "甲" },
      { id: "2", name: "远行", author: "乙" },
    ],
  });
  await page.addInitScript(() => {
    const b = (window as any).__TAURI_INTERNALS__,
      old = b.invoke;
    b.invoke = async (c: string, a: any) => {
      if (c === "api_comic_page_count") return a.id === "1" ? 50 : 5;
      const r = await old(c, a);
      return c === "api_album" ? { ...r, tags: ["旅行"], author: "甲" } : r;
    };
  });
  await page.goto("/#/home/search?q=abc");
  await page.getByText(/高级筛选与关注/).click();
  await page.getByPlaceholder("最少页数").fill("25");
  await page
    .getByPlaceholder(/标签，逗号/, { exact: false })
    .first()
    .fill("旅行");
  await page.getByText("应用筛选").click();
  await expect(page.getByText("远行", { exact: true })).toHaveCount(0);
  await page.getByText("夏日", { exact: true }).first().click();
  await page.getByText("关注作者与相似作品").click();
  await page.getByText(/＋ 关注/).click();
  await page.getByText("查看相似作品").click();
  await expect(page.getByText("远行", { exact: true }).first()).toBeVisible();
  await page.goto("/#/home/search?q=abc");
  await page.getByText(/高级筛选与关注/).click();
  await expect(page.getByText("甲 · 最新")).toBeVisible();
  await page.getByPlaceholder(/屏蔽词/).fill("夏日");
  await page.getByText("应用筛选").click();
  await expect(page.getByText("夏日", { exact: true })).toHaveCount(0);
});

test("下载跨页面暂停、继续与失败重试", async ({ page }) => {
  await installTauriMock(page, { albumSeries: [{ id: "456", sort: 1, name: "海" }], chapterImages });
  await page.addInitScript(() => {
    const b = (window as any).__TAURI_INTERNALS__,
      old = b.invoke;
    let first = true;
    b.invoke = async (c: string, a: any) => {
      if (c === "api_image_descramble_file") {
        await new Promise((r) => setTimeout(r, 70));
        if (first && a.url.includes("/23.jpg")) {
          first = false;
          throw Error("一次失败");
        }
      }
      if (c === "api_read_cache_refresh") return;
      return old(c, a);
    };
  });
  await page.goto("/#/detail/123");
  await page.getByRole("button", { name: "一键缓存" }).click();
  await page.goto("/#/home/cached");
  await page.getByRole("button", { name: "暂停" }).click();
  await expect(page.getByText(/已暂停 ·/)).toBeVisible();
  await page.getByRole("button", { name: "继续下载" }).click();
  await expect(page.getByText(/失败 ·/)).toBeAttached();
  await page.getByRole("button", { name: "重试", exact: true }).first().click();
  await expect(page.getByText(/已完成 · 25\/25/)).toBeAttached();
});

test("可选收藏备份跨分页，恢复为本地标签且保留较新进度", async ({ page }) => {
  const favorites = ["101", "102"].map((aid) => ({
    aid,
    title: "旅行" + aid,
    author: "海",
    coverUrl: "",
    addedAt: 1,
    updatedAt: 1,
  }));
  await installTauriMock(page, { favorites, favoritesPageSize: 1 });
  await page.addInitScript(() => {
    localStorage.jm_read_progress_v2 = JSON.stringify({
      "jm:101": { source: "jm", aid: "101", updatedAt: 500, pageIndex: 12 },
    });
    localStorage["jm_shelf_v1:10001:marks:101"] = JSON.stringify([
      { chapterId: "1", chapterTitle: "第一话", note: "再读", page: 2 },
    ]);
    (window as any).JMShell = {
      writeBackup: (s: string) => {
        (window as any).backup = s;
      },
    };
  });
  await page.goto("/#/home/settings");
  await page.getByText("备份与恢复", { exact: true }).click();
  await page.getByLabel("同时读取在线收藏清单").check();
  await page.getByText("导出备份", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).backup)).toBeTruthy();
  const backup = JSON.parse(await page.evaluate(() => (window as any).backup));
  expect(backup.favorites).toHaveLength(2);
  expect(backup.data["marks:101"]).toContain("再读");
  backup.data.jm_read_progress_v2 = JSON.stringify({
    "jm:101": { source: "jm", aid: "101", updatedAt: 300, pageIndex: 7 },
  });
  await page.locator("input[type=file]").setInputFiles({
    name: "jm.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.getByText("确认恢复").click();
  await expect(page.getByText(/已合并本机数据/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.jm_read_progress_v2)["jm:101"].pageIndex)).toBe(
    12,
  );
  expect(await page.evaluate(() => JSON.parse(localStorage["jm_shelf_v1:10001"])["102"].tags)).toContain(
    "备份收藏",
  );
});

test("应用锁启用前校验系统凭据，开启后遮挡联动", async ({ page }) => {
  await installTauriMock(page);
  await page.addInitScript(() => {
    let secure = false;
    const prefs: any = {};
    (window as any).JMShell = {
      privacyOption: (k: string) => prefs[k],
      setPrivacyOption: (k: string, v: boolean) => {
        if (!secure) {
          secure = true;
          return false;
        }
        prefs[k] = v;
        return true;
      },
    };
  });
  await page.goto("/#/home/settings");
  await page.getByText("隐私与安全", { exact: true }).click();
  const lock = page.getByLabel("应用锁", { exact: true });
  await lock.click();
  await expect(page.getByText("请先设置系统锁屏密码")).toBeVisible();
  await expect(lock).not.toBeChecked();
  await lock.click();
  await expect(lock).toBeChecked();
  await expect(page.getByLabel("隐藏后台预览", { exact: true })).toBeChecked();
});

test("第 13 页来回旋转屏幕仍在原跨页", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.goto("/#/reading/123/456");
  await expect(page.getByAltText("p1", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("页面布局").selectOption("auto");
  const seek = page.getByRole("slider", { name: "章节进度" });
  await seek.fill("13");
  await expect(seek).toHaveValue("13");
  for (const [width, height] of [
    [1024, 768],
    [844, 390],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(350);
    await expect(seek).toHaveValue("13", { timeout: 1500 });
  }
});
