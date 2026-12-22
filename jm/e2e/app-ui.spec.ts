import fs from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { installTauriMock } from "./support/tauriMock";

/** Optional visual review output: set JM_SHOT_DIR to dump screenshots. */
const shotDir = process.env.JM_SHOT_DIR;
async function shot(page: Page, name: string) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: true });
}

test("home latest updates render as cards and open detail", async ({ page }) => {
  await installTauriMock(page, {
    latestItems: [
      { id: "50001", name: "Recent Alpha", author: "Home Author", category: { title: "短篇" } },
      { aid: "50002", title: "Recent Beta", authors: ["Author B"] },
    ],
  });

  await page.goto("/#/home/home");

  await expect(page.getByText("Recent Alpha", { exact: true })).toBeVisible();
  await expect(page.getByText("作者：Home Author", { exact: true })).toBeVisible();
  await expect(page.getByText("AID：50001", { exact: true })).toBeVisible();

  await page.getByText("Recent Alpha", { exact: true }).click();
  await expect(page).toHaveURL(/\/#\/detail\/50001$/);
  await expect(page.getByText("AID 50001", { exact: true })).toBeVisible();
});

test("home latest restores persisted data while SWR revalidates", async ({ page }) => {
  await installTauriMock(page, {
    latestItems: [{ id: "50003", name: "Persisted Recent", author: "Cached Author" }],
    latestDelayMs: 800,
  });

  await page.goto("/#/home/home");
  await expect(page.getByText("Persisted Recent", { exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("jm_home_latest_v1:10001")))
    .not.toBeNull();

  await page.reload();
  await expect(page.getByText("Persisted Recent", { exact: true })).toBeVisible({ timeout: 300 });
  await expect(page.getByRole("status", { name: "最近更新加载中" })).toHaveCount(0);

  await expect
    .poll(() =>
      page.evaluate(() =>
        ((window as any).__mockInvokeCalls as Array<{ cmd: string }>).filter((call) => call.cmd === "api_latest")
          .length,
      ),
    )
    .toBeGreaterThan(0);
});

test("search input stays editable during IME composition and returns results", async ({ page }) => {
  await installTauriMock(page, {
    searchItems: [
      { id: "1298961", name: "长十郎大战黑土", author: "臭弟弟" },
      { id: "1246367", name: "黑土本子 重制版", author: "EEGOES" },
    ],
  });

  await page.goto("/#/home/search");

  const input = page.getByPlaceholder("输入关键词 / JM12345");
  await expect(input).toBeVisible();

  await input.click();
  await input.dispatchEvent("compositionstart");
  await input.fill("黑土");
  await expect(input).toHaveValue("黑土");
  await input.dispatchEvent("compositionend", { data: "黑土" });

  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("长十郎大战黑土")).toBeVisible();
});

test("desktop reader shortcuts show menu and navigate back", async ({ page }) => {
  await installTauriMock(page);

  await page.goto("/#/reading/123/456?ct=Desktop%20Reader");

  const menu = page.locator(".fixed.left-0.right-0.bottom-0.z-50");
  await expect(menu).toHaveClass(/opacity-0/);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveClass(/opacity-100/);

  await page.keyboard.press("Backspace");
  await expect(page).toHaveURL(/\/#\/detail\/123$/);

  const cancelCalls = await page.evaluate(() => {
    const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
    return calls.filter((x) => x.cmd === "api_read_cancel").length;
  });
  expect(cancelCalls).toBeGreaterThan(0);
});

test("desktop reader arrow keys navigate chapters", async ({ page }) => {
  await installTauriMock(page, {
    albumSeries: [
      { id: "11", sort: 1, name: "One", images: ["00001.jpg"] },
      { id: "22", sort: 2, name: "Two", images: ["00001.jpg"] },
      { id: "33", sort: 3, name: "Three", images: ["00001.jpg"] },
    ],
  });

  await page.goto("/#/detail/123");
  await page.getByRole("button", { name: "第2话：Two", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/reading\/123\/22/);
  await expect(page.getByAltText("p1")).toBeVisible();

  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("正在切换到下一话 第3话：Three", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/#\/reading\/123\/33/);

  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("正在切换到上一话 第2话：Two", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/#\/reading\/123\/22/);
});

test("continuous reader preloads and keeps adjacent chapters scrollable both ways", async ({ page }) => {
  await installTauriMock(page, {
    continuousReading: true,
    albumSeries: [
      { id: "11", sort: 1, name: "One", images: ["00001.jpg"] },
      { id: "22", sort: 2, name: "Two", images: ["00001.jpg"] },
      { id: "33", sort: 3, name: "Three", images: ["00001.jpg"] },
    ],
  });

  await page.goto("/#/detail/123");
  await page.getByRole("button", { name: "第1话：One", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/reading\/123\/11/);

  const chapter11 = page.locator('[data-reading-chapter="11"]');
  const chapter22 = page.locator('[data-reading-chapter="22"]');
  const chapter33 = page.locator('[data-reading-chapter="33"]');
  await expect(chapter11).toHaveCount(1);
  await expect(chapter22).toHaveCount(1);
  await expect(chapter11.getByAltText("p1")).toBeVisible();
  await expect(chapter22.getByAltText("p1")).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        const loadedChapters = new Set(
          calls
            .filter((call) => call.cmd === "api_image_descramble_file")
            .map((call) => String(call.args?.url).match(/\/photos\/(\d+)\//)?.[1])
            .filter(Boolean),
        );
        return loadedChapters.size;
      }),
    )
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const progress = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return progress["jm:123"]?.chapterId;
      }),
    )
    .toBe("11");

  await chapter22.evaluate((node) => node.scrollIntoView({ block: "start" }));
  await expect(chapter22).toHaveAttribute("data-reading-active", "true");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const progress = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return progress["jm:123"]?.chapterId;
      }),
    )
    .toBe("22");
  await expect(chapter33).toHaveCount(1);
  await expect(chapter11).toHaveCount(1);

  await chapter33.evaluate((node) => node.scrollIntoView({ block: "start" }));
  await expect(chapter33).toHaveAttribute("data-reading-active", "true");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const progress = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return progress["jm:123"]?.chapterId;
      }),
    )
    .toBe("33");
  await expect(chapter11).toHaveCount(0);
  await expect(chapter22).toHaveCount(1);

  await chapter22.evaluate((node) => node.scrollIntoView({ block: "start" }));
  await expect(chapter22).toHaveAttribute("data-reading-active", "true");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const progress = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return progress["jm:123"]?.chapterId;
      }),
    )
    .toBe("22");
  await expect(chapter11).toHaveCount(1);
  await expect(chapter33).toHaveCount(1);
});

