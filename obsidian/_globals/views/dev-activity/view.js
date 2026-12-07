// Dev Activity: your git commits on the note's date across all local repos,
// plus open Bitbucket pull requests (review requested / yours).
//   await dv.view("_globals/views/dev-activity")
// Desktop only (needs child_process). Read-only: runs `git` directly
// (argument arrays, no shell). Results are cached in memory: past days for the
// session, today for 10 min - Dataview re-renders hit the cache, not git.

// git / Bitbucket access and their caches live in dev-git, shared with week-overview
await dv.view("_globals/views/dev-git");
const git = globalThis.devGit;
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
dv.container.querySelectorAll(".dash-card, .dva").forEach((e) => e.remove());

const name = dv.current()?.file?.name ?? "";
const day = moment(name, "YYYY-MM-DD", true).isValid() ? moment(name, "YYYY-MM-DD") : moment().startOf("day");
const isToday = day.isSame(moment(), "day");
const dayKey = day.format("YYYY-MM-DD");   // always a clean YYYY-MM-DD

const nextKey = day.clone().add(1, "day").format("YYYY-MM-DD");
const commits = () => git.commits(dayKey, nextKey);

// Bitbucket PRs (cached in dev-git). Without a token, or if Bitbucket fails,
// the Reviews / My PRs tabs stay hidden and only commits show.
async function pulls() {
  const [review, mine] = await Promise.all([git.bb.toReview(), git.bb.authored({ states: ["OPEN"] })]);
  if (review.error && mine.error) {
    if (review.error !== "no-token") console.warn("dev-activity: Bitbucket", review.error);
    return null;
  }
  return { review: review.list ?? [], mine: mine.list ?? [] };
}

// ---- card shell (same markup/CSS as open-sessions) -------------------------------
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
const card = makeCard({ key: "dev-activity", title: "Commits & Pull Requests", iconName: "git-commit-horizontal", tone: "secondary", defaultOpen: false });
const tabsEl = card.extra;
tabsEl.addClass("dva-tabs");
const TAB_KEY = "dash-card:dev-activity:tab";
let tab = "commits";
try { tab = localStorage.getItem(TAB_KEY) || "commits"; } catch {}
const safeUrl = (u) => (/^https:\/\/bitbucket\.org\//.test(u ?? "") ? u : null);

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
    row.createSpan({ cls: "dva-repo", text: p.repo });
    const url = safeUrl(p.url);
    const title = url
      ? row.createEl("a", { cls: "external-link dva-pr-title", text: p.title, href: url, attr: { target: "_blank", rel: "noopener" } })
      : row.createSpan({ cls: "dva-pr-title", text: p.title });
    title.title = p.title;
    row.createSpan({ cls: "dva-time", text: moment(p.updated).fromNow(true) });
  }
}

function renderAll(data, prs) {
  const tabs = [{ id: "commits", label: "Commits", n: data.list.length }];
  if (prs) tabs.push({ id: "review", label: "Reviews", n: prs.review.length }, { id: "mine", label: "My PRs", n: prs.mine.length });
  if (!tabs.some((t) => t.id === tab)) tab = "commits";

  const repos = new Set(data.list.map((c) => c.repoName)).size;
  card.setPills([`${data.list.length} commit${data.list.length === 1 ? "" : "s"}`, `${repos} repo${repos === 1 ? "" : "s"}`]);
  card.setUpdated(moment(data.ts).format("HH:mm"), `${data.repoCount} repositories scanned under ${git.REPO_ROOTS.join(", ")}`);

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
    git.forget(dayKey, nextKey);
    git.bb.forget();
  }
  if (!globalThis.__devCommits?.[`${dayKey}..${nextKey}`]) card.skeleton(3);   // no flicker on cached redraws
  try {
    const [data, prs] = await Promise.all([commits(), isToday ? pulls() : Promise.resolve(null)]);
    renderAll(data, prs);
  } catch (e) {
    console.error("dev-activity:", e);
    card.empty("alert-triangle", `Dev Activity failed: ${e.message ?? e}`);
  }
}

if (!git.available) {
  card.empty("monitor-off", "Dev Activity needs the desktop app.");
  card.refreshBtn.disabled = true;
} else {
  card.refreshBtn.addEventListener("click", () => load(true));
  await load();   // cached after the first scan, so this also runs while collapsed (the pills show counts)
}
