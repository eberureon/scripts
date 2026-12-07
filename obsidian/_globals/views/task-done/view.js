// Moves ticked tasks from "TODOs Today" into "Done Today" as plain bullets:
//   > - [x] Ship it          (TODOs Today)
//   >   - with a sub-line
// becomes
//   > - Ship it              (Done Today, appended)
//   >   - with a sub-line
//   await dv.view("_globals/views/task-done")
// Installs one vault-wide listener (once per app session, replaced when this
// file changes) that reacts to every daily note as soon as it is saved, and
// sweeps the current note once. Renders nothing.

const DAILIES = "00_Dailies";
const VERSION = 1;
const SOURCE = /^>\s*\[!todo\][+-]?\s*TODOs Today/i;
const TARGET = /^>\s*\[!success\][+-]?\s*Done Today/i;
const PLACEHOLDER = /^>\s*Add task successfully finished today\.?\s*$/;

const isDaily = (f) => f?.extension === "md" && f.path.startsWith(DAILIES + "/") && /^\d{4}-\d{2}-\d{2}$/.test(f.basename);
const indent = (l) => l.replace(/^>\s?/, "").match(/^[ \t]*/)[0].length;
const isTopTask = (l) => /^>\s?[-*] \[.\]/.test(l);
const isTicked = (l) => /^>\s?[-*] \[[^ ]\]/.test(l);

const body = (lines, re) => {
  const h = lines.findIndex((l) => re.test(l));
  if (h === -1) return null;
  let e = h + 1;
  while (e < lines.length && /^>(?!\s*\[!)/.test(lines[e])) e++;
  return { start: h + 1, end: e };
};

// Pure transform: returns the new text, or null when nothing moves.
function transform(text) {
  const lines = text.split("\n");
  const src = body(lines, SOURCE), dst = body(lines, TARGET);
  if (!src || !dst) return null;

  const keep = [], moved = [];
  let carrying = false, taskIndent = 0;
  for (const l of lines.slice(src.start, src.end)) {
    if (isTopTask(l)) {
      carrying = isTicked(l);
      taskIndent = indent(l);
      if (carrying) moved.push(l.replace(/^(>\s?[-*]) \[.\]\s?/, "$1 "));
      else keep.push(l);
      continue;
    }
    if (carrying && indent(l) > taskIndent && l.replace(/^>\s*/, "").trim()) moved.push(l);
    else { carrying = false; keep.push(l); }
  }
  if (!moved.length) return null;
  // never leave the callout empty - an empty callout loses its body on the next edit
  if (!keep.some((l) => l.replace(/^>\s*/, "").trim())) keep.push("> - [ ] ");

  const done = lines.slice(dst.start, dst.end).filter((l) => !PLACEHOLDER.test(l));
  // replace the later block first so the earlier indices stay valid
  const ops = [
    { ...src, with: keep },
    { ...dst, with: [...done, ...moved] },
  ].sort((a, b) => b.start - a.start);
  for (const op of ops) lines.splice(op.start, op.end - op.start, ...op.with);
  return lines.join("\n");
}

async function sweep(file) {
  if (!isDaily(file)) return;
  const text = await app.vault.cachedRead(file);
  if (!transform(text)) return;   // cheap check before writing
  await app.vault.process(file, (t) => transform(t) ?? t);
}

const state = globalThis.__taskDone;
if (!state || state.version !== VERSION) {
  if (state?.ref) app.metadataCache.offref(state.ref);
  const ref = app.metadataCache.on("changed", (file) => {
    sweep(file).catch((e) => console.warn("task-done:", e));
  });
  globalThis.__taskDone = { version: VERSION, ref, transform };
}

const current = app.vault.getAbstractFileByPath(dv.current()?.file?.path ?? "");
await sweep(current).catch((e) => console.warn("task-done:", e));