test("detail keeps work and chapter ids separate across reading navigation", async ({ page }) => {
  await installTauriMock(page, {
    latestItems: [{ id: "202", name: "ID Split Entry", author: "mock" }],
    albumId: "202",
    albumSeriesId: "100",
    albumSeries: [
      { id: "201", sort: 1, name: "One", images: ["00001.jpg"] },
      { id: "202", sort: 2, name: "Two", images: ["00001.jpg"] },
    ],
  });

  await page.goto("/#/home/home");
  await page.getByText("ID Split Entry", { exact: true }).click();
  await expect(page).toHaveURL(/\/#\/detail\/202$/);
  await expect(page.getByText("作品ID：100", { exact: true })).toBeVisible();
  await expect(page.getByText("入口ID：202", { exact: true })).toBeVisible();
  await expect(page.getByText("类型：多话 · 共 2 话", { exact: true })).toBeVisible();

  const progressBeforeReading = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}"),
  );
  expect(progressBeforeReading).toEqual({});

  await page.getByRole("button", { name: "从第1话开始", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/reading\/100\/201/);
  await expect(page.getByAltText("p1")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const all = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return all["jm:100"]?.chapterId;
      }),
    )
    .toBe("201");

  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/\/#\/reading\/100\/202/);
  await page.keyboard.press("Backspace");
  await expect(page).toHaveURL(/\/#\/detail\/202$/);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/home\/home$/);
});

test("detail migrates aliased progress to the canonical work id", async ({ page }) => {
  await installTauriMock(page, {
    albumId: "202",
    albumSeriesId: "100",
    albumSeries: [
      { id: "201", sort: 1, name: "One", images: ["00001.jpg"] },
      { id: "202", sort: 2, name: "Two", images: ["00001.jpg"] },
    ],
    readProgress: {
      "202": {
        updatedAt: 123456,
        chapterId: "202",
        pageIndex: 7,
      },
    },
  });

  await page.goto("/#/detail/202");
  await expect(page.getByRole("button", { name: "继续阅读", exact: true }).first()).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const all = JSON.parse(localStorage.getItem("jm_read_progress_v2") ?? "{}");
        return {
          canonicalChapter: all["jm:100"]?.chapterId,
          canonicalPage: all["jm:100"]?.pageIndex,
          aliasExists: Boolean(all["jm:202"]),
        };
      }),
    )
    .toEqual({ canonicalChapter: "202", canonicalPage: 7, aliasExists: false });
});


