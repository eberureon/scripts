// Dev Activity: your git commits on the note's date across all local repos,
// plus open pull requests (review requested / yours) via the GitHub CLI.
//   await dv.view("_globals/views/dev-activity")
// Desktop only (needs child_process). Read-only: runs `git` and `gh` directly
// (argument arrays, no shell). Results are cached in memory: past days for the
// session, today for 10 min - Dataview re-renders hit the cache, not git.

const REPO_ROOTS = ["~/Documents/workspace"];   // scanned for git repos
const DEPTH = 3;                                // how deep below a root to look
const CACHE_MS = 10 * 60e3;
const SKIP = new Set(["node_modules", "target", "build", "dist", "vendor", "Library"]);

const node = (() => {
  try { return { cp: require("child_process"), fs: require("fs"), path: require("path"), os: require("os") }; }
  catch { return null; }
})();
const setIcon = window.setIcon ?? (() => { try { return require("obsidian").setIcon; } catch { return null; } })();
const moment = window.moment;

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".fcb-card, .dva").forEach((e) => e.remove());

const name = dv.current()?.file?.name ?? "";
const day = moment(name, "YYYY-MM-DD", true).isValid() ? moment(name, "YYYY-MM-DD") : moment().startOf("day");
const isToday = day.isSame(moment(), "day");
const dayKey = day.format("YYYY-MM-DD");   // always a clean YYYY-MM-DD

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  const env = { ...process.env, PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` };
  node.cp.execFile(cmd, args, { timeout: 15000, maxBuffer: 8e6, env, ...opts },
    (err, out) => resolve({ ok: !err, out: String(out ?? "") }));
});

const findRepos = () => {
  const { fs, path, os } = node;
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === ".git")) { found.push(dir); return; }
    if (depth >= DEPTH) return;
    for (const e of entries)
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)) walk(path.join(dir, e.name), depth + 1);
  };
  for (const root of REPO_ROOTS) walk(root.replace(/^~(?=\/|$)/, os.homedir()), 0);
  return found;
};

async function commits() {
  const cache = (globalThis.__devActivity ??= {});
  const hit = cache[dayKey];
  if (hit && (!isToday || Date.now() - hit.ts < CACHE_MS)) return hit;

  const repos = (globalThis.__devRepos && Date.now() - globalThis.__devRepos.ts < CACHE_MS)
    ? globalThis.__devRepos.list
    : (globalThis.__devRepos = { ts: Date.now(), list: findRepos() }).list;
  // Skip repos with no git activity since that day began: a commit always
  // touches .git/logs/HEAD (fetches touch FETCH_HEAD), so an older mtime means
  // nothing to find - a stat instead of a process. Most repos drop out here.
  const dayStart = day.valueOf();
  const touched = (repo) => ["logs/HEAD", "FETCH_HEAD"].some((f) => {
    try { return node.fs.statSync(node.path.join(repo, ".git", f)).mtimeMs >= dayStart; } catch { return false; }
  });
  // each repo's own user.email (work and private identities): read from
  // .git/config without spawning git, falling back to the global one
  const globalEmail = (globalThis.__devGlobalEmail ??= (await run("git", ["config", "--global", "user.email"])).out.trim());
  const emailOf = (repo) => {
    try {
      const cfg = node.fs.readFileSync(node.path.join(repo, ".git", "config"), "utf8");
      const user = cfg.match(/\[user\]([^[]*)/i)?.[1] ?? "";
      return user.match(/^\s*email\s*=\s*(.+?)\s*$/im)?.[1] ?? globalEmail;
    } catch { return globalEmail; }
  };
  const next = day.clone().add(1, "day").format("YYYY-MM-DD");
  const list = [];
  const queue = repos.filter(touched);
  const worker = async () => {
    while (queue.length) {
      const repo = queue.shift();
      const email = emailOf(repo);
      if (!email) continue;
      const { out } = await run("git", ["log", "--all", "--no-merges", `--author=${email}`,
        `--since=${dayKey} 00:00`, `--until=${next} 00:00`, "--date=format:%H:%M",
        "--pretty=format:%h%x09%ad%x09%s"], { cwd: repo });
      for (const l of out.split("\n").filter(Boolean)) {
        const [hash, time, ...subject] = l.split("\t");
        list.push({ repo, repoName: node.path.basename(repo), hash, time, subject: subject.join("\t") });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  list.sort((a, b) => b.time.localeCompare(a.time));
  return (cache[dayKey] = { ts: Date.now(), list, repoCount: repos.length });
}

async function pulls() {
  const hit = globalThis.__devPulls;
  if (hit && Date.now() - hit.ts < CACHE_MS) return hit.data;
  const q = async (flag) => {
    const { ok, out } = await run("gh", ["search", "prs", flag, "--state=open", "--limit", "15",
      "--json", "title,url,repository,updatedAt,isDraft"]);
    if (!ok) return null;
    try { return JSON.parse(out); } catch { return null; }
  };
  const [review, mine] = await Promise.all([q("--review-requested=@me"), q("--author=@me")]);
  const data = review == null && mine == null ? null : { review: review ?? [], mine: mine ?? [] };
  globalThis.__devPulls = { ts: Date.now(), data };
  return data;
}

// ---- card shell (same markup/CSS as open-sessions) -------------------------------
const icon = (el, name, fallback = "") => {
  if (setIcon) try { setIcon(el, name); return el; } catch {}
  el.setText(fallback);
  return el;
};
function makeCard({ key, title, iconName, tone, defaultOpen }) {
  const store = `fcb-card:${key}`;
  let open = defaultOpen;
  try { const v = localStorage.getItem(store); if (v != null) open = v === "1"; } catch {}
  const root = dv.el("div", "", { cls: `fcb-card is-${tone}${open ? "" : " is-collapsed"}` });
  const head = root.createDiv({ cls: "fcb-card-head" });
  const titleEl = head.createDiv({ cls: "fcb-card-title" });
  icon(titleEl.createSpan({ cls: "fcb-card-icon" }), iconName);
  titleEl.createSpan({ text: title });
  const pills = head.createDiv({ cls: "fcb-card-pills" });
  const extra = head.createDiv({ cls: "fcb-card-extra" });   // e.g. tabs
  const actions = head.createDiv({ cls: "fcb-card-actions" });
  const updated = actions.createSpan({ cls: "fcb-card-updated" });
  const refreshBtn = icon(actions.createEl("button", { cls: "fcb-card-btn", attr: { "aria-label": "Refresh", title: "Refresh" } }), "refresh-cw", "↻");
  const toggle = icon(actions.createEl("button", { cls: "fcb-card-btn fcb-card-chevron", attr: { "aria-label": "Collapse", title: "Collapse / expand" } }), "chevron-down", "▾");
  const inner = root.createDiv({ cls: "fcb-card-body" }).createDiv({ cls: "fcb-card-inner" });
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
    setPills: (list) => { pills.empty(); for (const t of list) pills.createSpan({ cls: "fcb-pill", text: t }); },
    setUpdated: (text, tip = "") => { updated.empty(); updated.createSpan({ cls: "fcb-live" }); updated.createSpan({ text }); updated.title = tip; },
    skeleton: (n = 3) => { inner.empty(); for (let i = 0; i < n; i++) inner.createDiv({ cls: "fcb-skel" }); },
    empty: (iconName, text) => {
      inner.empty();
      const e = inner.createDiv({ cls: "fcb-empty" });
      icon(e.createSpan({ cls: "fcb-empty-icon" }), iconName);
      e.createSpan({ text });
    },
  };
}

// ---- render ---------------------------------------------------------------------
const card = makeCard({ key: "dev-activity", title: "Commits & Pull Requests", iconName: "git-commit-horizontal", tone: "navy", defaultOpen: false });
const tabsEl = card.extra;
tabsEl.addClass("dva-tabs");
const TAB_KEY = "fcb-card:dev-activity:tab";
let tab = "commits";
try { tab = localStorage.getItem(TAB_KEY) || "commits"; } catch {}
const safeUrl = (u) => (/^https:\/\/github\.com\//.test(u ?? "") ? u : null);

// Commits grouped by project (repo), newest project first; each group is its
// own small timeline showing PER_REPO commits with a per-group "show more".
const PER_REPO = 4;
const expanded = new Set();   // repos whose full list is shown (kept across tab switches)

function renderTimeline(list) {
  if (!list.length) return card.empty("coffee", `No commits on ${day.format("ddd D. MMM")}.`);
  card.inner.empty();
  const groups = new Map();
  for (const c of list) {                       // list is newest-first, so groups are too
    if (!groups.has(c.repo)) groups.set(c.repo, { repo: c.repo, name: c.repoName, commits: [] });
    groups.get(c.repo).commits.push(c);
  }
  const wrap = card.inner.createDiv({ cls: "dva-groups" });
  for (const g of groups.values()) {
    const sec = wrap.createDiv({ cls: "dva-group" });
    const head = sec.createDiv({ cls: "dva-group-head" });
    head.createSpan({ cls: "dva-group-name", text: g.name, attr: { title: g.repo } });
    head.createSpan({ cls: "dva-group-n", text: `${g.commits.length} commit${g.commits.length === 1 ? "" : "s"}` });
    const first = g.commits.at(-1).time, last = g.commits[0].time;
    head.createSpan({ cls: "dva-group-span", text: first === last ? last : `${first} – ${last}` });

    const tl = sec.createDiv({ cls: "dva-timeline" });
    const open = expanded.has(g.repo);
    for (const c of open ? g.commits : g.commits.slice(0, PER_REPO)) {
      const row = tl.createDiv({ cls: "dva-row" });
      row.createSpan({ cls: "dva-dot" });
      row.createSpan({ cls: "dva-time", text: c.time });
      row.createSpan({ cls: "dva-subject", text: c.subject, attr: { title: c.subject } });
      row.createSpan({ cls: "dva-hash", text: c.hash });
    }
    if (g.commits.length > PER_REPO) {
      const more = sec.createEl("button", {
        cls: "dva-more",
        text: open ? "Show less" : `Show ${g.commits.length - PER_REPO} more`,
      });
      more.addEventListener("click", () => {
        open ? expanded.delete(g.repo) : expanded.add(g.repo);
        renderTimeline(list);
      });
    }
  }
}

function renderPulls(items, emptyText) {
  if (!items.length) return card.empty("check-circle-2", emptyText);
  card.inner.empty();
  const listEl = card.inner.createDiv({ cls: "dva-prs" });
  for (const p of items) {
    const row = listEl.createDiv({ cls: "dva-pr" });
    row.createSpan({ cls: "dva-repo", text: p.repository?.name ?? p.repository?.nameWithOwner ?? "" });
    const url = safeUrl(p.url);
    const title = url
      ? row.createEl("a", { cls: "external-link dva-pr-title", text: p.title, href: url, attr: { target: "_blank", rel: "noopener" } })
      : row.createSpan({ cls: "dva-pr-title", text: p.title });
    title.title = p.title;
    if (p.isDraft) row.createSpan({ cls: "dva-draft", text: "draft" });
    row.createSpan({ cls: "dva-time", text: moment(p.updatedAt).fromNow(true) });
  }
}

function renderAll(data, prs) {
  const tabs = [{ id: "commits", label: "Commits", n: data.list.length }];
  if (prs) tabs.push({ id: "review", label: "Reviews", n: prs.review.length }, { id: "mine", label: "My PRs", n: prs.mine.length });
  if (!tabs.some((t) => t.id === tab)) tab = "commits";

  const repos = new Set(data.list.map((c) => c.repoName)).size;
  card.setPills([`${data.list.length} commit${data.list.length === 1 ? "" : "s"}`, `${repos} repo${repos === 1 ? "" : "s"}`]);
  card.setUpdated(moment(data.ts).format("HH:mm"), `${data.repoCount} repositories scanned under ${REPO_ROOTS.join(", ")}`);

  tabsEl.empty();
  if (tabs.length > 1)
    for (const t of tabs) {
      const b = tabsEl.createEl("button", { cls: `dva-tab${t.id === tab ? " is-active" : ""}` });
      b.createSpan({ text: t.label });
      b.createSpan({ cls: "dva-tab-n", text: String(t.n) });
      b.addEventListener("click", () => {
        tab = t.id;
        try { localStorage.setItem(TAB_KEY, tab); } catch {}
        renderAll(data, prs);
      });
    }

  if (tab === "review") renderPulls(prs.review, "No reviews waiting.");
  else if (tab === "mine") renderPulls(prs.mine, "No open pull requests.");
  else renderTimeline(data.list);
}

async function load(force = false) {
  if (force) {
    if (globalThis.__devActivity) delete globalThis.__devActivity[dayKey];
    globalThis.__devPulls = null;
  }
  if (!globalThis.__devActivity?.[dayKey]) card.skeleton(3);
  try {
    const [data, prs] = await Promise.all([commits(), isToday ? pulls() : Promise.resolve(null)]);
    renderAll(data, prs);
  } catch (e) {
    console.error("dev-activity:", e);
    card.empty("alert-triangle", `Dev Activity failed: ${e.message ?? e}`);
  }
}

if (!node) {
  card.empty("monitor-off", "Dev Activity needs the desktop app.");
  card.refreshBtn.disabled = true;
} else {
  card.refreshBtn.addEventListener("click", () => load(true));
  await load();   // cached after the first scan, so this also runs while collapsed (the pills show counts)
}
