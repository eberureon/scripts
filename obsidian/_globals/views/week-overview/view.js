// Weekly overview, the view behind the weekly notes (01_Weeklies/GGGG-[W]WW.md,
// _templates/weekly-note-template.md).
//   await dv.view("_globals/views/week-overview", { section: "days" | "tasks" | "dev" })
// The week comes from the note name (e.g. 2026-W50); any other note shows the
// current week.
//   days   header with prev/next week, one row per day (times, worked, ± target,
//          tasks, commits) and the week total / balance
//   tasks  what got done this week, per day, and what is still open
//   dev    commits per repo, the pull requests opened / merged this week and
//          the ones you review (active this week; in the current week also
//          every open one waiting on you)
// Time maths follows worktime/view.js - keep BREAK_MIN / TARGET_MIN in sync.

const DAILIES = "00_Dailies";
const WEEKLIES = "01_Weeklies";
const BREAK_MIN = 30;
const TARGET_MIN = 8 * 60;
const PER_REPO = 5;

const moment = window.moment;
const obsidian = (() => {
  try {
    return require("obsidian");
  } catch {
    return null;
  }
})();
const setIcon = window.setIcon ?? obsidian?.setIcon ?? null;

// ---- which week -------------------------------------------------------------------
const current = dv.current()?.file;
const parsed = moment(current?.name ?? "", "GGGG-[W]WW", true);
const monday = (parsed.isValid() ? parsed : moment())
  .clone()
  .startOf("isoWeek");
const sunday = monday.clone().add(6, "days");
const nextMonday = monday.clone().add(7, "days");
const key = (d) => d.format("YYYY-MM-DD");
const weekName = (d) => d.format("GGGG-[W]WW");
const today = moment().startOf("day");
const isCurrentWeek = today.isSame(monday, "isoWeek");

