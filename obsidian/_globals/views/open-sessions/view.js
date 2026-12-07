// "Open Sessions": the projects you have open right now and where - JetBrains IDE
// windows plus terminal sessions running nvim / Claude Code / opencode / …,
// grouped by git repository.
//   await dv.view("_globals/views/open-sessions")
// macOS desktop only; live data, so it only scans on today's note (other notes
// say so instead of showing stale sessions). Read-only: one `ps`, one `lsof`
// and the IDEs' recentProjects.xml. Refreshes every minute and on the ↻ button.
// Nothing found? The empty state and the "updated" tooltip show what the scan
// saw (also logged to the dev console as "open-sessions:").
// Cost: Dataview re-renders this block every few seconds while you type, so a
// scan result is shared between renders for CACHE_MS; collapsed cards don't scan.

const TOOLS = {   // process name -> how it is shown
  nvim: { label: "nvim", icon: "terminal-square", cls: "is-editor" },
  vim: { label: "vim", icon: "terminal-square", cls: "is-editor" },
  hx: { label: "helix", icon: "terminal-square", cls: "is-editor" },
  claude: { label: "Claude Code", icon: "sparkles", cls: "is-ai" },
  opencode: { label: "opencode", icon: "sparkles", cls: "is-ai" },
  codex: { label: "Codex", icon: "sparkles", cls: "is-ai" },
  aider: { label: "aider", icon: "sparkles", cls: "is-ai" },
  lazygit: { label: "lazygit", icon: "git-branch", cls: "" },
};
// JetBrains config folder prefix -> app bundle name (to check it is running)
const IDES = {
  IntelliJIdea: "IntelliJ IDEA", IdeaIC: "IntelliJ IDEA CE", WebStorm: "WebStorm", PyCharm: "PyCharm",
  GoLand: "GoLand", Rider: "Rider", CLion: "CLion", PhpStorm: "PhpStorm", DataGrip: "DataGrip", RustRover: "RustRover",
};
const REFRESH_SECONDS = 60;
const CACHE_MS = 15e3;

const node = (() => {
  try { return { cp: require("child_process"), fs: require("fs"), path: require("path"), os: require("os") }; }
  catch { return null; }
})();
// `require("obsidian")` only works inside plugins, not in Dataview scripts - use
// the globals Obsidian puts on window instead (icons are optional).
const setIcon = window.setIcon ?? (() => { try { return require("obsidian").setIcon; } catch { return null; } })();
const Notice = window.Notice;
const moment = window.moment;

const name = dv.current()?.file?.name ?? "";
const isToday = !moment(name, "YYYY-MM-DD", true).isValid() || moment(name, "YYYY-MM-DD").isSame(moment(), "day");

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".dash-card, .os").forEach((e) => e.remove());

// Obsidian started from the Dock gets a minimal PATH, so call the tools by
// their absolute paths. lsof exits 1 when one pid has gone away - keep its output.
const BIN = { ps: "/bin/ps", lsof: "/usr/sbin/lsof" };
const diag = [];
const run = (cmd, args) => new Promise((resolve) => {
  node.cp.execFile(BIN[cmd] ?? cmd, args, { timeout: 8000, maxBuffer: 16e6 }, (err, out, errOut) => {
    if (err && !String(out ?? "").trim()) diag.push(`${cmd}: ${err.code ?? ""} ${String(errOut || err.message).trim().split("\n")[0]}`);
    resolve(String(out ?? ""));
  });
});
const home = () => node.os.homedir();
const tilde = (p) => (p.startsWith(home()) ? "~" + p.slice(home().length) : p);
const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const gitRoot = (dir) => {
  const { fs, path } = node;
  for (let d = dir; d && d !== path.dirname(d); d = path.dirname(d)) {
    if (d === home()) break;
    if (fs.existsSync(path.join(d, ".git"))) return d;
  }
  return dir;
};