test("settings release build auto-checks update and downloads with progress", async ({ page }) => {
  await installTauriMock(page, {
    appVersion: "0.1.25+jm-20260312-000000",
    updateCheckInfo: {
      currentVersion: "0.1.25+jm-20260312-000000",
      currentTag: "jm-20260312-000000",
      latestTag: "jm-20260312-010000",
      hasUpdate: true,
      asset: {
        name: "jm.apk",
        url: "https://example.com/jm.apk",
        size: 123456,
      },
      isDev: false,
      compareMode: "tag",
      releaseUrl: "https://github.com/alexsunxl/jm-tauri/releases/latest",
    },
    updateDownloadPath: "/tmp/jm.apk",
  });

  await page.goto("/#/home/settings");

  await expect(page.getByText(/版本：0\.1\.25\+jm-20260312-000000（release）/)).toBeVisible();
  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls.filter((x) => x.cmd === "app_update_check").length;
      });
    })
    .toBeGreaterThan(0);

  await page.getByRole("button", { name: "自动更新", exact: true }).click();
  await expect(page.getByText(/正在下载\.\.\./)).toBeVisible();
  await expect(page.getByText(/正在下载\.\.\.\s*\d+%/)).toBeVisible();

  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        const downloadCalls = calls.filter((x) => x.cmd === "app_update_download").length;
        const openPathCalls = calls.filter((x) => x.cmd === "plugin:opener|open_path").length;
        return { downloadCalls, openPathCalls };
      });
    })
    .toEqual({ downloadCalls: 1, openPathCalls: 1 });
});

test("导航里不再有本地收藏，已缓存入口就位", async ({ page }) => {
  await installTauriMock(page);

  await page.goto("/#/home/home");

  await expect(page.getByRole("link", { name: "已缓存" })).toBeVisible();
  await expect(page.getByRole("link", { name: /本地收藏/ })).toHaveCount(0);
  await shot(page, "nav-cached-entry");
});

test("已缓存页列出缓存的本子（封面/标题/占用），并能删除", async ({ page }) => {
  await installTauriMock(page, {
    cachedAlbums: [
      { aid: "90001", title: "缓存的本子A", author: "作者A", bytes: 2048, files: 3, chapters: 2 },
      { aid: "90002", bytes: 1024, files: 1 },
    ],
  });

  await page.goto("/#/home/cached");

  await expect(page.getByText(/已缓存 · 2 个本子/)).toBeVisible();
  await expect(page.getByText("缓存的本子A")).toBeVisible();
  // 缓存里没存过元数据的条目会去接口补标题（mock 的 api_album 返回 AID xxx）
  await expect(page.getByText("AID 90002")).toBeVisible();
  await expect(page.getByText(/已存 2 话/)).toBeVisible();
  await shot(page, "cached-page");

  const filter = page.getByPlaceholder("按标题、作者或 AID 筛选");
  await filter.fill("作者A");
  await expect(page.getByText("缓存的本子A")).toBeVisible();
  await expect(page.getByText("AID 90002")).toHaveCount(0);
  await expect(page.getByText(/筛选出 1 个/)).toBeVisible();
  await filter.fill("");
  await expect(page.getByText("AID 90002")).toBeVisible();

  const deleteButton = page.getByRole("button", { name: "删除" }).first();
  await deleteButton.click();
  const dialog = page.getByRole("dialog", { name: "确认删除缓存" });
  await expect(dialog).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.body.style.overflow))
    .toBe("hidden");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(deleteButton).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.body.style.overflow))
    .toBe("");

  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(deleteButton).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() =>
        ((window as any).__mockInvokeCalls as Array<{ cmd: string }>).filter(
          (call) => call.cmd === "api_read_cache_remove",
        ).length,
      ),
    )
    .toBe(0);

  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();

  await expect(page.getByText(/已缓存 · 1 个本子/)).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls.filter((x) => x.cmd === "api_read_cache_remove").map((x) => x.args?.aid);
      }),
    )
    .toEqual(["90001"]);
});

