// Ticked tasks in "TODOs Today" move to "Done Today" automatically (vault-wide
// listener, installed once). Loaded from here because every daily note has
// this block, old ones included.
await dv.view("_globals/views/task-done");

const notify = (message) => {
  try { new Notice(message); } catch { console.warn("task-rollover:", message); }
};

// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
const file = app.vault.getAbstractFileByPath(dv.current()?.file?.path ?? "");
const button = dv.el("button", "Move Open Tasks", { cls: "carry-todos" });

// The copy itself lives in move-open-tasks, shared with the worktime "Clock
// out" button, which runs it automatically when the day ends.
await dv.view("_globals/views/move-open-tasks");

button.addEventListener("click", async () => {
  button.disabled = true;
  try {
    notify(await globalThis.moveOpenTasks(file));
  } catch (error) {
    notify(`Move Open Tasks failed: ${error.message ?? error}`);
  } finally {
    button.disabled = false;
  }
});
