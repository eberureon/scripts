// "Open now": the projects you have open right now and where - JetBrains IDE
// windows plus terminal sessions running nvim / Claude Code / opencode / …,
// grouped by git repository.
//   await dv.view("_globals/views/open-sessions")
// macOS desktop only, today's note only. Read-only: one `ps`, one `lsof` and the
// IDEs' recentProjects.xml. Refreshes every minute and on the ↻ button.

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

const node = (() => {
  try { return { cp: require("child_process"), fs: require("fs"), path: require("path"), os: require("os") }; }
  catch { return null; }
})();
const { setIcon, Notice } = require("obsidian");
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
dv.container.querySelectorAll(".os").forEach((e) => e.remove());

const run = (cmd, args) => new Promise((resolve) => {
  node.cp.execFile(cmd, args, { timeout: 5000, maxBuffer: 8e6 }, (err, out) => resolve(String(out ?? "")));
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
        badge: { label: IDES[product], detail: title.split(" – ").slice(1).join(" – "), icon: "code-2", cls: "is-ide", ts },
      });
    }
  }
  return out;
}

async function collect() {
  const ps = await run("ps", ["-axo", "pid=,ppid=,tty=,args="]);
  const procs = new Map();
  for (const line of ps.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (m) procs.set(+m[1], { pid: +m[1], ppid: +m[2], tty: m[3], args: m[4] });
  }
  const appOf = (args) => args.match(/\/([^/]+)\.app\/Contents\/MacOS\//)?.[1];
  const runningApps = new Set([...procs.values()].map((p) => appOf(p.args)).filter(Boolean));
  const host = (p) => {
    for (let q = procs.get(p.ppid), n = 0; q && n < 30; q = procs.get(q.ppid), n++) {
      const app = appOf(q.args);
      if (app) return /IDEA|Storm|Charm|Land|Rider|CLion|DataGrip|RustRover/.test(app)
        ? `${app} terminal` : app === "Code" ? "VS Code terminal" : app;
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
  for (const ide of ideProjects(runningApps)) add(ide.dir, ide.badge);
  for (const t of tools) {
    const cwd = cwds.get(t.p.pid);
    if (!cwd) continue;
    add(cwd, {
      label: t.tool.label,
      detail: t.file ? node.path.basename(t.file) : "",
      where: [t.host, t.tty].filter(Boolean).join(" · "),
      icon: t.tool.icon, cls: t.tool.cls, ts: Date.now(),
    });
  }
  return [...projects.values()].sort((a, b) => b.badges.length - a.badges.length || b.ts - a.ts);
}

function render(box, projects) {
  box.empty();
  const head = box.createDiv({ cls: "os-head" });
  head.createSpan({ text: `Open now · ${projects.length} project${projects.length === 1 ? "" : "s"}` });
  const btn = head.createEl("button", { cls: "os-refresh", text: "↻", attr: { title: "Refresh" } });
  btn.addEventListener("click", () => refresh(box));
  if (!projects.length) box.createDiv({ cls: "os-empty", text: "Nothing open — no IDE windows or terminal sessions found." });
  for (const pr of projects) {
    const row = box.createDiv({ cls: "os-project" });
    const nameEl = row.createSpan({ cls: "os-name", text: node.path.basename(pr.root) || pr.root, attr: { title: tilde(pr.root) } });
    nameEl.addEventListener("click", () => {
      try { require("electron").shell.openPath(pr.root); }
      catch { navigator.clipboard.writeText(pr.root); new Notice(`Copied ${tilde(pr.root)}`); }
    });
    const badges = row.createDiv({ cls: "os-badges" });
    for (const b of pr.badges) {
      const el = badges.createSpan({
        cls: `os-badge ${b.cls}`,
        attr: { title: [b.label, b.detail, b.where].filter(Boolean).join(" — ") },
      });
      try { setIcon(el.createSpan(), b.icon); } catch {}
      el.createSpan({ text: b.detail ? `${b.label} · ${b.detail}` : b.where ? `${b.label} · ${b.where.split(" · ").pop()}` : b.label });
    }
  }
  box.createDiv({ cls: "os-foot", text: `updated ${moment().format("HH:mm")}` });
}

async function refresh(box) {
  try { render(box, await collect()); }
  catch (e) { box.empty(); box.createDiv({ cls: "os-empty", text: `Open now failed: ${e.message ?? e}` }); }
}

if (isToday) {
  const box = dv.el("div", "", { cls: "os" });
  if (!node || process.platform !== "darwin") {
    box.createDiv({ cls: "os-empty", text: "Open now: macOS desktop only." });
  } else {
    await refresh(box);
    const timer = window.setInterval(() => { if (box.isConnected) refresh(box); }, REFRESH_SECONDS * 1000);
    dv.component.registerInterval(timer);
  }
}