test("分类排行末页条目较少时仍使用完整每页数量计算总页数", async ({ page }) => {
  const items = Array.from({ length: 140 }, (_, index) => ({
    id: String(70001 + index),
    name: `Category Item ${String(index + 1).padStart(3, "0")}`,
    author: "Category Author",
  }));
  await installTauriMock(page, {
    categories: [{ id: "1", name: "同人", slug: "doujin", total: items.length }],
    categorySearchItemsBySlug: { doujin: items },
    categoryPageSize: 60,
  });

  await page.goto("/#/home/category_rank");
  await page.getByRole("button", { name: "同人", exact: true }).click();

  await expect(page.getByText("页 1/3", { exact: true })).toBeVisible();
  await expect(page.getByText("当前页 60 条", { exact: true })).toBeVisible();

  const jumpInput = page.locator('input[type="number"]');
  await jumpInput.fill("3");
  await page.getByRole("button", { name: "跳转", exact: true }).click();

  await expect(page.getByText("页 3/3", { exact: true })).toBeVisible();
  await expect(page.getByText("当前页 20 条", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "下一页", exact: true })).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(() =>
        ((window as any).__mockInvokeCalls as Array<{ cmd: string; args?: { page?: string } }>)
          .filter((call) => call.cmd === "api_category_search")
          .map((call) => String(call.args?.page)),
      ),
    )
    .toContain("3");
});

test("分类搜索失败时显示错误，重试后恢复结果", async ({ page }) => {
  await installTauriMock(page, {
    categories: [{ id: "1", name: "同人", slug: "doujin", total: 1 }],
    categorySearchItemsBySlug: {
      doujin: [{ id: "71001", name: "Retry Category Item", author: "Retry Author" }],
    },
    categorySearchFailuresBySlug: { doujin: 1 },
  });

  await page.goto("/#/home/category_rank");
  await page.getByRole("button", { name: "同人", exact: true }).click();

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("category search failed (mock)");
  await alert.getByRole("button", { name: "重试", exact: true }).click();

  await expect(page.getByText("Retry Category Item", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("未收藏的本子可以收藏到指定收藏夹", async ({ page }) => {
  await installTauriMock(page, {
    favoriteFolders: [{ id: "2", name: "珍藏夹" }],
  });

  await page.goto("/#/detail/12345");
  await page.getByRole("button", { name: "收藏", exact: true }).click();

  await expect(page.getByText("收藏到收藏夹")).toBeVisible();
  await shot(page, "favorite-folder-picker");
  await page.getByRole("button", { name: "珍藏夹", exact: true }).click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return {
          toggle: calls.filter((x) => x.cmd === "api_favorite_toggle").length,
          movedTo: calls
            .filter((x) => x.cmd === "api_favorite_folder_move")
            .map((x) => x.args?.folderId),
        };
      }),
    )
    .toEqual({ toggle: 1, movedTo: ["2"] });
});

test("已收藏的本子可以在收藏夹之间移动，也能取消收藏", async ({ page }) => {
  await installTauriMock(page, {
    albumIsFavorite: true,
    favoriteFolders: [{ id: "7", name: "稍后再看" }],
  });

  await page.goto("/#/detail/12345");

  const openButton = page.getByRole("button", { name: "已收藏 · 移动", exact: true });
  await expect(openButton).toBeVisible();
  await openButton.click();

  await expect(page.getByText("移动到收藏夹")).toBeVisible();
  await page.getByRole("button", { name: "稍后再看", exact: true }).click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return {
          toggles: calls.filter((x) => x.cmd === "api_favorite_toggle").length,
          movedTo: calls
            .filter((x) => x.cmd === "api_favorite_folder_move")
            .map((x) => x.args?.folderId),
        };
      }),
    )
    // 已经收藏过，所以只移动、不重复 toggle
    .toEqual({ toggles: 0, movedTo: ["7"] });
});

test("收藏列表的封面显示已缓存角标", async ({ page }) => {
  await installTauriMock(page, {
    favorites: [
      { aid: "20001", title: "已缓存的本子", author: "A", coverUrl: "", addedAt: 1, updatedAt: 1 },
      { aid: "20002", title: "没缓存的本子", author: "B", coverUrl: "", addedAt: 2, updatedAt: 2 },
    ],
    cachedAlbums: [{ aid: "20001" }],
  });

  await page.goto("/#/home/favorites");
  await expect(page.getByText("已缓存的本子")).toBeVisible();

  // 只有已缓存的那个封面带角标（导航里也有「已缓存」字样，所以按数据属性找）
  await expect(page.locator('[data-cached-badge="20001"]')).toHaveCount(1);
  await expect(page.locator('[data-cached-badge="20002"]')).toHaveCount(0);
});

