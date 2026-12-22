import { useEffect, useRef, useState } from "react";
import type { Session } from "../auth/session";
import { privateMode } from "../settings/privacy";
import { writeStorage } from "../utils/storage";
import { backup, parseBackup, restore } from "../settings/backup";

type Shell = {
  privacyOption?: (key: string) => boolean;
  setPrivacyOption?: (key: string, v: boolean) => boolean;
  writeBackup?: (s: string) => void;
  readBackup?: () => void;
};
const shell = (window as Window & { JMShell?: Shell }).JMShell;
const btn = "min-h-11 rounded-xl bg-zinc-100 px-3 text-sm font-medium text-accent disabled:opacity-50";
export default function PrivacyPanel({ session }: { session: Session }) {
  const [state, setState] = useState(() => ({
    lock: shell?.privacyOption?.("lock") || false,
    shield: shell?.privacyOption?.("shield") || false,
    private: privateMode(),
  }));
  const [notice, setNotice] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(false);
  const [incoming, setIncoming] = useState<ReturnType<typeof parseBackup>>();
  const input = useRef<HTMLInputElement>(null);
  function stage(text: string) {
    setIncoming(undefined);
    try {
      setIncoming(parseBackup(text));
      setMsg("");
    } catch {
      setMsg("无法读取备份，请选择有效的 JM JSON 文件（最多 6 MB）");
    }
  }
  useEffect(() => {
    const result = (e: Event) => setMsg((e as CustomEvent).detail ? "备份已保存" : "备份写入失败");
    const imported = (e: Event) => stage((e as CustomEvent).detail);
    window.addEventListener("jm-import", imported);
    window.addEventListener("jm-backup", result);
    return () => {
      window.removeEventListener("jm-import", imported);
      window.removeEventListener("jm-backup", result);
    };
  }, []);
  async function run(save: boolean) {
    setBusy(true);
    setMsg("");
    try {
      if (save) {
        const raw = await backup(session, online);
        if (shell?.writeBackup) shell.writeBackup(raw);
        else {
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
          a.download = "JM-backup.json";
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          setMsg("已请求下载备份，请检查下载目录");
        }
      } else if (incoming) {
        const missed = await restore(session, incoming);
        setIncoming(undefined);
        setMsg(
          "已合并本机数据，重新打开应用以加载所有设置。" +
            (missed ? missed + " 条进度未同步到原生数据库。" : ""),
        );
      }
    } catch (e) {
      setMsg("操作失败：" + String(e).slice(0, 120));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <details className="jm-options rounded-lg bg-white">
        <summary>隐私与安全{state.private ? " · 无痕中" : ""}</summary>
        <div className="space-y-2 px-4 pb-4 text-sm">
          {(
            [
              [
                "private",
                "无痕阅读",
                "不新增本地搜索记录、阅读进度和统计。图片缓存、主动保存的书签与服务端记录不受影响。",
              ],
              [
                "lock",
                "应用锁",
                "启动或从后台返回时使用系统验证，Android 11 及以上可用受支持的指纹或锁屏凭据。",
              ],
              ["shield", "隐藏后台预览", "隐藏最近任务预览并禁止截图、录屏。开启应用锁时自动生效。"],
            ] as const
          ).map(([key, name, desc]) => (
            <label key={key} className="flex min-h-14 items-center gap-3 py-2">
              <span className="flex-1">
                {name}
                <small className="mt-1 block text-xs leading-5 text-zinc-500">{desc}</small>
              </span>
              <input
                className="size-5"
                type="checkbox"
                aria-label={name}
                checked={state[key] || (key === "shield" && state.lock)}
                disabled={key !== "private" && (!shell?.setPrivacyOption || (key === "shield" && state.lock))}
                onChange={(e) => {
                  const v = e.target.checked;
                  const ok =
                    key === "private"
                      ? writeStorage("jm_private", v ? "1" : "0")
                      : shell?.setPrivacyOption?.(key, v);
                  setNotice(ok ? "" : key === "lock" ? "请先设置系统锁屏密码" : "未能保存");
                  if (ok) setState({ ...state, [key]: v });
                }}
              />
            </label>
          ))}
          <p role="status" className="text-xs text-zinc-500">
            {notice || (!shell?.setPrivacyOption ? "应用锁和后台遮挡仅在安卓客户端可用。" : "")}
          </p>
        </div>
      </details>
      <details className="jm-options rounded-lg bg-white">
        <summary>备份与恢复</summary>
        <div className="space-y-3 p-4 text-xs leading-5 text-zinc-600">
          <p>包含本机进度、统计、阅读设置、书架、关注与书签。JSON 为明文，不包含密码、登录凭据或图片。</p>
          <label className="flex min-h-10 items-center gap-2">
            <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} />
            同时读取在线收藏清单
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button className={btn} disabled={busy} onClick={() => run(true)}>
              导出备份
            </button>
            <button
              className={btn}
              disabled={busy}
              onClick={() => (shell?.readBackup ? shell.readBackup() : input.current?.click())}
            >
              选择备份
            </button>
            <input
              hidden
              ref={input}
              type="file"
              accept=".json,application/json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) stage(f.size > 24 * 1024 * 1024 ? "" : await f.text());
              }}
            />
          </div>
          {incoming && (
            <div className="rounded-xl bg-zinc-100 p-3">
              <p>
                {incoming.date.slice(0, 10)} · {incoming.favorites.length} 部收藏
              </p>
              <p>
                合并到当前账号，保留较新的阅读进度。相同日期的统计、同名设置与书架条目以备份为准。收藏加入「备份收藏」标签，不修改线上收藏。
              </p>
              <div className="flex gap-2">
                <button className={btn} disabled={busy} onClick={() => run(false)}>
                  确认恢复
                </button>
                <button className={btn} disabled={busy} onClick={() => setIncoming(undefined)}>
                  取消
                </button>
              </div>
            </div>
          )}
          <div role="status">{busy ? "正在处理…" : msg}</div>
        </div>
      </details>
    </>
  );
}