// JetBrains: newest config folder per product, entries flagged opened="true"
function ideProjects(runningApps) {
  const { fs, path } = node;
  const base = path.join(home(), "Library/Application Support/JetBrains");
  let dirs = [];
  try { dirs = fs.readdirSync(base); } catch { return []; }
  const newest = {};
  for (const d of dirs) {
    const m = d.match(/^([A-Za-z]+?)(\d{4}\.\d+)$/);
    if (!m || !IDES[m[1]]) continue;
    if (!newest[m[1]] || newest[m[1]].localeCompare(m[2], undefined, { numeric: true }) < 0) newest[m[1]] = m[2];
  }
  const out = [];
  for (const [product, version] of Object.entries(newest)) {
    if (!runningApps.has(IDES[product])) continue;   // opened="true" survives a quit
    let xml = "";
    try { xml = fs.readFileSync(path.join(base, product + version, "options/recentProjects.xml"), "utf8"); } catch { continue; }
    const re = /<entry key="([^"]+)">\s*<value>\s*<RecentProjectMetaInfo([^>]*)>([\s\S]*?)<\/RecentProjectMetaInfo>/g;
    for (const m of xml.matchAll(re)) {
      if (!/opened="true"/.test(m[2])) continue;
      const title = unxml(m[2].match(/frameTitle="([^"]*)"/)?.[1] ?? "");
      const ts = Number(m[3].match(/name="activationTimestamp" value="(\d+)"/)?.[1] ?? 0);
      out.push({
        dir: unxml(m[1]).replace("$USER_HOME$", home()),
        badge: { label: IDES[product], detail: title.split(" – ").slice(1).join(" – "), icon: "code-2", cls: "is-ide", ts,
          target: { app: IDES[product], path: unxml(m[1]).replace("$USER_HOME$", home()) } },
      });
    }
  }
  return out;
}

async function collect() {
  diag.length = 0;
  const ps = await run("ps", ["-axo", "pid=,ppid=,tty=,args="]);
  const procs = new Map();
  for (const line of ps.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (m) procs.set(+m[1], { pid: +m[1], ppid: +m[2], tty: m[3], args: m[4] });
  }
  const appOf = (args) => args.match(/\/([^/]+)\.app\/Contents\/MacOS\//)?.[1];
  const runningApps = new Set([...procs.values()].map((p) => appOf(p.args)).filter(Boolean));
  // the app a process runs in: { app: bundle name, label: how to show it }
  const host = (p) => {
    for (let q = procs.get(p.ppid), n = 0; q && n < 30; q = procs.get(q.ppid), n++) {
      const app = appOf(q.args);
      if (app) return {
        app,
        label: /IDEA|Storm|Charm|Land|Rider|CLion|DataGrip|RustRover/.test(app) ? `${app} terminal`
          : app === "Code" ? "VS Code terminal" : app,
      };
    }
    return null;
  };

  // interesting processes; nvim's TUI + its --embed child collapse into one
  const tools = [];
  for (const p of procs.values()) {
    const bin = node.path.basename(p.args.split(" ")[0]).replace(/^-/, "");
    const tool = TOOLS[bin];
    if (!tool) continue;
    if (bin === "opencode" && /\sserve\b/.test(p.args)) continue;          // background daemon
    if (bin === "nvim" && [...procs.values()].some((c) => c.ppid === p.pid && /nvim --embed/.test(c.args))) continue;
    const parent = procs.get(p.ppid);
    const tty = p.tty !== "??" ? p.tty : parent?.tty !== "??" ? parent?.tty : null;
    const file = bin.endsWith("vim") ? p.args.split(" ").slice(1).filter((a) => !a.startsWith("-")).pop() : null;
    tools.push({ p, bin, tool, tty, file, host: host(bin === "nvim" && parent && /nvim/.test(parent.args) ? parent : p) });
  }
  const cwds = new Map();
  if (tools.length) {
    const out = await run("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", tools.map((t) => t.p.pid).join(",")]);
    let pid = null;
    for (const l of out.split("\n")) {
      if (l[0] === "p") pid = +l.slice(1);
      else if (l[0] === "n" && pid) cwds.set(pid, l.slice(1));
    }
  }

  const projects = new Map();
  const add = (dir, badge) => {
    const root = gitRoot(dir);
    const pr = projects.get(root) ?? { root, badges: [], ts: 0 };
    pr.badges.push(badge);
    pr.ts = Math.max(pr.ts, badge.ts ?? 0);
    projects.set(root, pr);
  };
  const ides = ideProjects(runningApps);
  for (const ide of ides) add(ide.dir, ide.badge);
  for (const t of tools) {
    const cwd = cwds.get(t.p.pid);
    if (!cwd) continue;
    add(cwd, {
      label: t.tool.label,
      detail: t.file ? node.path.basename(t.file) : "",
      where: [t.host?.label, t.tty].filter(Boolean).join(" · "),
      icon: t.tool.icon, cls: t.tool.cls, ts: Date.now(),
      target: t.host ? { app: t.host.app, path: gitRoot(cwd), tty: t.tty } : null,
    });
  }
  diag.push(`${procs.size} processes`, `${tools.length} terminal tools`, `${cwds.size} cwds`,
    `${ides.length} IDE windows`, `apps: ${[...runningApps].filter((a) => /IDEA|Storm|Charm|Ghostty|iTerm|Terminal|WezTerm|Code/.test(a)).join(", ") || "none"}`);
  console.debug("open-sessions:", diag.join(" · "));
  return [...projects.values()].sort((a, b) => b.badges.length - a.badges.length || b.ts - a.ts);
}

