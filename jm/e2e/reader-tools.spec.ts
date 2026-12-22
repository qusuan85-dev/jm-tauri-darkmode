import { expect, test } from "@playwright/test";
import { installTauriMock } from "./support/tauriMock";

test.use({viewport:{width:390,height:844}, hasTouch:true, reducedMotion:"reduce"});

test("阅读菜单定位页面、调整亮度与间距，左右翻页可反转", async ({page}) => {
  await installTauriMock(page,{chapterImages:{"456":Array.from({length:48},(_,i)=>String(i+1)+".jpg")}});
  await page.goto("/#/reading/123/456?ct=试读");
  await expect(page.getByAltText("p1",{exact:true})).toBeVisible();
  await page.touchscreen.tap(195,400);
  const seek = page.getByRole("slider",{name:"章节进度"});
  await expect(seek).toHaveAttribute("max","48");
  await seek.fill("5");
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(900);
  await expect(seek).toHaveValue("5");
  await page.getByRole("slider",{name:"阅读亮度"}).fill("65");
  await expect(page.locator("[data-reader-dimmer]")).toHaveCSS("opacity","0.35");
  await page.getByLabel("图片间距").selectOption("16");
  await expect(seek).toHaveValue("5");
  await page.getByLabel("翻页方向").selectOption("rtl");
  await page.getByRole("button",{name:"关闭菜单"}).click();
  const y = await page.evaluate(()=>scrollY);
  await page.touchscreen.tap(22,330);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(y);
  await page.touchscreen.tap(371,330);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeLessThan(y+80);
  await page.reload();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("翻页方向")).toHaveValue("rtl");
  await expect(page.getByLabel("图片间距")).toHaveValue("16");
  await expect(page.getByRole("slider",{name:"阅读亮度"})).toHaveValue("65");
  await expect.poll(()=>page.locator("img").count()).toBeLessThan(26);
});

test("统计按周月年查看趋势，并从热力图打开当天作品",async({page})=>{
  await installTauriMock(page);
  await page.goto("/#/reading/123/456");
  await expect(page.getByAltText("p1",{exact:true})).toBeVisible();
  await page.evaluate(()=>{location.hash="/home/stats"});
  const chart=page.getByRole("region",{name:"阅读趋势"});
  await expect(chart).toContainText("近 7 天");
  await chart.getByText("月",{exact:true}).click();
  await expect(chart).toContainText("近 30 天");
  await chart.getByText("年",{exact:true}).click();
  await expect(chart).toContainText("近 12 个月");
  await page.locator('[aria-current="date"]').click();
  await expect(page.getByText("当天阅读")).toBeVisible();
  await page.locator('a[href*="/detail/123"]').first().click();
  await expect(page).toHaveURL(/detail\/123/);
});
