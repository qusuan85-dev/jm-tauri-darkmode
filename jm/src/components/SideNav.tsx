import { type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  CalendarCheck,
  Compass,
  UserRound,
  Clock,
  HardDriveDownload,
  Heart,
  Home,
  Library,
  Search,
  Settings,
  Tags,
  TrendingUp,
} from "lucide-react";

function Section(props: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
      <div className="mb-3 text-sm font-medium text-zinc-900">{props.title}</div>
      {props.children}
    </div>
  );
}

function MobileBottomNav() {
  const { pathname } = useLocation();
  const destinations = [
    { to: "/home/home", label: "首页", Icon: Home },
    { to: "/home/category_rank", label: "发现", Icon: Compass },
    { to: "/home/favorites", label: "书架", Icon: Library, children: ["/home/history", "/home/cached"] },
    { to: "/home/search", label: "搜索", Icon: Search },
    { to: "/home/settings", label: "我的", Icon: UserRound, children: ["/home/daily", "/home/stats"] },
  ];
  return (
    <nav aria-label="主导航" className="mobile-bottom-nav fixed left-0 right-0 z-30 px-4">
      <div className="glass glass-nav mx-auto flex max-w-[900px] rounded-[24px] p-1">
        {destinations.map(({ to, label, Icon, children }) => {
          const active = pathname === to || children?.includes(pathname);
          return (
            <Link key={to} to={to} aria-current={active ? "page" : undefined}
              className={`flex h-14 flex-1 flex-col items-center justify-center gap-1 rounded-[20px] text-[11px] transition-colors ${active ? "font-semibold text-accent" : "text-zinc-500"}`}>
              <Icon className="h-5 w-5" strokeWidth={active ? 2.6 : 1.8} aria-hidden />
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export default function SideNav(props: {
  variant?: "sidebar" | "bottom";
  user?: { username: string; uid: unknown; level?: number; levelName?: string };
}) {
  const variant = props.variant ?? "sidebar";
  const iconClass = "h-4 w-4";

  if (variant === "bottom") {
    return <MobileBottomNav />;
  }

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    [
      "flex h-10 items-center rounded-md border px-3 text-left",
      isActive ? "nav-active" : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50",
    ].join(" ");

  return (
    <div className="flex flex-col gap-3">
      <Section title="导航">
        <div className="flex flex-col gap-2 text-sm">
          <NavLink to="/home/home" end className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Home className={iconClass} />
              首页
            </span>
          </NavLink>
          <NavLink to="/home/favorites" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Heart className={iconClass} />
              在线收藏
            </span>
          </NavLink>
          <NavLink to="/home/cached" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <HardDriveDownload className={iconClass} />
              已缓存
            </span>
          </NavLink>
          <NavLink to="/home/daily" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <CalendarCheck className={iconClass} />
              签到
            </span>
          </NavLink>
          <NavLink to="/home/category_rank" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Tags className={iconClass} />
              分类与排行
            </span>
          </NavLink>
          <NavLink to="/home/history" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Clock className={iconClass} />
              浏览记录
            </span>
          </NavLink>
          <NavLink to="/home/stats" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <TrendingUp className={iconClass} />
              阅读统计
            </span>
          </NavLink>
          <NavLink to="/home/search" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Search className={iconClass} />
              搜索
            </span>
          </NavLink>
          <NavLink to="/home/settings" className={navLinkClass}>
            <span className="flex items-center gap-2 leading-none">
              <Settings className={iconClass} />
              设置
            </span>
          </NavLink>
        </div>
      </Section>

      {props.user ? (
        <Section title="登录信息">
          <div className="space-y-1 text-sm text-zinc-700">
            <div>{props.user.username}</div>
            <div>UID：{String(props.user.uid)}</div>
            {props.user.level != null ? <div>等级：LV{props.user.level}</div> : null}
            {props.user.levelName ? <div>称号：{props.user.levelName}</div> : null}
          </div>
        </Section>
      ) : null}
    </div>
  );
}