test("签到页可以手动签到并显示增加的金币与经验", async ({ page }) => {
  await installTauriMock(page, { dailySignedToday: false, dailyCheckMessage: "Jcoin:40 EXP:40" });

  await page.goto("/#/home/daily");

  await expect(page.getByText("9月-签到活动")).toBeVisible();
  await expect(page.locator('[data-daily-status="unsigned"]')).toContainText("今天还没签到");
  await expect(page.locator('[data-daily-status="unsigned"]')).toContainText("连续进度 14.3%");

  await page.getByRole("button", { name: "立即签到", exact: true }).click();

  // 用数据属性定位奖励块，避免和 Toast 里的文案撞车
  await expect(page.locator('[data-daily-reward="coin"]')).toHaveText(/\+40 金币/);
  await expect(page.locator('[data-daily-reward="exp"]')).toHaveText(/\+40 经验/);
  // 重新拉取后今天应变成已签到
  await expect(page.locator('[data-daily-status="signed"]')).toContainText("明天再来");
  await shot(page, "daily-checkin-success");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "api_daily_check")
          .map((x) => ({ userId: x.args?.userId, dailyId: String(x.args?.dailyId ?? "") }));
      }),
    )
    .toEqual([{ userId: "10001", dailyId: "72" }]);
});

test("今天已签到时签到页给出提示而不是奖励", async ({ page }) => {
  await installTauriMock(page, {
    dailySignedToday: true,
    dailyCheckMessage: "今天已經簽到過了",
  });

  await page.goto("/#/home/daily");

  await expect(page.locator('[data-daily-status="signed"]')).toContainText("明天再来");
  // 日历里今天那一格应标记为已签到
  const today = String(new Date().getDate()).padStart(2, "0");
  await expect(page.locator(`[data-daily-cell="${today}"]`)).toHaveAttribute(
    "data-daily-signed",
    "1",
  );

  await page.getByRole("button", { name: "再签一次", exact: true }).click();
  await expect(page.locator("[data-daily-message]")).toContainText("今天已經簽到過了");
  await expect(page.locator('[data-daily-reward="coin"]')).toHaveCount(0);
  await expect(page.locator('[data-daily-reward="exp"]')).toHaveCount(0);
});

test("签到页的自动打卡开关会持久化，侧边栏也能进入签到", async ({ page }) => {
  await installTauriMock(page);

  await page.goto("/#/home/home");
  await page.getByRole("link", { name: "签到", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/home\/daily$/);

  const toggle = page.getByRole("checkbox");
  await expect(toggle).not.toBeChecked();
  await toggle.check();

  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("jm_auto_sign")))
    .toBe("1");

  await page.reload();
  await expect(page.getByRole("checkbox")).toBeChecked();
});

test("手机端我的页面有签到入口", async ({ page }) => {
  await installTauriMock(page);
  await page.setViewportSize({ width: 412, height: 915 });

  await page.goto("/#/home/home");

  const bottomNav = page.locator(".mobile-bottom-nav");
  await expect(bottomNav).toBeVisible();
  await expect(bottomNav.getByText("我的", { exact: true })).toBeVisible();
  await shot(page, "daily-bottom-nav");

  await bottomNav.getByText("我的", { exact: true }).click();
  await page.getByRole("link", { name: /每日签到/ }).click();
  await expect(page).toHaveURL(/\/#\/home\/daily$/);
});

test("从收藏夹点进本子再返回，仍留在原来的收藏夹与页码", async ({ page }) => {
  await installTauriMock(page, {
    favoriteFolders: [{ id: "2", name: "珍藏夹" }],
    favoritesPageSize: 1,
    favorites: [
      { aid: "30001", title: "Alpha", author: "A", coverUrl: "", addedAt: 1, updatedAt: 1 },
      { aid: "30002", title: "Beta", author: "B", coverUrl: "", addedAt: 2, updatedAt: 2 },
    ],
  });

  await page.goto("/#/home/favorites?folder=2&page=2&sort=mp");

  const sortSelect = page.locator("select").nth(0);
  const folderSelect = page.locator("select").nth(1);
  await expect(sortSelect).toHaveValue("mp");
  await expect(folderSelect).toHaveValue("2");
  await expect(page.getByText("Beta", { exact: true })).toBeVisible();

  await page.getByText("Beta", { exact: true }).click();
  await expect(page).toHaveURL(/\/#\/detail\/30002$/);

  await page.getByRole("button", { name: "返回", exact: true }).click();

  // 返回后收藏夹、页码、排序都还在（以前会掉回默认收藏夹第 1 页）
  await expect(page).toHaveURL(/folder=2/);
  await expect(page).toHaveURL(/page=2/);
  await expect(page).toHaveURL(/sort=mp/);
  await expect(page.locator("select").nth(1)).toHaveValue("2");
  await expect(page.getByText("Beta", { exact: true })).toBeVisible();
  await shot(page, "favorites-folder-restored");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        const fav = calls.filter((x) => x.cmd === "api_favorites");
        const last = fav[fav.length - 1];
        return { folderId: String(last?.args?.folderId ?? ""), page: String(last?.args?.page ?? "") };
      }),
    )
    .toEqual({ folderId: "2", page: "2" });
});

