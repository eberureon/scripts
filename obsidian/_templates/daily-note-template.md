---
week: KW-<% tp.date.now('ww',0, tp.file.title, 'YYYY-MM-DD') %>
date: <% tp.date.now("YYYY-MM-DD") %>
clock_in:
clock_out:
pause_start:
pause_total: 0
pauses: []
away_start:
away_total: 0
aways: []
tags:
  - daily
  - log
cssclasses:
  - daily-note
---
<%*
/* Daily notes live in month folders below 00_Dailies, named YYMM_MMM
   (e.g. 00_Dailies/2612_Dec/2026-12-01).
   Keep in sync with bin/daily, which renders the same note outside Obsidian. */
const DAILIES = "00_Dailies";
const isDaily = (f) => f.path.startsWith(DAILIES + "/") && /^\d{4}-\d{2}-\d{2}$/.test(f.basename);
const parsed = moment(tp.file.title, "YYYY-MM-DD", true);
const day = parsed.isValid() ? parsed : moment();
const monthFolder = (d) => `${DAILIES}/${d.clone().locale("en").format("YYMM_MMM")}`;

/* Duplicate guard. The core "Open today's daily note" command only looks in its
   own folder (00_Dailies/), so when today's note already sits in its month
   folder it creates a second file and runs this template on it. Open the real
   note instead and throw the fresh copy away once Templater is done with it. */
const self = tp.config.target_file;
const existing = parsed.isValid() && app.vault.getMarkdownFiles()
  .find(f => isDaily(f) && f.basename === tp.file.title && f.path !== self.path);
if (existing) {
  new Notice(`Today's note already exists — opened ${existing.path}`);
  setTimeout(async () => {
    try {
      await app.workspace.getLeaf(false).openFile(existing);
      await app.fileManager.trashFile(self);
    } catch (e) { console.warn("daily-note-template: duplicate cleanup failed", e); }
  }, 300);
  return;
}

// Move this note into its month folder if it was created anywhere else. A
// failure here must not abort the template - the note just stays where it is.
if (parsed.isValid()) {
  const target = monthFolder(day);
  if (tp.file.folder(true) !== target) {
    try {
      if (!app.vault.getAbstractFileByPath(target)) await app.vault.createFolder(target).catch(() => {});
      await tp.file.move(`${target}/${tp.file.title}`);
    } catch (e) {
      console.warn("daily-note-template: move failed", e);
      new Notice(`Daily note: could not move into ${target} (${e.message ?? e})`);
    }
  }
}

/* Carry over open TODOs and General TODOs from the most recent earlier daily
   note (not necessarily yesterday - skips weekends/holidays, any month folder). */
const prev = app.vault.getMarkdownFiles()
  .filter(f => isDaily(f) && f.basename < tp.file.title)
  .sort((a, b) => a.basename.localeCompare(b.basename))
  .pop();
let todosToday = "> - [ ] Add task you are tackling today.";
let generalNotesToday = "> - [ ] Add a general task.";
let prevText = "";
try { prevText = prev ? await app.vault.read(prev) : ""; }
catch (e) { console.warn("daily-note-template: could not read previous note", e); }
if (prevText) {
  const lines = prevText.split("\n");
  const start = lines.findIndex(l => /^>\s*\[!abstract\][+-]?\s*TODOs (Tomorrow|Next Day)/i.test(l));
  if (start !== -1) {
    const body = [];
    for (let i = start + 1; i < lines.length && /^>(?!\s*\[!)/.test(lines[i]); i++) body.push(lines[i]);
    const real = body.filter(l => !/Add tasks (that need to be tackled tomorrow|for the next working day) here/.test(l) && l.replace(/^>\s*/, "").trim() !== "");
    if (real.length) todosToday = real.join("\n");
  }
  const notesStart = lines.findIndex(l => /^>\s*\[!abstract\][+-]?\s*General TODOs Next Day$/i.test(l));
  if (notesStart !== -1) {
    const body = [];
    for (let i = notesStart + 1; i < lines.length && /^>(?!\s*\[!)/.test(lines[i]); i++) body.push(lines[i]);
    const real = body.filter(l => !/Add general tasks for the next working day here/.test(l) && l.replace(/^>\s*/, "").trim() !== "");
    if (real.length) generalNotesToday = real.join("\n");
  }
}
%>
```dataviewjs

await dv.view("_globals/views/daily-header");
```

<%* try { tR += await tp.web.daily_quote(); } catch (e) { console.warn("daily quote unavailable", e); } %>

> [!clock] Work Time
> ```dataviewjs
> await dv.view("_globals/views/worktime");
> ```

## [[01_Weeklies/<% tp.date.now("GGGG-[W]WW", 0, tp.file.title, "YYYY-MM-DD") %>|Daily Tasks Log]]

```dataviewjs
await dv.view("_globals/views/task-progress");
```

> [!todo]+ TODOs Today
<% todosToday %>

> [!success]+ Done Today
> Add task successfully finished today.

> [!abstract]+ TODOs Next Day
> Add tasks for the next working day here.

> [!note]+ General TODOs
<% generalNotesToday %>

> [!abstract]+ General TODOs Next Day
> Add general tasks for the next working day here.

```dataviewjs
await dv.view("_globals/views/task-rollover");
```

## Daily Notes

- 

## Dev Activity

```dataviewjs
await dv.view("_globals/views/open-sessions");
```

```dataviewjs
await dv.view("_globals/views/dev-activity");
```

## Today's Created Notes

> [!example]- Created Today
> ```dataview
> table without id
> file.link as Note,
> file.folder as Folder,
> file.ctime as "Created"
> FROM ""
> where file.ctime >= date(<%tp.file.title%>) AND file.ctime <= date(<%moment(tp.file.title,'YYYY-MM-DD').add(1, 'd').format("YYYY-MM-DD")%>) AND file.path != this.file.path
> sort file.ctime desc
> ```

> [!example]- Modified Today
> ```dataview
> table without id
> file.link as Note,
> file.folder as Folder,
> file.mtime as "Last Modified"
> FROM ""
> where file.mtime >= date(<%tp.file.title%>) AND file.mtime <= date(<%moment(tp.file.title,'YYYY-MM-DD').add(1, 'd').format("YYYY-MM-DD")%>) AND file.path != this.file.path
> sort file.mtime desc
> ```
