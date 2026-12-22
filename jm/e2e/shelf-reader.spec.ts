import { test, expect } from "@playwright/test";
import { installTauriMock } from "./support/tauriMock";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
const favorites = [{ aid: "123", title: "旅行", author: "A", coverUrl: "", addedAt: 1, updatedAt: 1 }];
const chapterImages = { "456": Array.from({ length: 20 }, (_, i) => i + ".jpg") };

test("待看和阅读状态持久化，随机只选未读收藏", async ({ page }) => {
  await installTauriMock(page, { favorites });
  await page.goto("/#/detail/123");
  await page.getByRole("button", { name: "稍后阅读" }).click();
  await page.getByRole("button", { name: "标签", exact: true }).click();
  await page.getByPlaceholder("标签用逗号分隔").fill("夏天，旅行，旅行");
  await page.getByText("保存标签").click();
  await page.goto("/#/home/favorites?view=local");
  await page.reload();
  await expect(page.getByText("# 旅行")).toHaveCount(1);
  await page.getByText("待看 1").click();
  await page.getByLabel("旅行 阅读状态").selectOption("搁置");
  await expect(page.getByText("随机一本")).toBeDisabled();
  await page.reload();
  await expect(page.getByText("搁置 1")).toBeVisible();
  await page.getByLabel("旅行 阅读状态").selectOption("未读");
  await page.getByText("随机一本").click();
  await expect(page).toHaveURL(/detail\/123/);
  await expect(page.getByText("已加入待看")).toBeVisible();
});

test("追更初始不报旧章节，重复刷新去重，跳转新章", async ({ page }) => {
  await installTauriMock(page, { favorites, albumSeries: [{ id: "456", sort: 1, name: "one" }] });
  await page.addInitScript(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const old = bridge.invoke;
    let n = 0;
    bridge.invoke = async (cmd: string, args: any) => {
      const result = await old(cmd, args);
      if (cmd === "api_album" && n++ > 0) result.series.push({ id: "457", sort: 2, name: "two" });
      return result;
    };
  });
  await page.goto("/#/home/favorites?view=updates");
  await page.getByText(/追更整夹收藏/).click();
  await expect(page.getByText("暂无新章", { exact: false })).toBeVisible();
  await page.getByText("检查更新").click();
  await expect(page.getByLabel("1 话更新")).toBeVisible();
  await page.getByText("检查更新").click();
  await expect(page.getByText("1 话待阅读")).toBeVisible();
  await page.getByText(/阅读新章/).click();
  await expect(page).toHaveURL(/reading\/123\/457/);
});

test("书签备注、自动滚动与暂停、前台计时", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.goto("/#/reading/123/456");
  await expect(page.getByAltText("p1", { exact: true })).toBeVisible();
  await page.touchscreen.tap(195, 350);
  await page.getByText("书签", { exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(/备注/).fill("再看一次");
  await dialog.getByText("添加书签").click();
  await dialog.getByText("再看一次").click();
  await page.keyboard.press("Escape");
  await page.getByText("自动滚动", { exact: true }).click();
  await dialog.getByText("2×", { exact: true }).click();
  const y = await page.evaluate(() => scrollY);
  await dialog.getByText("开始滚动").click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y + 25);
  await page.touchscreen.tap(195, 300);
  await expect(page.getByLabel("暂停滚动")).toHaveCount(0);
  await page.getByText("计时", { exact: true }).click();
  await dialog.getByText("5 分", { exact: true }).click();
  await expect(page.getByText("5:00", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByAltText("p1", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /书签/ }).click();
  await expect(dialog.getByText("再看一次")).toBeVisible();
});

test("长按图片并放大指定页", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.goto("/#/reading/123/456");
  const img = page.getByAltText("p1", { exact: true });
  await expect(img).toBeVisible();
  const box = (await img.boundingBox())!;
  await page.mouse.move(195, box.y + 60);
  await page.mouse.down();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("放大")).toBeVisible();
  await page.mouse.up();
  await dialog.getByText("放大").click();
  await dialog.getByLabel("缩放图片").fill("3");
  await expect(dialog.getByAltText("放大图片")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

test("整夹载入包含其它分页，手动取消追更后刷新不恢复", async ({ page }) => {
  await installTauriMock(page, {
    favorites: [...favorites, { ...favorites[0], aid: "124", title: "第二本" }],
    favoritesPageSize: 1,
  });
  await page.goto("/#/home/favorites?view=local");
  await page.getByText(/载入整个收藏夹/).click();
  await expect(page.getByText("第二本", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "追更", exact: true }).click();
  await page.getByText(/追更整夹收藏/).click();
  await expect(page.getByText("取消追更")).toHaveCount(2);
  await page.getByText("取消追更").first().click();
  await page.reload();
  await expect(page.getByText("取消追更")).toHaveCount(1);
});

test("首页检查过期追更，半小时内重复进入复用结果", async ({ page }) => {
  await installTauriMock(page, {
    albumSeries: [
      { id: "456", sort: 1 },
      { id: "457", sort: 2 },
    ],
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "jm_shelf_v1:10001",
      JSON.stringify({
        "123": {
          aid: "123",
          title: "旅行",
          checked: Date.now() - 3600000,
          chapters: [{ id: "456", sort: 1 }],
        },
      }),
    );
  });
  await page.goto("/#/home/home");
  await page.getByText(/我的追更 · 1 话更新/).click();
  await expect(page.getByText("1 话待阅读")).toBeVisible();
  const calls = await page.evaluate(
    () =>
      (window as any).__mockInvokeCalls.filter((c: any) => c.cmd === "api_album" && c.args.id === "123")
        .length,
  );
  expect(calls).toBe(1);
});

test("长按保存传递当前页的已处理图片和默认目录", async ({ page }) => {
  await installTauriMock(page, { chapterImages });
  await page.addInitScript(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const old = bridge.invoke;
    bridge.invoke = async (cmd: string, args: any) => {
      if (cmd === "api_save_page") {
        (window as any).savePageArgs = args;
        return "JM/page.jpg";
      }
      return old(cmd, args);
    };
  });
  await page.goto("/#/reading/123/456");
  const img = page.getByAltText("p1", { exact: true });
  await expect(img).toBeVisible();
  await page.mouse.move(195, (await img.boundingBox())!.y + 65);
  await page.mouse.down();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("保存")).toBeVisible();
  await page.mouse.up();
  await dialog.getByText("保存").click();
  await expect(dialog.getByText(/已保存到/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).savePageArgs)).toEqual({
    page: 1,
    cached: "/tmp/mock-reader-image.jpg",
    dest: "C:/mock-export/JM",
  });
});