test("收藏夹批量整理：多选后移动到指定收藏夹", async ({ page }) => {
  await installTauriMock(page, {
    favoriteFolders: [{ id: "9", name: "稍后再看" }],
    favorites: [
      { aid: "40001", title: "Alpha", author: "A", coverUrl: "", addedAt: 1, updatedAt: 1 },
      { aid: "40002", title: "Beta", author: "B", coverUrl: "", addedAt: 2, updatedAt: 2 },
      { aid: "40003", title: "Gamma", author: "C", coverUrl: "", addedAt: 3, updatedAt: 3 },
    ],
  });

  await page.goto("/#/home/favorites");
  await page.locator("[data-batch-toggle]").click();

  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByRole("button", { name: "Gamma", exact: true }).click();
  await expect(page.locator("[data-batch-bar]")).toContainText("已选 2 个");
  await expect(page.locator('[data-favorite-row="40001"]')).toHaveAttribute(
    "data-favorite-picked",
    "1",
  );

  await page.locator("[data-batch-move]").click();
  await shot(page, "favorites-batch-mode");
  await page.locator('[data-batch-move-target="9"]').click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "api_favorite_folder_move")
          .map((x) => ({ aid: String(x.args?.aid ?? ""), folderId: String(x.args?.folderId ?? "") }));
      }),
    )
    .toEqual([
      { aid: "40001", folderId: "9" },
      { aid: "40003", folderId: "9" },
    ]);
});

test("收藏夹批量整理：全选与反选，并可批量取消收藏", async ({ page }) => {
  await installTauriMock(page, {
    favorites: [
      { aid: "41001", title: "Alpha", author: "A", coverUrl: "", addedAt: 1, updatedAt: 1 },
      { aid: "41002", title: "Beta", author: "B", coverUrl: "", addedAt: 2, updatedAt: 2 },
      { aid: "41003", title: "Gamma", author: "C", coverUrl: "", addedAt: 3, updatedAt: 3 },
    ],
  });

  await page.goto("/#/home/favorites");
  await page.locator("[data-batch-toggle]").click();

  await page.getByRole("button", { name: "全选本页", exact: true }).click();
  await expect(page.locator("[data-batch-bar]")).toContainText("已选 3 个");

  await page.getByRole("button", { name: "反选本页", exact: true }).click();
  await expect(page.locator("[data-batch-bar]")).toContainText("已选 0 个");

  await page.getByRole("button", { name: "全选本页", exact: true }).click();
  await page.locator("[data-batch-unfavorite]").click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "api_favorite_toggle")
          .map((x) => String(x.args?.aid ?? ""));
      }),
    )
    .toEqual(["41001", "41002", "41003"]);
});

test("收藏夹批量整理：可跨页全选整个收藏夹", async ({ page }) => {
  await installTauriMock(page, {
    favoritesPageSize: 2,
    favorites: [
      { aid: "42001", title: "A1", author: "", coverUrl: "", addedAt: 1, updatedAt: 1 },
      { aid: "42002", title: "A2", author: "", coverUrl: "", addedAt: 2, updatedAt: 2 },
      { aid: "42003", title: "A3", author: "", coverUrl: "", addedAt: 3, updatedAt: 3 },
      { aid: "42004", title: "A4", author: "", coverUrl: "", addedAt: 4, updatedAt: 4 },
      { aid: "42005", title: "A5", author: "", coverUrl: "", addedAt: 5, updatedAt: 5 },
    ],
  });

  await page.goto("/#/home/favorites");
  await page.locator("[data-batch-toggle]").click();

  // 当前页只有 2 条
  await expect(page.locator("[data-favorite-row]")).toHaveCount(2);

  await page.getByRole("button", { name: "全选该收藏夹（所有页）", exact: true }).click();

  await expect(page.locator("[data-batch-bar]")).toContainText("已选 5 个");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls.filter((x) => x.cmd === "api_favorites").map((x) => String(x.args?.page ?? ""));
      }),
    )
    .toEqual(["1", "1", "2", "3"]);
});


