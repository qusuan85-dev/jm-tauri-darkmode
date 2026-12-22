import { expect, test } from "@playwright/test";
import { installTauriMock } from "./support/tauriMock";

test.use({ viewport: { width: 390, height: 844 } });

test("首屏失败等待手动重试，缓冲结果未显示完不提示到底", async ({ page }) => {
  await installTauriMock(page, {
    searchItems: Array.from({length: 30}, (_, i) => ({ id: String(i+1), name: "作品"+i, author: "作者" })),
  });
  await page.addInitScript(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    let failed = false;
    bridge.invoke = async (cmd: string, args: unknown) => {
      if (cmd === "api_search" && !failed) {
        failed = true;
        throw Error("模拟断网");
      }
      return invoke(cmd, args);
    };
  });
  await page.goto("/#/home/search?q=abc");
  await expect(page.getByText("模拟断网")).toBeVisible();
  await page.getByRole("button", { name: "重试" }).click();
  await expect(page.getByText("共 30 条 · 已加载 20")).toBeVisible();
  await expect(page.getByText(/已经到底了|已全部加载/)).toHaveCount(0);
  await page.getByRole("button", { name: "加载更多" }).click();
  await expect(page.getByText(/已经到底了 · 共 30 条/)).toBeVisible();
});

test("首页从本地记录继续阅读对应章节", async ({page}) => {
  await installTauriMock(page, {albumId:"123", albumSeries:[{id:"456",sort:1},{id:"457",sort:2}]});
  await page.addInitScript(() => localStorage.setItem("jm_read_progress_v2",JSON.stringify({
    "jm:123":{source:"jm", aid:"123", chapterId:"457", title:"示例作品", pageIndex:2, updatedAt:Date.now()}
  })));
  await page.goto("/#/home/home");
  await expect(page.getByText(/上次读到 · 第 2 页/)).toBeVisible();
  await page.getByRole("button",{name:/继续阅读/}).click();
  await expect(page).toHaveURL(/reading\/123\/457/);
});

test("长按收藏选中一项，切换为三列后仍可退出批量", async ({page}) => {
  await installTauriMock(page, { favorites:[{aid:"123",title:"测试作品",author:"作者",coverUrl:"",addedAt:1,updatedAt:1}] });
  await page.goto("/#/home/favorites");
  await page.getByRole("button",{name:"卡片"}).click();
  await page.getByRole("button",{name:"切换为三列"}).click();
  const card=page.locator('[data-favorite-card="123"]');
  await card.locator("button").first().click({delay:650});
  await expect(card).toHaveAttribute("data-favorite-picked","1");
  await page.getByRole("button",{name:"退出批量"}).click();
  await expect(card).toHaveAttribute("data-favorite-picked","0");
});

test("发现页恢复分类、排行和滚动位置", async ({page}) => {
  const items = Array.from({length: 36}, (_, i) => ({id:String(9000+i),name:"旅行"+i,author:"作者"}));
  await installTauriMock(page, {
    categories: [{id:"1", slug:"travel", name:"旅行", total:items.length}],
    categorySearchItemsBySlug: { travel:items },
  });
  await page.goto("/#/home/category_rank?tab=travel&sort=mv");
  await expect(page.getByText("旅行1", {exact:true})).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 650));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await page.getByRole("link", {name:"我的",exact:true}).click();
  await page.getByRole("link", {name:"发现",exact:true}).click();
  await expect(page.getByLabel("排行方式")).toHaveValue("mv");
  await expect(page.getByText("旅行1",{exact:true})).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
});

test("热力图只计入可见周内的活跃天数", async ({page}) => {
  await installTauriMock(page);
  await page.addInitScript(() => {
    const days: Record<string, unknown> = {};
    for (const offset of [0, 190]) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const key = [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
      days[key] = {ms:60000, chapters:1, comics:1, firstAt:+d, lastAt:+d};
    }
    localStorage.setItem("jm_read_stats_v1", JSON.stringify(days));
  });
  await page.goto("/#/home/stats");
  await expect(page.getByText(/最近 20 周 · 1 天有记录/)).toBeVisible();
});
