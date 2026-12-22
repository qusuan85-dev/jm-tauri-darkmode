import { expect, test, type Page } from "@playwright/test";

import { installTauriMock } from "./support/tauriMock";

/**
 * Android shell behaviour, exercised against the real stylesheet.
 *
 * The native half lives in `src-tauri/gen/android/.../MainActivity.kt` and
 * `tauri-plugin-edge-to-edge`, neither of which can run here, so the two things
 * they own are faked exactly as they behave on a device:
 *
 * - `window.JMShell`, installed before the app boots (the app decides it is on
 *   Android by its presence, see src/platform/shell.ts),
 * - the `safeAreaChanged` event plus the inline `--safe-area-*` custom
 *   properties the plugin writes on every inset change.
 *
 * Everything else — the padding, the scrim, the keyboard room, the reader's
 * immersive calls — is the shipping code.
 */

type ShellCalls = {
  immersive: boolean[];
  keepScreenOn: boolean[];
  volumeKeys: boolean[];
  backInterception: boolean[];
  darkBars: boolean | null;
};

/** Installs a fake Android shell bridge that records every call. */
async function installAndroidShell(page: Page) {
  await page.addInitScript(() => {
    const calls: ShellCalls = {
      immersive: [],
      keepScreenOn: [],
      volumeKeys: [],
      backInterception: [],
      darkBars: null,
    };
    (window as unknown as { __shellCalls: ShellCalls }).__shellCalls = calls;
    (window as unknown as { JMShell: unknown }).JMShell = {
      setDarkSystemBars: (dark: boolean) => {
        calls.darkBars = dark;
      },
      setImmersive: (enabled: boolean) => {
        calls.immersive.push(enabled);
      },
      setKeepScreenOn: (enabled: boolean) => {
        calls.keepScreenOn.push(enabled);
      },
      setVolumeKeyPaging: (enabled: boolean) => {
        calls.volumeKeys.push(enabled);
      },
      setBackInterception: (enabled: boolean) => {
        calls.backInterception.push(enabled);
      },
    };
  });
}

const shellCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shellCalls: ShellCalls }).__shellCalls);

/** Replays what the edge-to-edge plugin injects on an inset change. */
async function pushInsets(
  page: Page,
  insets: {
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    keyboardHeight?: number;
    keyboardVisible?: boolean;
  },
) {
  const detail = {
    top: insets.top ?? 0,
    bottom: insets.bottom ?? 0,
    left: insets.left ?? 0,
    right: insets.right ?? 0,
    keyboardHeight: insets.keyboardHeight ?? 0,
    keyboardVisible: insets.keyboardVisible ?? false,
  };
  await page.evaluate((payload) => {
    const root = document.documentElement;
    root.style.setProperty("--safe-area-inset-top", `${payload.top}px`);
    root.style.setProperty("--safe-area-inset-right", `${payload.right}px`);
    root.style.setProperty("--safe-area-inset-bottom", `${payload.bottom}px`);
    root.style.setProperty("--safe-area-inset-left", `${payload.left}px`);
    root.style.setProperty("--safe-area-top", `${payload.top}px`);
    root.style.setProperty("--safe-area-right", `${payload.right}px`);
    root.style.setProperty("--safe-area-bottom", `${payload.bottom}px`);
    root.style.setProperty("--safe-area-left", `${payload.left}px`);
    root.style.setProperty("--keyboard-height", `${payload.keyboardHeight}px`);
    root.style.setProperty("--keyboard-visible", payload.keyboardVisible ? "1" : "0");
    window.dispatchEvent(new CustomEvent("safeAreaChanged", { detail: payload }));
  }, detail);
}

async function style(page: Page, selector: string, prop: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p as string).trim(), prop);
}

/** The reader's scroll container — present as soon as a chapter mounts. */
const readerRoot = (page: Page) =>
  page.locator("div.safe-area-top.safe-area-bottom.relative").first();

/** The search field, located the way the other specs locate it. */
const searchInput = (page: Page) => page.getByPlaceholder("输入关键词 / JM12345");

test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