// ---- jump to a session -------------------------------------------------------
// IDEs: `open -a <IDE> <project>` focuses the project's window (or opens it).
// Terminal.app / iTerm2: select the tab/session whose tty matches via AppleScript
// (macOS asks once for permission to control the app). Other terminals such as
// Ghostty cannot select a tab from outside, so they are just brought to front.
const IDE_APP = /IDEA|Storm|Charm|Land|Rider|CLion|DataGrip|RustRover|^Code$/;
const osa = (script) => new Promise((resolve) =>
  node.cp.execFile("/usr/bin/osascript", ["-e", script], { timeout: 5000 }, (err) => resolve(!err)));
const TTY_SCRIPTS = {
  Terminal: (tty) => `tell application "Terminal"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is "/dev/${tty}" then
          set selected of t to true
          set index of w to 1
          return
        end if
      end repeat
    end repeat
  end tell`,
  iTerm2: (tty) => `tell application "iTerm2"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is "/dev/${tty}" then
            select w
            tell t to select
            tell s to select
            return
          end if
        end repeat
      end repeat
    end repeat
  end tell`,
};
TTY_SCRIPTS.iTerm = TTY_SCRIPTS.iTerm2;

async function focus(target, fallbackPath) {
  try {
    if (!target) throw new Error("no target");
    if (IDE_APP.test(target.app)) {
      await run("/usr/bin/open", ["-a", target.app, target.path]);
    } else if (target.tty && TTY_SCRIPTS[target.app] && /^ttys?\d+$/.test(target.tty)) {
      if (!(await osa(TTY_SCRIPTS[target.app](target.tty)))) await run("/usr/bin/open", ["-a", target.app]);
    } else {
      await run("/usr/bin/open", ["-a", target.app]);
    }
  } catch {
    try { require("electron").shell.openPath(fallbackPath); }
    catch { navigator.clipboard.writeText(fallbackPath); if (Notice) new Notice(`Copied ${tilde(fallbackPath)}`); }
  }
}
// what the project name opens: an IDE window first, else the newest session
const primary = (pr) =>
  (pr.badges.find((b) => b.target && IDE_APP.test(b.target.app)) ?? pr.badges.find((b) => b.target))?.target;

// ---- card shell (same markup/CSS as dev-activity) -------------------------------
const icon = (el, name, fallback = "") => {
  if (setIcon) try { setIcon(el, name); return el; } catch {}
  el.setText(fallback);
  return el;
};
function makeCard({ key, title, iconName, tone, defaultOpen }) {
  const store = `dash-card:${key}`;
  let open = defaultOpen;
  try { const v = localStorage.getItem(store); if (v != null) open = v === "1"; } catch {}
  const root = dv.el("div", "", { cls: `dash-card is-${tone}${open ? "" : " is-collapsed"}` });
  const head = root.createDiv({ cls: "dash-card-head" });
  const titleEl = head.createDiv({ cls: "dash-card-title" });
  icon(titleEl.createSpan({ cls: "dash-card-icon" }), iconName);
  titleEl.createSpan({ text: title });
  const pills = head.createDiv({ cls: "dash-card-pills" });
  const extra = head.createDiv({ cls: "dash-card-extra" });   // e.g. tabs
  const actions = head.createDiv({ cls: "dash-card-actions" });
  const updated = actions.createSpan({ cls: "dash-card-updated" });
  const refreshBtn = icon(actions.createEl("button", { cls: "dash-card-btn", attr: { "aria-label": "Refresh", title: "Refresh" } }), "refresh-cw", "↻");
  const toggle = icon(actions.createEl("button", { cls: "dash-card-btn dash-card-chevron", attr: { "aria-label": "Collapse", title: "Collapse / expand" } }), "chevron-down", "▾");
  const inner = root.createDiv({ cls: "dash-card-body" }).createDiv({ cls: "dash-card-inner" });
  const listeners = [];
  const setOpen = (v) => {
    open = v;
    root.toggleClass("is-collapsed", !open);
    try { localStorage.setItem(store, open ? "1" : "0"); } catch {}
    listeners.forEach((fn) => fn(open));
  };
  toggle.addEventListener("click", () => setOpen(!open));
  titleEl.addEventListener("click", () => setOpen(!open));
  return {
    root, inner, extra, refreshBtn,
    isOpen: () => open,
    onToggle: (fn) => listeners.push(fn),
    setPills: (list) => { pills.empty(); for (const t of list) pills.createSpan({ cls: "dash-pill", text: t }); },
    setUpdated: (text, tip = "") => { updated.empty(); updated.createSpan({ cls: "dash-live" }); updated.createSpan({ text }); updated.title = tip; },
    skeleton: (n = 3) => { inner.empty(); for (let i = 0; i < n; i++) inner.createDiv({ cls: "dash-skel" }); },
    empty: (iconName, text) => {
      inner.empty();
      const e = inner.createDiv({ cls: "dash-empty" });
      icon(e.createSpan({ cls: "dash-empty-icon" }), iconName);
      e.createSpan({ text });
    },
  };
}

