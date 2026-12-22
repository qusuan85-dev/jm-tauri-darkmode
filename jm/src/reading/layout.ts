import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readStorage, writeStorage } from "../utils/storage";

export function usePageLayout() {
  const [mode, setMode] = useState(() => readStorage("jm_spread") || "single");
  const [trim, setTrim] = useState(() => readStorage("jm_trim") === "1");
  const [wide, setWide] = useState(
    () => window.innerWidth >= 760 || (window.innerWidth >= 600 && window.innerWidth > window.innerHeight),
  );
  useEffect(() => {
    const resize = () => setWide(innerWidth >= 760 || (innerWidth >= 600 && innerWidth > innerHeight));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    writeStorage("jm_spread", mode);
    writeStorage("jm_trim", trim ? "1" : "0");
  }, [mode, trim]);
  return { mode, setMode, trim, setTrim, spread: mode === "double" || (mode === "auto" && wide) };
}
type Margins = [number, number, number, number];
const cache = new Map<string, Margins>();
const empty: Margins = [0, 0, 0, 0];
export function useMargins(path?: string) {
  const [result, setResult] = useState<{ path: string; value: Margins }>();
  useEffect(() => {
    if (!path || cache.has(path)) return;
    let cancel = false;
    const timer = setTimeout(() => {
      void invoke<Margins>("api_page_margins", { cached: path })
        .then((value) => {
          if (
            !Array.isArray(value) ||
            value.length !== 4 ||
            value.some((n) => !Number.isFinite(n) || n < 0 || n > 0.13)
          )
            return;
          if (cache.size > 400) cache.clear();
          cache.set(path, value);
          if (!cancel) setResult({ path, value });
        })
        .catch(() => {});
    }, 100);
    return () => {
      clearTimeout(timer);
      cancel = true;
    };
  }, [path]);
  return path ? (cache.get(path) ?? (result?.path === path ? result.value : empty)) : empty;
}
