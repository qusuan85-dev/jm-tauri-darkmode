import { expect, test } from "@playwright/test";

import { installTauriMock } from "./support/tauriMock";

/** 手机屏宽下的热力图：格子不能太小，且今天必须在最右列。 */
test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

test("手机屏宽下热力图按屏宽收缩周数，今天的格子在最右列", async ({ page }) => {
  await installTauriMock(page);
  await page.addInitScript(() => {
    const now = new Date();
    const key = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
    localStorage.setItem(
      "jm_read_stats_v1",
      JSON.stringify({
        [key]: {
          ms: 42 * 60_000,
          chapters: 4,
          comics: 1,
          firstAt: now.getTime(),
          lastAt: now.getTime(),
        },
      }),
    );
  });

  await page.goto("/#/home/stats");
  const grid = page.getByRole("grid", { name: "阅读热力图" });
  await expect(grid).toBeVisible();

  const cells = page.getByRole("gridcell");
  const count = await cells.count();
  expect(count % 7).toBe(0);
  // 手机比桌面窄，周数必须更少（否则就是没做自适应）。
  expect(count / 7).toBeLessThanOrEqual(24);

  // 今天那格：在最右列（列索引最大），并且是启用的。
  const box = await page.locator('[role="gridcell"][aria-current="date"]').boundingBox();
  const all = await cells.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().left).filter((v, i, a) => a.indexOf(v) === i),
  );
  const maxLeft = Math.max(...all);
  expect(Math.abs((box?.x ?? 0) - maxLeft)).toBeLessThan(2);

  const daysToSunday = await page.evaluate(() => (7 - new Date().getDay()) % 7);
  const disabled = await cells.evaluateAll((els) =>
    els.filter((el) => (el as HTMLButtonElement).disabled).length,
  );
  expect(disabled).toBe(daysToSunday);
});
