// Progress ring for today's tasks. Open = unticked top-level tasks in
// "TODOs Today"; done = top-level items in "Done Today" (plain bullets, which is
// where task-done moves ticked tasks) plus anything ticked but not moved yet.
//   await dv.view("_globals/views/task-progress")
// Callout bodies are found the same way as in task-rollover/view.js: the header
// line, then every following line that starts with ">".

const TODO = /^>\s*\[!todo\][+-]?\s*TODOs Today/i;
const DONE = /^>\s*\[!success\][+-]?\s*Done Today/i;
const R = 15, C = 2 * Math.PI * R;

const file = app.vault.getAbstractFileByPath(dv.current()?.file?.path ?? "");
const lines = file ? (await app.vault.cachedRead(file)).split("\n") : [];

let done = 0, total = 0;
for (const re of [TODO, DONE]) {
  const h = lines.findIndex((l) => re.test(l));
  if (h === -1) continue;
  for (let i = h + 1; i < lines.length && /^>(?!\s*\[!)/.test(lines[i]); i++) {
    // no extra indent: top-level only; "- [ ] " with no text is the empty slot
    const m = lines[i].match(/^>\s?[-*] (?:\[(.)\])?\s*(\S.*)?$/);
    if (!m || !m[2]) continue;
    const ticked = m[1] !== undefined && m[1] !== " ";
    if (re === DONE && m[1] === undefined) { total++; done++; continue; }   // plain bullet in Done Today
    if (m[1] === undefined) continue;                                        // plain bullet in TODOs: not a task
    total++;
    if (ticked) done++;
  }
}

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".tp").forEach((e) => e.remove());
const ratio = total ? done / total : 0;
const box = dv.el("div", "", { cls: `tp${total && done === total ? " is-complete" : ""}` });

const svg = box.createSvg("svg", { cls: "tp-ring", attr: { viewBox: "0 0 36 36", width: 36, height: 36 } });
svg.createSvg("circle", { cls: "tp-track", attr: { cx: 18, cy: 18, r: R } });
const arc = svg.createSvg("circle", {
  cls: "tp-arc",
  attr: { cx: 18, cy: 18, r: R, "stroke-dasharray": C, "stroke-dashoffset": C },
});
// start from empty so the arc animates to its value
requestAnimationFrame(() => arc.setAttribute("stroke-dashoffset", String(C * (1 - ratio))));

const text = box.createDiv({ cls: "tp-text" });
if (!total) {
  text.createSpan({ cls: "tp-main", text: "No tasks yet" });
} else {
  text.createSpan({ cls: "tp-main", text: `${done} / ${total} done` });
  text.createSpan({
    cls: "tp-sub",
    text: done === total ? "All done — nice." : `${Math.round(ratio * 100)} % · ${total - done} open`,
  });
}