test("游客态进入签到页会自动登录，登录成功后能拉到签到信息", async ({ page }) => {
  // 预置「跳过登录」的游客会话 + 已保存账密，模拟真实用户重启 App 后的状态
  await installTauriMock(page, {
    guestSession: true,
    latestItems: [{ id: "50020", name: "Daily After Login", author: "A" }],
  });
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/home/daily");

  // 应自动登录，然后页面自己拉到签到数据（而不是停在「正在自动登录」）
  await expect(page.getByText("9月-签到活动")).toBeVisible();
  await expect(page.locator('[data-daily-status="unsigned"]')).toContainText("今天还没签到");
  await expect(page.locator('[data-daily-status="unsigned"]')).not.toContainText("正在自动登录");

  // 登录用的是已保存的账密，且登录后会话被写回
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "login")
          .map((x) => ({ username: x.args?.username, password: x.args?.password }));
      }),
    )
    .toEqual([{ username: "e2e-user", password: "e2e-pass" }]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("jm_session_v1");
        if (!raw) return null;
        return JSON.parse(raw).user.uid as string;
      }),
    )
    .toBe("10001");

  // 更新后的会话确实被用于拉签到数据（user_id 不再是 guest）
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        const uids = calls.filter((x) => x.cmd === "api_daily").map((x) => String(x.args?.userId));
        return uids.length > 0 && uids.every((u) => u !== "guest" && u !== "");
      }),
    )
    .toBe(true);

  // 登录后立刻可以签到
  await page.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(page.locator('[data-daily-reward="coin"]')).toHaveText(/\+40 金币/);
});

test("启动时自动登录，不需要先进入书架或签到页", async ({ page }) => {
  // 游客会话会让「只看 session 是否存在」的启动逻辑误判为已登录
  await installTauriMock(page, {
    guestSession: true,
    latestItems: [{ id: "50021", name: "Startup Auto Login", author: "A" }],
  });
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/home/home");

  await expect(page.getByText("Startup Auto Login", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "login")
          .map((x) => ({ username: x.args?.username, password: x.args?.password }));
      }),
    )
    .toEqual([{ username: "e2e-user", password: "e2e-pass" }]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("jm_session_v1");
        if (!raw) return null;
        return JSON.parse(raw).user.uid as string;
      }),
    )
    .toBe("10001");
  // 首页请求也应使用刷新后的真实账号会话
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        const latestCalls = calls.filter((x) => x.cmd === "api_latest");
        return latestCalls.length > 0 &&
          latestCalls.every((x) => String(x.args?.cookies?.AVS ?? "") === "e2e-relogin");
      }),
    )
    .toBe(true);
});

test("已有有效会话启动时按开关自动签到一次", async ({ page }) => {
  await installTauriMock(page, { dailySignedToday: false });
  await page.addInitScript(() => {
    localStorage.setItem("jm_auto_sign", "1");
  });

  await page.goto("/#/home/home");

  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return {
          daily: calls.filter((call) => call.cmd === "api_daily").length,
          checks: calls
            .filter((call) => call.cmd === "api_daily_check")
            .map((call) => ({
              userId: call.args?.userId,
              dailyId: String(call.args?.dailyId ?? ""),
            })),
        };
      }),
    )
    .toEqual({ daily: 1, checks: [{ userId: "10001", dailyId: "72" }] });
});

test("没有保存凭据时进入签到页不会乱打接口，只提示需要登录", async ({ page }) => {
  await installTauriMock(page, { guestSession: true });

  await page.goto("/#/home/daily");

  await expect(page.locator('[data-daily-status]')).toContainText("需要登录后才能签到");
  // 没有凭据就不该发起 login，也不该用 guest 的 uid 去打签到接口
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls.filter((x) => x.cmd === "login").length;
      }),
    )
    .toBe(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string }>;
        return calls.filter((x) => x.cmd === "api_daily").length;
      }),
    )
    .toBe(0);
  // 签到按钮在此期间应不可点
  await expect(page.getByRole("button", { name: "立即签到", exact: true })).toBeDisabled();
});

