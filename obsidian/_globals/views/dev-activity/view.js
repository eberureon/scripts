// Dev Activity: your git commits on the note's date across all local repos,
// plus open pull requests (review requested / yours) via the GitHub CLI.
//   await dv.view("_globals/views/dev-activity")
// Desktop only (needs child_process). Read-only: runs `git log` and `gh search`.
// Results are cached in memory: past days for the session, today for 10 min.

const REPO_ROOTS = ["~/Documents/workspace"];   // scanned for git repos
const DEPTH = 3;                                // how deep below a root to look
const CACHE_MS = 10 * 60e3;
const SKIP = new Set(["node_modules", "target", "build", "dist", "vendor", "Library"]);

const node = (() => {
  try { return { cp: require("child_process"), fs: require("fs"), path: require("path"), os: require("os") }; }
  catch { return null; }
})();

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".dva").forEach((e) => e.remove());
const box = dv.el("div", "", { cls: "dva" });

const moment = window.moment;
const name = dv.current()?.file?.name ?? "";
const day = moment(name, "YYYY-MM-DD", true).isValid() ? moment(name, "YYYY-MM-DD") : moment().startOf("day");
const isToday = day.isSame(moment(), "day");
const dayKey = day.format("YYYY-MM-DD");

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
  if (hit && (!isToday || Date.now() - hit.ts < CACHE_MS)) return hit.data;

  const repos = (globalThis.__devRepos && Date.now() - globalThis.__devRepos.ts < CACHE_MS)
    ? globalThis.__devRepos.list
    : (globalThis.__devRepos = { ts: Date.now(), list: findRepos() }).list;
  const since = `${dayKey} 00:00`, until = `${day.clone().add(1, "day").format("YYYY-MM-DD")} 00:00`;
  // each repo's own user.email, so work and private identities both match
  const script = 'git log --all --no-merges --author="$(git config user.email)" ' +
    `--since="${since}" --until="${until}" --date=format:%H:%M --pretty=format:%h%x09%ad%x09%s`;
  const data = [];
  const queue = [...repos];
  const worker = async () => {
    while (queue.length) {
      const repo = queue.shift();
      const { out } = await run("sh", ["-c", script], { cwd: repo });
      const list = out.split("\n").filter(Boolean).map((l) => {
        const [hash, time, ...subject] = l.split("\t");
        return { hash, time, subject: subject.join("\t") };
      });
      if (list.length) data.push({ repo, name: node.path.basename(repo), commits: list });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  data.sort((a, b) => (b.commits[0]?.time ?? "").localeCompare(a.commits[0]?.time ?? ""));
  cache[dayKey] = { ts: Date.now(), data };
  return data;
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

const section = (title, count) => {
  const h = box.createDiv({ cls: "dva-head" });
  h.createSpan({ text: title });
  if (count != null) h.createSpan({ cls: "dva-count", text: String(count) });
  return box.createDiv({ cls: "dva-list" });
};

if (!node) {
  box.createDiv({ cls: "dva-empty", text: "Desktop only." });
} else {
  const loading = box.createDiv({ cls: "dva-empty", text: "Scanning repositories…" });
  const [repos, prs] = await Promise.all([commits(), isToday ? pulls() : Promise.resolve(null)]);
  loading.remove();

  const total = repos.reduce((s, r) => s + r.commits.length, 0);
  const list = section(`Commits · ${day.format("ddd D. MMM")}`, total);
  if (!repos.length) list.createDiv({ cls: "dva-empty", text: "No commits on this day." });
  for (const r of repos) {
    const group = list.createDiv({ cls: "dva-repo" });
    group.createDiv({ cls: "dva-repo-name", text: r.name, attr: { title: r.repo } });
    for (const c of r.commits) {
      const row = group.createDiv({ cls: "dva-commit" });
      row.createSpan({ cls: "dva-time", text: c.time });
      row.createSpan({ cls: "dva-hash", text: c.hash });
      row.createSpan({ cls: "dva-subject", text: c.subject });
    }
  }

  if (prs) {
    const prList = (title, items) => {
      const l = section(title, items.length);
      if (!items.length) { l.createDiv({ cls: "dva-empty", text: "Nothing open." }); return; }
      for (const p of items) {
        const row = l.createDiv({ cls: "dva-pr" });
        row.createSpan({ cls: "dva-repo-chip", text: p.repository?.name ?? p.repository?.nameWithOwner ?? "" });
        const a = row.createEl("a", { cls: "external-link dva-pr-title", text: p.title, href: p.url });
        a.setAttr("target", "_blank");
        if (p.isDraft) row.createSpan({ cls: "dva-draft", text: "draft" });
        row.createSpan({ cls: "dva-time", text: moment(p.updatedAt).fromNow(true) });
      }
    };
    prList("Reviews waiting", prs.review);
    prList("My open PRs", prs.mine);
  }
}