test("Android shell 标记平台，并把安全区补进流式内容与固定底栏", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/home/home");
  await expect(page.locator("html")).toHaveAttribute("data-shell", "android");

  // Portrait first: no left/right notch.
  await pushInsets(page, { top: 24, bottom: 48 });

  // `.safe-area-top` has to *add* the page's own padding, not replace it.
  const home = "div.safe-area-top.home-mobile-safe-bottom";
  expect(await style(page, home, "padding-top")).toBe("40px"); // 24 + 1rem
  expect(await style(page, ".mobile-bottom-nav", "bottom")).toBe("56px"); // 48 + 0.5rem

  // The scrim is what keeps the status-bar strip readable while the page
  // scrolls under it (its height animates in with the inset, hence the poll).
  await expect.poll(() => style(page, ".jm-status-scrim", "height")).toBe("24px");

  // Landscape on a notched panel: the flow clears the notch, and the fixed bar
  // insets itself because it cannot inherit #root's padding.
  await pushInsets(page, { top: 24, bottom: 48, left: 40, right: 40 });
  expect(await style(page, "#root", "padding-left")).toBe("40px");
  expect(await style(page, ".mobile-bottom-nav", "left")).toBe("40px");
  expect(await style(page, ".mobile-bottom-nav", "right")).toBe("40px");
});

test("Android 上聚焦输入框不再触发整页放大（16px 下限）", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/home/search");
  const input = searchInput(page);
  await expect(input).toBeVisible();

  // Compact on desktop, but big enough for WebView not to zoom on a phone.
  expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  expect(await style(page, "button", "touch-action")).toBe("manipulation");
});

test("软键盘弹出：给文档留出高度、抬升底部弹层、隐藏悬浮底栏", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/reading/123/456?ct=Keyboard%20Check");
  await expect(readerRoot(page)).toBeVisible();

  expect(await style(page, ".jm-sheet-bottom", "bottom")).toBe("0px");

  await pushInsets(page, { top: 24, bottom: 0, keyboardHeight: 320, keyboardVisible: true });

  await expect(page.locator("html")).toHaveClass(/jm-keyboard-open/);
  expect(await style(page, "body", "padding-bottom")).toBe("320px");
  // The bottom sheet is `position: fixed`, so the document padding does not
  // move it — it has to lift itself clear of the keyboard.
  await expect.poll(() => style(page, ".jm-sheet-bottom", "bottom")).toBe("320px");

  await pushInsets(page, { top: 24, bottom: 48, keyboardHeight: 0, keyboardVisible: false });
  await expect(page.locator("html")).not.toHaveClass(/jm-keyboard-open/);
  // The sheet animates `bottom` (transition-all), so let it settle.
  await expect.poll(() => style(page, ".jm-sheet-bottom", "bottom")).toBe("48px");
});

test("阅读器进沉浸模式并常亮，离开时还原；返回键先关菜单", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/reading/123/456?ct=Immersive%20Check");
  await expect(readerRoot(page)).toBeVisible();

  // Both flags are set from React effects, so poll instead of sampling once.
  await expect.poll(async () => (await shellCalls(page)).immersive).toContain(true);
  await expect.poll(async () => (await shellCalls(page)).keepScreenOn).toContain(true);

  // Nothing claims the gesture while the menu is closed: the native side then
  // walks the WebView history itself.
  expect(await page.evaluate(() => (window as any).__jmConsumeBack?.())).toBe(false);

  const menu = page.locator(".fixed.left-0.right-0.bottom-0.z-50");
  await expect(menu).toHaveClass(/opacity-0/);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveClass(/opacity-100/);

  // With the menu open the page answers back itself, and the menu closes
  // instead of the chapter (or the app) being left. The handler is registered
  // from a React effect, so give it the frame it needs.
  await expect
    .poll(() => page.evaluate(() => (window as any).__jmConsumeBack?.()))
    .toBe(true);
  await expect(menu).toHaveClass(/opacity-0/);

  // Leaving the reader restores the system bars and lets the screen sleep.
  await page.keyboard.press("Backspace");
  await expect(page).toHaveURL(/\/#\/detail\/123$/);
  // Unmount runs after the route swap, hence the polls.
  await expect
    .poll(async () => (await shellCalls(page)).immersive.at(-1))
    .toBe(false);
  await expect
    .poll(async () => (await shellCalls(page)).keepScreenOn.at(-1))
    .toBe(false);
});

