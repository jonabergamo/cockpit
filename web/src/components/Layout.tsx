import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { markSeen, needsYou, useBadges } from "../lib/badges";
import { useConnected } from "../lib/live";
import { place, useNavGroups, type NavItem } from "../lib/nav";
import { useAppConfig } from "../lib/queries";
import { useSettings } from "../lib/cost";
import { fontStore } from "../lib/fonts";
import { themeStore } from "../lib/theme";
import { CommandPalette } from "./CommandPalette";
import { UsageMini } from "./UsageMini";
import { UpdateNotice, WhatsNew } from "./Updates";
import { TerminalLauncher } from "./TerminalLauncher";
import { RunSomething } from "./RunSomething";
import { NewTaskModal } from "./NewTask";
import { AskPanel } from "./AskPanel";
import { WrapUpModal } from "./WrapUp";
import { SessionStrip } from "./SessionStrip";
import { PilotBar } from "./PilotBar";
import { ThemePicker } from "./ThemePicker";
import { notifyStore, useNotifyMode, type NotifyMode } from "../lib/notifications";
import { NavBadge } from "./NavBadge";
import { FocusButton } from "./Focus";
import { Kbd } from "./ui";


// Back and forward inside the desktop app, which has no browser buttons of its own. The app tells us when
// there's somewhere to go; the same moves are on ⌘[ ⌘] (Alt+arrows on Linux), the mouse and the trackpad.
function DesktopNav() {
  const [can, setCan] = useState({ back: false, forward: false });
  useEffect(() => window.desktop?.onNavState?.(setCan), []);
  const mac = window.desktop?.platform === "darwin";
  const btn = "size-7 grid place-items-center rounded text-muted hover:text-ink hover:bg-ground disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-muted";
  return (
    <div className="flex items-center gap-0.5 ml-auto">
      <button className={btn} disabled={!can.back} onClick={() => window.desktop?.back?.()} title={`Back (${mac ? "⌘[" : "Alt+←"})`} aria-label="Back">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
      </button>
      <button className={btn} disabled={!can.forward} onClick={() => window.desktop?.forward?.()} title={`Forward (${mac ? "⌘]" : "Alt+→"})`} aria-label="Forward">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
      </button>
    </div>
  );
}

const NOTIFY_NEXT: Record<NotifyMode, NotifyMode> = { background: "always", always: "off", off: "background" };
const NOTIFY_LABEL: Record<NotifyMode, string> = { background: "Alerts when away", always: "Alerts always", off: "Alerts off" };

// cycles: only when cockpit isn't focused, always, off
function NotifyToggle() {
  const mode = useNotifyMode();
  return (
    <button onClick={() => notifyStore.set(NOTIFY_NEXT[mode])} className={`hover:text-ink ${mode === "off" ? "line-through" : ""}`} title="Notify me when a session is waiting, a review or call is ready, or usage passes 80%">
      {NOTIFY_LABEL[mode]}
    </button>
  );
}

// the logo in the theme's own colours
const Logo = () => (
  <svg viewBox="50 50 412 412" className="size-6" aria-hidden>
    <rect x="50" y="50" width="412" height="412" rx="92" fill="var(--ground)" stroke="var(--line)" strokeWidth="8" />
    <path d="M 314.7 185.3 A 100 100 0 1 0 314.7 326.7" fill="none" stroke="var(--cobalt)" strokeWidth="56" strokeLinecap="round" />
    <circle cx="354" cy="256" r="32" fill="var(--amber)" />
  </svg>
);

