---
week: KW-<% moment(tp.file.title, "GGGG-[W]WW", true).isValid() ? moment(tp.file.title, "GGGG-[W]WW").format("WW") : moment().format("WW") %>
start: <% (moment(tp.file.title, "GGGG-[W]WW", true).isValid() ? moment(tp.file.title, "GGGG-[W]WW") : moment()).startOf("isoWeek").format("YYYY-MM-DD") %>
end: <% (moment(tp.file.title, "GGGG-[W]WW", true).isValid() ? moment(tp.file.title, "GGGG-[W]WW") : moment()).startOf("isoWeek").add(6, "days").format("YYYY-MM-DD") %>
tags:
  - weekly
cssclasses:
  - daily-note
  - weekly-note
---
<%*
/* Weekly notes live in 01_Weeklies, named GGGG-[W]WW (ISO week, e.g. 2026-W50).
   The KW chip in the daily header and the ‹ › buttons of the week view create
   them there; everything below is live (_globals/views/week-overview). */
const WEEKLIES = "01_Weeklies";
const parsed = moment(tp.file.title, "GGGG-[W]WW", true);
const self = tp.config.target_file;

// Duplicate guard: a note for this week already in 01_Weeklies wins.
const existing = parsed.isValid() && app.vault.getAbstractFileByPath(`${WEEKLIES}/${tp.file.title}.md`);
if (existing && existing.path !== self.path) {
  new Notice(`This week's note already exists — opened ${existing.path}`);
  setTimeout(async () => {
    try {
      await app.workspace.getLeaf(false).openFile(existing);
      await app.fileManager.trashFile(self);
    } catch (e) { console.warn("weekly-note-template: duplicate cleanup failed", e); }
  }, 300);
  return;
}

// Created anywhere else: move into 01_Weeklies. A failure must not abort the template.
if (parsed.isValid() && tp.file.folder(true) !== WEEKLIES) {
  try {
    if (!app.vault.getAbstractFileByPath(WEEKLIES)) await app.vault.createFolder(WEEKLIES).catch(() => {});
    await tp.file.move(`${WEEKLIES}/${tp.file.title}`);
  } catch (e) {
    console.warn("weekly-note-template: move failed", e);
    new Notice(`Weekly note: could not move into ${WEEKLIES} (${e.message ?? e})`);
  }
}
%>
```dataviewjs
await dv.view("_globals/views/week-overview", { section: "days" });
```

## Tasks

```dataviewjs
await dv.view("_globals/views/week-overview", { section: "tasks" });
```

## Commits & Pull Requests

```dataviewjs
await dv.view("_globals/views/week-overview", { section: "dev" });
```

## Notes

- 