test("阅读路由不挂状态栏遮罩，图片不吃长按菜单", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/home/home");
  await pushInsets(page, { top: 24, bottom: 48 });
  await expect(page.locator(".jm-status-scrim")).toHaveCount(1);

  await page.goto("/#/reading/123/456?ct=Scrim%20Check");
  await expect(readerRoot(page)).toBeVisible();
  await expect(page.locator(".jm-status-scrim")).toHaveCount(0);

  // `draggable={false}` never covered Android's long-press sheet; the image is
  // out of the hit test, and the tap still reaches the menu toggle.
  await expect(page.getByAltText("p1").first()).toBeAttached();
  expect(await style(page, 'img[alt="p1"]', "pointer-events")).toBe("none");

  // The reader's own container must not hand two quick taps to the Zoomer.
  expect(await style(page, ".safe-area-top.safe-area-bottom.relative", "touch-action")).toBe(
    "manipulation",
  );
});

test("设置页的 Android 阅读开关只在该平台出现，并可持久化", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/home/settings");
  const immersion = page.getByRole("checkbox", { name: /沉浸式阅读/ });
  await expect(immersion).toBeVisible();
  await expect(immersion).toBeChecked(); // on by default

  const volumeKeys = page.getByRole("checkbox", { name: /音量键翻页/ });
  await expect(volumeKeys).not.toBeChecked(); // opt-in
  // Click the label text: it is what the user taps, and it stays put while the
  // card re-renders.
  await page.getByText("音量键翻页", { exact: true }).click();
  await expect(volumeKeys).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("jm_read_volume_keys"))).toBe("1");

  await page.getByText("沉浸式阅读", { exact: true }).click();
  await expect(immersion).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("jm_read_immersive"))).toBe("0");

  // The reader picks the switches up: no immersive call this time, and the
  // rocker is claimed.
  await page.goto("/#/reading/123/456?ct=Settings%20Check");
  await expect(readerRoot(page)).toBeVisible();
  const shell = await shellCalls(page);
  expect(shell.immersive, JSON.stringify(shell)).not.toContain(true);
  expect(shell.volumeKeys, JSON.stringify(shell)).toContain(true);

  // …and the volume rocker drives a page turn while a chapter is open. The
  // scroll itself is recorded rather than measured: one image is not enough to
  // make the page scrollable.
  await page.evaluate(() => {
    const state = window as unknown as { __scrollCalls: ScrollToOptions[] };
    state.__scrollCalls = [];
    const original = window.scrollBy.bind(window);
    window.scrollBy = ((options: ScrollToOptions) => {
      state.__scrollCalls.push(options);
      original(options);
    }) as typeof window.scrollBy;
  });
  await page.evaluate(() => (window as any).__jmVolumeKey?.(1));
  const down = await page.evaluate(
    () => (window as unknown as { __scrollCalls: ScrollToOptions[] }).__scrollCalls[0]?.top ?? 0,
  );
  expect(down).toBeGreaterThan(0);

  // The other direction goes back up.
  await page.evaluate(() => (window as any).__jmVolumeKey?.(-1));
  const up = await page.evaluate(
    () => (window as unknown as { __scrollCalls: ScrollToOptions[] }).__scrollCalls[1]?.top ?? 0,
  );
  expect(up).toBeLessThan(0);
});

test("没有原生桥时这些改动完全惰性（桌面 / 浏览器）", async ({ page }) => {
  await installTauriMock(page);

  await page.goto("/#/home/home");
  await expect(page.locator("html")).not.toHaveAttribute("data-shell", "android");

  // 0px strips: the scrim and the bottom-bar keyboard offset are inert.
  expect(await style(page, ".jm-status-scrim", "height")).toBe("0px");
  expect(await style(page, ".mobile-bottom-nav", "bottom")).toBe("8px"); // 0 + 0.5rem

  // Android-only switches are not offered, and the search field stays legible.
  await page.goto("/#/home/settings");
  await expect(page.getByRole("checkbox", { name: /音量键翻页/ })).toHaveCount(0);

  await page.goto("/#/home/search");
  const input = searchInput(page);
  await expect(input).toBeVisible();
  expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
});

test("触摸端点击目标：列表/卡片切换按钮不低于 36px", async ({ page }) => {
  await installTauriMock(page);
  await installAndroidShell(page);

  await page.goto("/#/home/home");
  const toggle = page.locator('div[role="group"][aria-label="结果展示方式"] button').first();
  await expect(toggle).toBeVisible();
  const box = await toggle.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(36);
});