// ---- render ---------------------------------------------------------------------
const card = makeCard({ key: "open-sessions", title: "Open Sessions", iconName: "layout-grid", tone: "primary", defaultOpen: true });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function render(projects, info) {
  const sessions = projects.reduce((n, p) => n + p.badges.length, 0);
  card.setPills([plural(projects.length, "project"), plural(sessions, "session")]);
  card.setUpdated(moment(info.ts).format("HH:mm"), info.diag.join("\n"));
  if (!projects.length) return card.empty("moon", `No open sessions — ${info.diag.slice(0, 3).join(" · ")}`);
  card.inner.empty();
  const grid = card.inner.createDiv({ cls: "os-grid" });
  for (const pr of projects) {
    const main = primary(pr);
    const tile = grid.createDiv({ cls: `os-tile${pr.badges.some((b) => b.cls === "is-ide") ? " has-ide" : ""}` });
    const top = tile.createDiv({ cls: "os-tile-top" });
    const nameEl = top.createSpan({ cls: "os-name", text: node.path.basename(pr.root) || pr.root });
    nameEl.title = `Open in ${main?.app ?? "Finder"}`;
    nameEl.addEventListener("click", () => focus(main, pr.root));
    top.createSpan({ cls: "os-tile-count", text: String(pr.badges.length) });
    tile.createDiv({ cls: "os-path", text: tilde(pr.root), attr: { title: pr.root } });
    const chips = tile.createDiv({ cls: "os-chips" });
    for (const b of pr.badges) {
      const chip = chips.createSpan({
        cls: `os-chip ${b.cls}${b.target ? " is-link" : ""}`,
        attr: { title: [b.label, b.detail, b.where].filter(Boolean).join(" — ") + (b.target ? `\nClick: go to ${b.target.app}` : "") },
      });
      icon(chip.createSpan({ cls: "os-chip-icon" }), b.icon);
      chip.createSpan({ cls: "os-chip-label", text: b.label });
      const detail = b.detail || (b.where ? b.where.split(" · ").pop() : "");
      if (detail) chip.createSpan({ cls: "os-chip-detail", text: detail });
      if (b.target) chip.addEventListener("click", () => focus(b.target, pr.root));
    }
  }
}

// One scan shared by every render within CACHE_MS (Dataview re-runs this block a
// lot); `force` (↻ button, minute timer) bypasses it.
async function refresh(force = false) {
  if (!card.isOpen()) return;
  const cached = globalThis.__openSessions;
  if (!force && cached && Date.now() - cached.ts < CACHE_MS) return render(cached.projects, cached);
  if (!cached) card.skeleton(3);
  try {
    if (!globalThis.__openSessionsScan)
      globalThis.__openSessionsScan = collect()
        .then((projects) => (globalThis.__openSessions = { ts: Date.now(), projects, diag: [...diag] }))
        .finally(() => { globalThis.__openSessionsScan = null; });
    const res = await globalThis.__openSessionsScan;
    render(res.projects, res);
  } catch (e) {
    console.error("open-sessions:", e);
    card.empty("alert-triangle", `Open Sessions failed: ${e.message ?? e}`);
  }
}

if (!isToday) {
  card.setPills([]);
  card.empty("history", "Live sessions are shown on today's note only.");
  card.refreshBtn.disabled = true;
} else if (!node || typeof process === "undefined" || process.platform !== "darwin") {
  card.empty("monitor-off", "Open Sessions needs the macOS desktop app.");
  card.refreshBtn.disabled = true;
} else {
  card.refreshBtn.addEventListener("click", () => refresh(true));
  card.onToggle((open) => { if (open) refresh(); });
  await refresh();
  const timer = window.setInterval(() => { if (card.root.isConnected) refresh(true); }, REFRESH_SECONDS * 1000);
  dv.component.registerInterval(timer);
}