test("登录态丢失时用已保存的账密自动补登，不再要求手动点登录", async ({ page }) => {
  await installTauriMock(page, {
    hasSession: false,
    latestItems: [{ id: "50010", name: "Auto Login Home", author: "A" }],
  });
  // addInitScript 按注册顺序执行，所以这里覆盖 mock 写入的默认值
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/login");

  // 不应停在登录页：应自动登录后跳到首页并渲染出内容
  await expect(page).toHaveURL(/\/#\/home\/home$/, { timeout: 5000 });
  await expect(page.getByText("Auto Login Home", { exact: true })).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string; args: any }>;
        return calls
          .filter((x) => x.cmd === "login")
          .map((x) => ({ username: x.args?.username, password: x.args?.password }));
      }),
    )
    .toEqual([{ username: "e2e-user", password: "e2e-pass" }]);
  // 补登后登录态应重新落盘
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("jm_session_v1");
        if (!raw) return null;
        return JSON.parse(raw).user.username as string;
      }),
    )
    .toBe("e2e-user");
});

test("没有保存密码时，登录态丢失仍要求手动登录", async ({ page }) => {
  await installTauriMock(page, { hasSession: false });

  await page.goto("/#/login");

  // 停在登录页，且没有发起任何 login 调用
  // 「登录」标签现在是 tab，表单内唯一同名 button 才是提交按钮。
  await expect(page.locator("form").getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await expect(page.getByLabel("用户名")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string }>;
        return calls.filter((x) => x.cmd === "login").length;
      }),
    )
    .toBe(0);
});

/**
 * 冷启动自动登录赶上网络失败时，凭据必须留着。
 *
 * 真机上就是这样丢的登录态：`login` 要逐个试候选域名，首屏又赶在域名探测
 * 完成之前，于是很容易在网络层失败；修复前这类失败和「密码错了」走同一条
 * 分支，`clearSession()` 把会话连同凭据一起清掉，表现就是「开机要重新登录」。
 */
test("自动登录遇到网络失败时保留凭据，不把用户踢回登录页", async ({ page }) => {
  await installTauriMock(page, {
    hasSession: false,
    loginShouldFail: true,
    loginFailKind: "network",
  });
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/login");

  // 确实尝试过自动登录
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string }>;
        return calls.filter((x) => x.cmd === "login").length;
      }),
    )
    .toBeGreaterThan(0);

  // 网络类失败不该动凭据：自动登录开关、用户名、密码都还在
  const kept = await page.evaluate(() => ({
    auto: localStorage.getItem("jm_auto_login"),
    save: localStorage.getItem("jm_save_password"),
    username: localStorage.getItem("jm_login_username"),
    password: localStorage.getItem("jm_login_password_b64"),
  }));
  expect(kept).toEqual({
    auto: "1",
    save: "1",
    username: "e2e-user",
    password: btoa("e2e-pass"),
  });
});

/** 反过来：账号密码错才是真失效，凭据该清就清。 */
test("自动登录因账号密码错误失败时才清掉登录态", async ({ page }) => {
  await installTauriMock(page, {
    hasSession: false,
    loginShouldFail: true,
    loginFailKind: "auth",
  });
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/login");

  // 停在登录页等用户手动处理
  await expect(page.getByLabel("用户名")).toBeVisible();
  // 会话被清掉（凭据本身仍保留，方便用户重试或改密码）
  const session = await page.evaluate(() => localStorage.getItem("jm_session_v1"));
  expect(session).toBeNull();
});

/** 域名被劫持/拦住时后端回的是 HTML 拦截页，也属于「换个域名再试」，不是密码错。 */
test("自动登录遇到拦截页（非 JSON 响应）时同样保留凭据", async ({ page }) => {
  await installTauriMock(page, {
    hasSession: false,
    loginShouldFail: true,
    loginFailKind: "network",
    loginFailMessage:
      'invalid json response: status=200, err=expected value at line 1 column 1, body_preview="<html>blocked</html>"',
  });
  await page.addInitScript(() => {
    localStorage.setItem("jm_save_password", "1");
    localStorage.setItem("jm_auto_login", "1");
    localStorage.setItem("jm_login_username", "e2e-user");
    localStorage.setItem("jm_login_password_b64", btoa("e2e-pass"));
  });

  await page.goto("/#/login");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (window as any).__mockInvokeCalls as Array<{ cmd: string }>;
        return calls.filter((x) => x.cmd === "login").length;
      }),
    )
    .toBeGreaterThan(0);

  const kept = await page.evaluate(() => ({
    auto: localStorage.getItem("jm_auto_login"),
    username: localStorage.getItem("jm_login_username"),
    password: localStorage.getItem("jm_login_password_b64"),
  }));
  expect(kept).toEqual({
    auto: "1",
    username: "e2e-user",
    password: btoa("e2e-pass"),
  });
});