export function Layout() {
  const connected = useConnected();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const [menu, setMenu] = useState(false);
  const groups = useNavGroups();
  const nav = [...groups.core, ...groups.plugins, groups.settings, ...groups.tabs, ...groups.extra];
  const badges = useBadges();
  const isActive = (n: NavItem) => (n.to === "/" ? path === "/" : [n.to, n.id, ...(n.also ?? [])].some((p) => path.startsWith(p)));
  const item = (n: NavItem) => {
    const active = isActive(n);
    const badge = badges[n.id];
    return (
      <Link
        key={n.id}
        to={n.to}
        search={n.search as never}
        title={[n.key ? `${n.label} (g ${n.key})` : n.label, badge?.title].filter(Boolean).join(" · ")}
        className={`flex items-center gap-2 h-8 px-2.5 rounded-md text-[14px] ${active ? "bg-cobalt-soft text-cobalt font-medium" : "text-muted hover:text-ink hover:bg-ground"}`}
      >
        <span className="flex-1 truncate">{n.label}</span>
        <NavBadge badge={badge} />
      </Link>
    );
  };
  // only what's in the sidebar counts, so a hidden screen never lights the menu button
  const sidebar = [...groups.core, ...groups.plugins];
  const calling = sidebar.some((n) => needsYou(badges[n.id]));
  // a plugin badge that only lasts until you look goes once its screen is open
  const opened = sidebar.find((n) => n.plugin && isActive(n) && badges[n.id]?.untilSeen)?.id;
  useEffect(() => {
    if (opened) markSeen(opened);
  }, [opened]);
  const cfg = useAppConfig();
  const pluginThemes = cfg.data?.themes;
  useEffect(() => {
    if (pluginThemes) themeStore.setExtra(pluginThemes);
  }, [pluginThemes]);
  const fonts = useSettings().data?.settings.fonts;
  useEffect(() => {
    if (fonts) fontStore.set(fonts);
  }, [fonts]);
  const fullBleed = path.startsWith("/code") || path.startsWith("/terminals") || path.startsWith("/memory") || path.startsWith("/p/");

  useEffect(() => setMenu(false), [path]);
  // a session's page goes back to wherever you opened it from
  useEffect(() => {
    if (!path.startsWith("/sessions/")) place.set(href, path);
  }, [href, path]);

  // pages meant to sit in a plugin's frame get no chrome
  if (path.startsWith("/embed/")) return <Outlet />;

  return (
    <div className="h-full flex">
      <aside
        className={`${menu ? "flex" : "hidden"} md:flex fixed md:static z-30 inset-y-0 left-0 w-[196px] shrink-0 flex-col border-r border-line bg-panel`}
      >
        <div className="drag traffic flex items-center gap-2 px-4 h-14">
          <Logo />
          {window.desktop?.back ? <DesktopNav /> : <span className="font-semibold text-[16px] tracking-tight">cockpit</span>}
        </div>
        <nav className="flex flex-col gap-px px-2 flex-1 min-h-0 overflow-y-auto [&>*]:shrink-0">
          {groups.core.map(item)}
          {!!groups.plugins.length && (
            <>
              <div className="border-t border-line mx-2.5 my-2" role="separator" />
              {groups.plugins.map(item)}
            </>
          )}
        </nav>
        <UpdateNotice />
        <UsageMini />
        <div className="px-4 py-3 border-t border-line flex items-center gap-2 text-[12px] text-muted">
          <span className={`size-2 rounded-full ${connected ? "bg-green" : "bg-red"}`} />
          <span className="flex-1">{connected ? "Live" : "Reconnecting"}</span>
          <ThemePicker />
          <Link
            to="/settings"
            className={`-mr-1 size-6 grid place-items-center rounded ${path.startsWith("/settings") || groups.settingsPages.some((s) => path.startsWith(`/p/${s.plugin}/${s.id}`)) ? "text-cobalt bg-cobalt-soft" : "hover:text-ink hover:bg-ground"}`}
            title="Settings (g ,)"
            aria-label="Settings"
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8.92a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 8.92 4.6 1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.2.6.76 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </Link>
        </div>
        <div className="px-4 pb-1 text-[12px] text-faint">
          <NotifyToggle />
        </div>
        <div className="px-4 pb-3 text-[12px] text-faint">
          <Kbd>⌘K</Kbd> to jump anywhere
        </div>
      </aside>
      {menu && <div className="fixed inset-0 z-20 bg-black/30 md:hidden" onClick={() => setMenu(false)} />}

      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-stretch">
          <button className="md:hidden px-4 border-b border-line bg-panel text-muted" onClick={() => setMenu(true)} aria-label={calling ? "Menu, something needs you" : "Menu"}>
            <span className="relative">
              ☰
              {calling && <span className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-amber ring-2 ring-panel" aria-hidden />}
            </span>
          </button>
          <PilotBar />
          <FocusButton />
          <div className="flex-1 min-w-0">
            <SessionStrip />
          </div>
        </div>
        <main className={`flex-1 min-h-0 ${fullBleed ? "" : "overflow-y-auto px-4 md:px-6 py-5"}`}>
          <Outlet />
        </main>
      </div>
      <CommandPalette nav={nav} />
      <TerminalLauncher />
      <NewTaskModal />
      <RunSomething />
      <AskPanel />
      <WrapUpModal />
      <WhatsNew />
    </div>
  );
}