// ---- helpers ----------------------------------------------------------------------
const minutes = (v) => {
  const m = String(v ?? "").match(/(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const clock = (m) =>
  `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const span = (m) =>
  m >= 60
    ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`
    : `${m} min`;
const signed = (m) => `${m < 0 ? "−" : "+"}${span(Math.abs(m))}`;
const elapsed = (from, to) => (to - from + 1440) % 1440;
const nowMin = () => {
  const n = new Date();
  return n.getHours() * 60 + n.getMinutes();
};
// pause / away gaps, stored as <kind>_start, <kind>_total, <kind>s (see the worktime view)
const gapTotal = (fm, kind) => Math.max(0, Math.round(Number(fm[`${kind}_total`]) || 0));
const pauseTotal = (fm) => gapTotal(fm, "pause");
// finished gaps as "HH:mm-HH:mm" (written by the worktime widget and bin/day)
const gapList = (fm, kind) => {
  const v = fm[`${kind}s`];
  return (Array.isArray(v) ? v : v ? [v] : []).map(String);
};
const deducted = (pause) => Math.max(pause, BREAK_MIN);
// time away is not worked and does not count towards the break
const net = (gross, pause, away = 0) => Math.max(0, gross - away - deducted(pause));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const BB_ERRORS = {
  "no-token":
    "Bitbucket token missing - see the setup note in _globals/views/dev-git/view.js.",
  auth: "Bitbucket rejected the token (expired or missing scopes?).",
  network: "Bitbucket not reachable right now.",
};
const safeUrl = (u) => (/^https:\/\/bitbucket\.org\//.test(u ?? "") ? u : null);
const icon = (el, name, fallback = "") => {
  if (setIcon)
    try {
      setIcon(el, name);
      return el;
    } catch {}
  el.setText(fallback);
  return el;
};
// task text may hold links / formatting: render it as markdown when possible
const md = (el, text) => {
  if (obsidian?.MarkdownRenderer?.render) {
    obsidian.MarkdownRenderer.render(
      app,
      text,
      el,
      current?.path ?? "",
      dv.component,
    )
      .then(() => {
        const p = el.querySelector(":scope > p");
        if (p) p.replaceWith(...p.childNodes);
      })
      .catch(() => el.setText(text));
  } else el.setText(text);
};

const isDaily = (f) =>
  f.path.startsWith(DAILIES + "/") && /^\d{4}-\d{2}-\d{2}$/.test(f.basename);
const dailies = new Map(
  app.vault
    .getMarkdownFiles()
    .filter(isDaily)
    .map((f) => [f.basename, f]),
);
const open = (file, evt) =>
  app.workspace.getLeaf(!!(evt && (evt.metaKey || evt.ctrlKey))).openFile(file);

// Open a week's note; a missing one is created in 01_Weeklies, where the
// Templater folder template fills it in. Cmd/Ctrl-click opens a new tab.
const openWeek = async (d, evt) => {
  const path = `${WEEKLIES}/${weekName(d)}.md`;
  const hit = app.vault.getAbstractFileByPath(path);
  if (hit) return open(hit, evt);
  if (!app.vault.getAbstractFileByPath(WEEKLIES))
    await app.vault.createFolder(WEEKLIES).catch(() => {});
  await app.workspace.openLinkText(
    path.replace(/\.md$/, ""),
    current?.path ?? "",
    !!(evt && (evt.metaKey || evt.ctrlKey)),
  );
};

// ---- the week's daily notes, parsed once per change ---------------------------------
const PLACEHOLDER =
  /^(Add task you are tackling today|Add a general task|Add tasks for the next working day here|Add general tasks for the next working day here)\.?$/i;
const callout = (lines, re) => {
  const h = lines.findIndex((l) => re.test(l));
  if (h === -1) return [];
  const body = [];
  for (let i = h + 1; i < lines.length && /^>(?!\s*\[!)/.test(lines[i]); i++)
    body.push(lines[i]);
  return body;
};
// top-level tasks only: "> - [ ] text" / "> - [x] text"
const tasks = (body) =>
  body
    .map((l) => l.match(/^>\s?[-*] \[(.)\]\s*(\S.*?)\s*$/))
    .filter((m) => m && !PLACEHOLDER.test(m[2]))
    .map((m) => ({ text: m[2], done: m[1] !== " " }));

async function loadDays() {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = monday.clone().add(i, "days");
    const file = dailies.get(key(d)) ?? null;
    if (i >= 5 && !file) continue; // weekend only when there is a note
    days.push({ d, key: key(d), file });
  }
  const stamp = days
    .map((x) => `${x.key}:${x.file?.stat.mtime ?? 0}`)
    .join("|");
  const hit = globalThis.__weekOverview?.[weekName(monday)];
  if (hit && hit.stamp === stamp) return hit.days;

  for (const day of days) {
    day.done = [];
    day.open = [];
    day.next = [];
    day.general = [];
    if (!day.file) continue;
    const lines = (await app.vault.cachedRead(day.file)).split("\n");
    const todos = tasks(callout(lines, /^>\s*\[!todo\][+-]?\s*TODOs Today/i));
    // Done Today: plain bullets (moved by task-done) and ticked tasks
    const doneBullets = callout(lines, /^>\s*\[!success\][+-]?\s*Done Today/i)
      .map((l) => l.match(/^>\s?[-*] (?:\[[xX]\]\s*)?(?!\[ \])(.+?)\s*$/))
      .filter(Boolean)
      .map((m) => m[1]);
    day.done = [
      ...doneBullets,
      ...todos.filter((t) => t.done).map((t) => t.text),
    ];
    day.open = todos.filter((t) => !t.done).map((t) => t.text);
    day.next = tasks(
      callout(lines, /^>\s*\[!abstract\][+-]?\s*TODOs (Tomorrow|Next Day)/i),
    )
      .filter((t) => !t.done)
      .map((t) => t.text);
    day.general = tasks(
      callout(lines, /^>\s*\[!note\][+-]?\s*General TODOs\s*$/i),
    )
      .filter((t) => !t.done)
      .map((t) => t.text);
  }
  (globalThis.__weekOverview ??= {})[weekName(monday)] = { stamp, days };
  return days;
}

// worked time of one day, from the frontmatter in the metadata cache (no I/O)
const hours = (day) => {
  const fm =
    (day.file && app.metadataCache.getFileCache(day.file)?.frontmatter) ?? {};
  const start = minutes(fm.clock_in),
    end = minutes(fm.clock_out);
  if (start == null) return { state: "none" };
  const pauses = gapList(fm, "pause"),
    aways = gapList(fm, "away");
  const base = { start, pauses, aways };
  if (end != null) {
    const pause = pauseTotal(fm),
      away = gapTotal(fm, "away");
    return {
      ...base,
      state: "closed",
      end,
      pause,
      away,
      worked: net(elapsed(start, end), pause, away),
    };
  }
  if (!day.d.isSame(today, "day"))
    return { ...base, state: "unclosed", pause: pauseTotal(fm), away: gapTotal(fm, "away") };
  // a gap still running counts up to now and shows as "HH:mm-…"
  const at = nowMin();
  const live = (kind, list) => {
    const s = minutes(fm[`${kind}_start`]);
    return s == null
      ? [gapTotal(fm, kind), list]
      : [gapTotal(fm, kind) + elapsed(s, at), [...list, `${clock(s)}-…`]];
  };
  const [pause, livePauses] = live("pause", pauses),
    [away, liveAways] = live("away", aways);
  return {
    state: "running",
    start,
    pause,
    away,
    pauses: livePauses,
    aways: liveAways,
    worked: Math.max(0, elapsed(start, at) - pause - away),
  };
};

// ---- dev data (commits + Bitbucket PRs); caching lives in dev-git ------------------
async function loadDev(force = false) {
  await dv.view("_globals/views/dev-git");
  const git = globalThis.devGit;
  if (!git?.available) return null;
  const from = key(monday),
    to = key(nextMonday);
  if (force) {
    git.forget(from, to);
    git.bb.forget();
  }
  const inWeek = (iso) => {
    const k = iso ? moment(iso).format("YYYY-MM-DD") : "";
    return k >= from && k < to;
  };
  const [commits, authored, reviewed, waiting] = await Promise.all([
    git.commits(from, to),
    git.bb.authored({
      states: ["OPEN", "MERGED", "DECLINED"],
      since: from,
      until: key(sunday),
    }),
    git.bb.toReview({ states: ["OPEN"], since: from, until: key(sunday) }),
    isCurrentWeek ? git.bb.toReview() : { list: [] },
  ]);
  const prs = {};
  if (authored.error) prs.error = authored.error;
  else {
    prs.opened = authored.list.filter((p) => inWeek(p.created));
    // the list API has no merge date; the last update of a merged PR stands in for it
    prs.merged = authored.list.filter(
      (p) => p.state === "merged" && inWeek(p.updated),
    );
  }
  const reviewError = reviewed.error ?? waiting.error;
  if (reviewError) prs.reviewError = reviewError;
  else {
    const byUrl = new Map();
    for (const p of [...waiting.list, ...reviewed.list])
      if (
        p.state === "open"
          ? isCurrentWeek || inWeek(p.updated)
          : inWeek(p.updated)
      )
        byUrl.set(p.url || p.title, p);
    // open ones first (still waiting on you), then newest update
    prs.reviewing = [...byUrl.values()].sort(
      (a, b) =>
        (a.state === "open" ? 0 : 1) - (b.state === "open" ? 0 : 1) ||
        String(b.updated).localeCompare(String(a.updated)),
    );
  }
  return { commits, prs };
}

// ---- rendering ----------------------------------------------------------------------
// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".wo").forEach((e) => e.remove());
const root = dv.el("div", "", { cls: "wo" });

function renderDays(days) {
  // header: week, date range, prev / this / next
  const head = root.createDiv({ cls: "wo-head" });
  const title = head.createDiv({ cls: "wo-title" });
  title.createDiv({
    cls: "wo-kicker",
    text: `KW ${monday.format("WW")} · ${monday.format("GGGG")}`,
  });
  title.createDiv({
    cls: "wo-range",
    text: `${monday.format("D. MMM")} – ${sunday.format("D. MMM YYYY")}`,
  });
  const nav = head.createDiv({ cls: "wo-nav" });
  const navBtn = (label, d, tip) => {
    const b = nav.createEl("button", {
      cls: "wo-nav-btn",
      text: label,
      attr: { title: tip, "aria-label": tip },
    });
    b.addEventListener("click", (e) => openWeek(d, e));
  };
  navBtn("‹", monday.clone().subtract(7, "days"), "Previous week");
  if (!isCurrentWeek) navBtn("This week", today, "Go to the current week");
  navBtn("›", nextMonday, "Next week");

  // one row per day
  const table = root.createDiv({ cls: "wo-days" });
  const header = table.createDiv({ cls: "wo-row wo-row-head" });
  for (const h of [
    "Day",
    "In",
    "Out",
    "Pause",
    "Worked",
    "±",
    "Tasks",
    "Commits",
  ])
    header.createSpan({ text: h });

  let closedWorked = 0,
    closedDays = 0,
    running = null;
  const commitCells = new Map();
  for (const day of days) {
    const h = hours(day);
    const cls = ["wo-row"];
    if (day.d.isSame(today, "day")) cls.push("is-today");
    if (!day.file) cls.push("is-missing");
    const row = table.createDiv({ cls: cls.join(" ") });

    const name = row.createSpan({ cls: "wo-day" });
    const link = name.createEl("a", {
      text: day.d.format("dd D.M."),
      attr: { title: day.file ? `Open ${day.key}` : "No note" },
    });
    if (day.file) link.addEventListener("click", (e) => open(day.file, e));
    else link.addClass("is-disabled");

    row.createSpan({ text: h.start != null ? clock(h.start) : "—" });
    row.createSpan({
      text:
        h.state === "closed" ? clock(h.end) : h.state === "running" ? "…" : "—",
    });
    const pauseCell = row.createSpan({
      cls: "wo-pause",
      text:
        h.state === "none"
          ? "—"
          : h.state === "closed"
            ? `${deducted(h.pause)} min`
            : `${h.pause} min`,
    });
    if (h.pauses?.length || h.aways?.length) {
      const list = pauseCell.createDiv({ cls: "wo-pause-list" });
      for (const p of h.pauses) list.createDiv({ text: p });
      for (const p of h.aways) list.createDiv({ cls: "is-away", text: `away ${p}` });
      pauseCell.title =
        `${h.pause} min pause tracked` +
        (h.state === "closed" && h.pause < BREAK_MIN ? `, minimum ${BREAK_MIN} deducted` : "") +
        (h.away ? `\n${span(h.away)} away (not worked, not a break)` : "");
    }
    if (h.state === "closed") {
      closedWorked += h.worked;
      closedDays++;
      row.createSpan({ cls: "wo-worked", text: span(h.worked) });
      const diff = h.worked - TARGET_MIN;
      row.createSpan({
        cls: `wo-diff ${diff < 0 ? "is-neg" : "is-pos"}`,
        text: signed(diff),
      });
    } else if (h.state === "running") {
      running = h;
      row.createSpan({ cls: "wo-worked", text: span(h.worked) });
      row.createSpan({ cls: "wo-diff is-running", text: "running" });
    } else {
      row.createSpan({ text: "—" });
      row.createSpan({
        cls: "wo-diff",
        text: h.state === "unclosed" ? "no clock out" : "",
      });
    }
    const total = day.done.length + day.open.length;
    row.createSpan({
      cls: "wo-tasks",
      text: total ? `${day.done.length}/${total}` : "—",
      attr: { title: `${day.done.length} done, ${day.open.length} open` },
    });
    commitCells.set(day.key, row.createSpan({ cls: "wo-commits", text: "·" }));
  }

  // footer: totals and balance (closed days only, like the worktime "Week" caption)
  const balance = closedWorked - closedDays * TARGET_MIN;
  const foot = root.createDiv({ cls: "wo-foot" });
  const stat = (label, value, cls = "", tip = "") => {
    const s = foot.createDiv({
      cls: `wo-stat ${cls}`,
      attr: tip ? { title: tip } : {},
    });
    s.createDiv({ cls: "wo-stat-value", text: value });
    s.createDiv({ cls: "wo-stat-label", text: label });
  };
  stat(
    "worked",
    span(closedWorked + (running?.worked ?? 0)),
    "",
    running ? "including today so far" : "",
  );
  stat(
    "target",
    span(closedDays * TARGET_MIN),
    "",
    `${plural(closedDays, "closed day")} × ${span(TARGET_MIN)}`,
  );
  stat(
    "balance",
    closedDays ? signed(balance) : "—",
    closedDays ? (balance < 0 ? "is-neg" : "is-pos") : "",
    "Closed days only - a running day counts once you clock out",
  );
  if (running)
    stat(
      "today",
      `${span(running.worked)} · leave ${clock((running.start + TARGET_MIN + running.away + deducted(running.pause)) % 1440)}`,
      "is-running",
    );
  return commitCells;
}

function renderTasks(days) {
  const seen = new Set();
  const done = [];
  for (const day of days)
    for (const t of day.done)
      if (!seen.has(t)) {
        seen.add(t);
        done.push({ text: t, day });
      }
  // what is still open: the newest note of the week decides
  const last = [...days].reverse().find((d) => d.file);
  const uniq = (list) => [...new Set(list)].filter((t) => !seen.has(t));
  const stillOpen = last ? uniq([...last.open, ...last.next]) : [];
  const general = last ? uniq(last.general) : [];

  const sum = root.createDiv({ cls: "wo-summary" });
  for (const [n, label, cls] of [
    [done.length, "done", "is-pos"],
    [stillOpen.length, "open", ""],
    [general.length, "general", ""],
  ])
    sum.createSpan({ cls: `wo-pill ${cls}`, text: `${n} ${label}` });
  const activeDays = days.filter((d) => d.done.length).length;
  if (activeDays)
    sum.createSpan({
      cls: "wo-muted",
      text: `on ${plural(activeDays, "day")}`,
    });

  const section = (title, iconName, build) => {
    const s = root.createDiv({ cls: "wo-section" });
    const h = s.createDiv({ cls: "wo-section-head" });
    icon(h.createSpan({ cls: "wo-section-icon" }), iconName);
    h.createSpan({ text: title });
    build(s);
  };
  section("Done this week", "check-circle-2", (s) => {
    if (!done.length)
      return s.createDiv({
        cls: "wo-empty",
        text: "Nothing logged as done yet.",
      });
    for (const day of days) {
      const items = done.filter((x) => x.day === day);
      if (!items.length) continue;
      const g = s.createDiv({ cls: "wo-group" });
      g.createDiv({
        cls: "wo-group-head",
        text: `${day.d.format("dddd")} · ${items.length}`,
      });
      const ul = g.createEl("ul", { cls: "wo-list" });
      for (const x of items) md(ul.createEl("li"), x.text);
    }
  });
  section("Still open", "circle-dashed", (s) => {
    if (!stillOpen.length)
      return s.createDiv({ cls: "wo-empty", text: "Nothing open. 🎉" });
    const ul = s.createEl("ul", { cls: "wo-list is-open" });
    for (const t of stillOpen) md(ul.createEl("li"), t);
  });
  if (general.length)
    section("General TODOs", "list-todo", (s) => {
      const ul = s.createEl("ul", { cls: "wo-list is-open" });
      for (const t of general) md(ul.createEl("li"), t);
    });
}

function renderDev(data, refresh) {
  root.empty();
  const head = root.createDiv({ cls: "wo-summary" });
  const btn = head.createEl("button", {
    cls: "wo-refresh",
    attr: { title: "Refresh", "aria-label": "Refresh" },
  });
  icon(btn, "refresh-cw", "↻");
  btn.addEventListener("click", refresh);
  if (data == null)
    return root.createDiv({
      cls: "wo-empty",
      text: "Commits & pull requests need the desktop app.",
    });

  const { commits, prs } = data;
  const byRepo = new Map();
  for (const c of commits.list) {
    if (!byRepo.has(c.repo))
      byRepo.set(c.repo, { name: c.repoName, repo: c.repo, list: [] });
    byRepo.get(c.repo).list.push(c);
  }
  const opened = prs.opened ?? [],
    merged = prs.merged ?? [],
    reviewing = prs.reviewing ?? []; // empty on error, sections say why
  head.prepend(
    ...[
      [plural(commits.list.length, "commit"), ""],
      [plural(byRepo.size, "repo"), ""],
      [`${opened.length} PRs opened`, ""],
      [`${merged.length} merged`, "is-pos"],
      [`${reviewing.length} reviewing`, ""],
    ].map(([text, cls]) => createSpan({ cls: `wo-pill ${cls}`, text })),
  );

  // commits per repo, busiest first
  const s = root.createDiv({ cls: "wo-section" });
  const sh = s.createDiv({ cls: "wo-section-head" });
  icon(sh.createSpan({ cls: "wo-section-icon" }), "git-commit-horizontal");
  sh.createSpan({ text: "Commits" });
  if (!commits.list.length)
    s.createDiv({ cls: "wo-empty", text: "No commits this week." });
  for (const g of [...byRepo.values()].sort(
    (a, b) => b.list.length - a.list.length,
  )) {
    const box = s.createDiv({ cls: "wo-group" });
    const groupHead = box.createDiv({ cls: "wo-group-head" });
    groupHead.createSpan({
      cls: "wo-repo",
      text: g.name,
      attr: { title: g.repo },
    });
    const daysActive = new Set(g.list.map((c) => c.date)).size;
    groupHead.createSpan({
      cls: "wo-muted",
      text: ` · ${plural(g.list.length, "commit")} on ${plural(daysActive, "day")}`,
    });
    const ul = box.createEl("ul", { cls: "wo-list wo-commit-list" });
    const draw = (all) => {
      ul.empty();
      for (const c of all ? g.list : g.list.slice(0, PER_REPO)) {
        const li = ul.createEl("li");
        li.createSpan({
          cls: "wo-when",
          text: moment(c.date, "YYYY-MM-DD").format("dd"),
        });
        li.createSpan({
          cls: "wo-subject",
          text: c.subject,
          attr: { title: c.subject },
        });
        li.createSpan({ cls: "wo-hash", text: c.hash });
      }
      if (g.list.length > PER_REPO) {
        const more = ul.createEl("li", { cls: "wo-more" }).createEl("button", {
          text: all ? "Show less" : `Show ${g.list.length - PER_REPO} more`,
        });
        more.addEventListener("click", () => draw(!all));
      }
    };
    draw(false);
  }

  // pull requests
  const prSection = (title, iconName, list, failed, empty) => {
    const p = root.createDiv({ cls: "wo-section" });
    const ph = p.createDiv({ cls: "wo-section-head" });
    icon(ph.createSpan({ cls: "wo-section-icon" }), iconName);
    ph.createSpan({ text: title });
    if (failed)
      return p.createDiv({
        cls: "wo-empty",
        text: BB_ERRORS[failed] ?? BB_ERRORS.network,
      });
    if (!list.length) return p.createDiv({ cls: "wo-empty", text: empty });
    const ul = p.createEl("ul", { cls: "wo-list wo-pr-list" });
    for (const pr of list) {
      const li = ul.createEl("li");
      li.createSpan({ cls: "wo-repo", text: pr.repo });
      const url = safeUrl(pr.url);
      url
        ? li.createEl("a", {
            cls: "external-link wo-subject",
            text: pr.title,
            href: url,
            attr: { target: "_blank", rel: "noopener", title: pr.title },
          })
        : li.createSpan({ cls: "wo-subject", text: pr.title });
      if (pr.state)
        li.createSpan({ cls: `wo-state is-${pr.state}`, text: pr.state });
    }
  };
  prSection(
    "Pull requests opened",
    "git-pull-request-arrow",
    opened,
    prs.error,
    "No pull requests opened.",
  );
  prSection(
    "Pull requests merged",
    "git-merge",
    merged,
    prs.error,
    "No pull requests merged.",
  );
  prSection(
    "Reviewing",
    "eye",
    reviewing,
    prs.reviewError,
    isCurrentWeek
      ? "No pull requests waiting on your review."
      : "No reviews this week.",
  );
}

switch (input?.section) {
  case "days": {
    const days = await loadDays();
    const cells = renderDays(days);
    // commit counts arrive later, so the table never waits on git
    loadDev()
      .then((data) => {
        const per = new Map();
        for (const c of data?.commits.list ?? [])
          per.set(c.date, (per.get(c.date) ?? 0) + 1);
        for (const [k, cell] of cells)
          cell.setText(data ? String(per.get(k) ?? 0) : "—");
      })
      .catch((e) => console.warn("week-overview: commits failed", e));
    break;
  }
  case "tasks":
    renderTasks(await loadDays());
    break;
  case "dev": {
    const load = async (force = false) => {
      root.empty();
      root.createDiv({ cls: "wo-empty", text: "Scanning repositories…" });
      try {
        renderDev(await loadDev(force), () => load(true));
      } catch (e) {
        root.empty();
        root.createDiv({
          cls: "wo-empty",
          text: `Dev summary failed: ${e.message ?? e}`,
        });
      }
    };
    await load();
    break;
  }
  default:
    root.createDiv({
      cls: "wo-empty",
      text: `week-overview: unknown section "${input?.section}"`,
    });
}
