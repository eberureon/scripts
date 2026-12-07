// Hero header for the daily notes: date, KW, Mon–Fri week strip and the
// football match chip (when configured).
//   await dv.view("_globals/views/daily-header")
// Daily notes live in 00_Dailies/YYMM_MMM/YYYY-MM-DD.md (see the template).
// Everything comes from the vault index - no file reads - so redraws are cheap.

const DAILIES = "00_Dailies";
const moment = window.moment;

const isDaily = (f) => f.path.startsWith(DAILIES + "/") && /^\d{4}-\d{2}-\d{2}$/.test(f.basename);
const monthFolder = (d) => `${DAILIES}/${d.clone().locale("en").format("YYMM_MMM")}`;
const dailies = () => new Map(app.vault.getMarkdownFiles().filter(isDaily).map((f) => [f.basename, f]));
const key = (d) => d.format("YYYY-MM-DD");

const current = dv.current()?.file;
const parsed = moment(current?.name, "YYYY-MM-DD", true);
const day = parsed.isValid() ? parsed : moment().startOf("day");
const today = moment().startOf("day");
const files = dailies();

// Open a day's note; a missing one is created in its month folder, where the
// Templater folder template fills it in. Cmd/Ctrl-click opens a new tab.
const openDay = async (d, evt) => {
  const newLeaf = !!(evt && (evt.metaKey || evt.ctrlKey));
  const hit = dailies().get(key(d));
  if (hit) return app.workspace.getLeaf(newLeaf).openFile(hit);
  const folder = monthFolder(d);
  if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
  await app.workspace.openLinkText(`${folder}/${key(d)}`, current?.path ?? "", newLeaf);
};

const WEEKLIES = "01_Weeklies";
const openWeek = async (d, evt) => {
  const newLeaf = !!(evt && (evt.metaKey || evt.ctrlKey));
  const path = `${WEEKLIES}/${d.format("GGGG-[W]WW")}`;
  const hit = app.vault.getAbstractFileByPath(`${path}.md`);
  if (hit) return app.workspace.getLeaf(newLeaf).openFile(hit);
  if (!app.vault.getAbstractFileByPath(WEEKLIES)) await app.vault.createFolder(WEEKLIES);
  await app.workspace.openLinkText(path, current?.path ?? "", newLeaf);
};

// previous existing note (skips weekends/holidays), else the previous weekday
const prevDay = () => {
  const before = [...files.keys()].filter((k) => k < key(day)).sort().pop();
  if (before) return moment(before, "YYYY-MM-DD");
  const d = day.clone().subtract(1, "day");
  while (d.isoWeekday() > 5) d.subtract(1, "day");
  return d;
};
// next existing note if there is one before the next weekday, else the next weekday
const nextDay = () => {
  const d = day.clone().add(1, "day");
  while (d.isoWeekday() > 5) d.add(1, "day");
  const after = [...files.keys()].filter((k) => k > key(day)).sort()[0];
  return after && after < key(d) ? moment(after, "YYYY-MM-DD") : d;
};

const relative = () => {
  const diff = day.diff(today, "days");
  if (diff === 0) return { text: "Today", cls: "is-today" };
  if (diff === -1) return { text: "Yesterday", cls: "" };
  if (diff === 1) return { text: "Tomorrow", cls: "" };
  return { text: diff < 0 ? `${-diff} days ago` : `in ${diff} days`, cls: "" };
};

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".dh").forEach((e) => e.remove());
const root = dv.el("div", "", { cls: "dh" });

// --- left: date ----------------------------------------------------------------
const left = root.createDiv({ cls: "dh-main" });
left.createDiv({ cls: "dh-weekday", text: day.format("dddd") });
left.createDiv({ cls: "dh-date", text: day.format("D. MMMM YYYY") });
const meta = left.createDiv({ cls: "dh-meta" });
// KW chip opens this week's overview note (01_Weeklies/GGGG-[W]WW), creating it
// if needed - the weekly-note folder template fills it in.
const week = meta.createEl("a", {
  cls: "dh-chip dh-link dh-week-link",
  attr: { title: `Week overview ${day.format("GGGG-[W]WW")}`, "aria-label": "Open week overview" },
});
const weekIcon = week.createSpan({ cls: "dh-chip-icon" });
try { (window.setIcon ?? require("obsidian").setIcon)(weekIcon, "calendar-range"); } catch { weekIcon.remove(); }
week.createSpan({ text: `KW ${day.format("WW")}` });
week.addEventListener("click", (e) => openWeek(day, e));
const rel = relative();
meta.createSpan({ cls: `dh-chip ${rel.cls}`, text: rel.text });
if (!day.isSame(today, "day")) {
  const back = meta.createEl("a", { cls: "dh-chip dh-link", text: "Go to today" });
  back.addEventListener("click", (e) => openDay(today, e));
}

// --- right: match chip + week strip ------------------------------------------
const right = root.createDiv({ cls: "dh-side" });
const matchSlot = right.createDiv({ cls: "dh-match" });

const strip = right.createDiv({ cls: "dh-week" });
const arrow = (label, target, title) => {
  const b = strip.createEl("button", { cls: "dh-arrow", text: label, attr: { "aria-label": title, title } });
  b.addEventListener("click", (e) => openDay(target(), e));
};
arrow("‹", prevDay, "Previous note");
const monday = day.clone().startOf("isoWeek");
for (let i = 0; i < 5; i++) {
  const d = monday.clone().add(i, "days");
  const cls = ["dh-day"];
  if (d.isSame(day, "day")) cls.push("is-current");
  if (d.isSame(today, "day")) cls.push("is-today");
  if (files.has(key(d))) cls.push("has-note");
  const b = strip.createEl("button", {
    cls: cls.join(" "),
    attr: { title: `${d.format("dddd, D. MMMM")}${files.has(key(d)) ? "" : " · create note"}` },
  });
  b.createSpan({ cls: "dh-day-name", text: d.format("dd") });
  b.createSpan({ cls: "dh-day-num", text: d.format("D") });
  b.createSpan({ cls: "dh-day-dot" });
  b.addEventListener("click", (e) => openDay(d, e));
}
arrow("›", nextDay, "Next working day");

try {
  await dv.view("_globals/views/football-match", { slot: matchSlot });
} catch (e) {
  console.warn("daily-header: football-match failed", e);
}
