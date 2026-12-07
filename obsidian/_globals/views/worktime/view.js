// Work Time widget for the daily notes.
//   await dv.view("Work/_Global/views/worktime")
// Reads/writes the clock_in / clock_out frontmatter plus two kinds of tracked
// gaps, pause and away, each stored the same way. view.css alongside styles it.
//   <kind>_start  "HH:mm" while one is running, empty otherwise
//   <kind>_total  minutes of all finished ones (summed over every click)
//   <kind>s       list of the finished ones as "HH:mm-HH:mm" (start-end)
// A pause counts towards the minimum break. Time away (errand, doctor, leaving
// and coming back later) is just not worked: it comes off on top of the break.
// bin/day writes the same properties - keep the two in sync.
//
// Loaded ONCE into globalThis by the note's dataviewjs block and called
// synchronously on every later render. That matters: Dataview re-renders a
// block on every index change (~2.5s while you type) by emptying it and
// re-running the script, and the browser only paints that empty state if the
// script yields for real I/O. Going through dv.view() reads two files from the
// vault each time, which is exactly such a yield - hence the flicker. With the
// code cached there is no I/O, the rebuild finishes inside the same task, and
// nothing is ever painted empty.
//
// The widget also redraws itself after a clock button and once a minute while
// the day runs, so it stays correct between Dataview refreshes.

// Minimum break deducted once the day is closed off. The tracked pauses are
// deducted instead when they add up to more. While the day runs only the pauses
// actually taken come off - the rest of the break may not have happened yet.
const BREAK_MIN = 30;
// Daily target; drives the progress bar, "leave at" and the week balance.
const TARGET_MIN = 8 * 60;
// How often the running figure re-ticks. Display granularity is one minute.
const TICK_SECONDS = 60;

const path = dv.current()?.file?.path;
const file = path ? app.vault.getAbstractFileByPath(path) : null;

// Stored as plain "HH:mm" strings, but YAML/Dataview may hand back a number or
// a date object, so go through the text in every case.
const minutes = (v) => {
  const m = String(v ?? "").match(/(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const span = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`);
const elapsed = (from, to) => (to - from + 24 * 60) % (24 * 60);   // tolerate crossing midnight
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const KINDS = ["pause", "away"];
const LABEL = { pause: "Pause", away: "Away" };
const gapTotal = (fm, kind) => Math.max(0, Math.round(Number(fm[`${kind}_total`]) || 0));
// finished ones plus the one still running, if any
const gapSoFar = (fm, kind, at) => {
  const s = minutes(fm[`${kind}_start`]);
  return gapTotal(fm, kind) + (s == null ? 0 : elapsed(s, at));
};
// finished ones as "HH:mm-HH:mm"; tolerates a single string or a missing field
const gapList = (fm, kind) => {
  const v = fm[`${kind}s`];
  return (Array.isArray(v) ? v : v ? [v] : []).map(String);
};
// inside processFrontMatter: end a running gap at `at`, returns its minutes or null
const endGap = (fm, kind, at) => {
  const s = minutes(fm[`${kind}_start`]);
  if (s == null) return null;
  fm[`${kind}_total`] = gapTotal(fm, kind) + elapsed(s, at);
  fm[`${kind}_start`] = null;
  fm[`${kind}s`] = [...gapList(fm, kind), `${clock(s)}-${clock(at)}`];
  return elapsed(s, at);
};
const deducted = (pause) => Math.max(pause, BREAK_MIN);           // closed day: at least the minimum break
const net = (gross, pause, away = 0) => Math.max(0, gross - away - deducted(pause)); // never negative
const frontmatter = () => (file ? app.metadataCache.getFileCache(file)?.frontmatter ?? {} : {});

// Balance of the closed days in this note's ISO week: worked minus target.
// Reads the other daily notes' frontmatter from the metadata cache (no I/O).
const weekBalance = () => {
  const name = dv.current()?.file?.name ?? "";
  const day = window.moment(name, "YYYY-MM-DD", true);
  if (!day.isValid()) return null;
  const monday = day.clone().startOf("isoWeek").format("YYYY-MM-DD");
  const sunday = day.clone().endOf("isoWeek").format("YYYY-MM-DD");
  let balance = 0, days = 0;
  for (const f of app.vault.getMarkdownFiles()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.basename) || f.basename < monday || f.basename > sunday) continue;
    const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
    const a = minutes(fm.clock_in), b = minutes(fm.clock_out);
    if (a == null || b == null) continue;
    balance += net(elapsed(a, b), gapTotal(fm, "pause"), gapTotal(fm, "away")) - TARGET_MIN;
    days++;
  }
  return days ? { balance, days } : null;
};
const signed = (m) => `${m < 0 ? "−" : "+"}${span(Math.abs(m))}`;

// One timer per note, cleared before any redraw, so repeated draws cannot stack
// timers up and a closed-off day leaves none behind.
if (!globalThis.__worktimeTickers) globalThis.__worktimeTickers = {};
const clearTicker = () => {
  if (globalThis.__worktimeTickers[path]) {
    window.clearInterval(globalThis.__worktimeTickers[path]);
    delete globalThis.__worktimeTickers[path];
  }
};

const notify = (msg) => { try { new Notice(msg); } catch { console.warn("worktime:", msg); } };
// Returns true when the field was actually written.
const writeClock = async (field, offsetMinutes) => {
  if (!file) { notify("Work time: no active daily note"); return false; }

  const t = new Date(Date.now() + offsetMinutes * 60000);
  const now = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  let message = "";
  let written = false;

  await app.fileManager.processFrontMatter(file, (fm) => {
    if (fm[field]) {
      message = `Already clocked ${field === "clock_in" ? "in" : "out"} at ${fm[field]} — edit the ${field} property to change it.`;
      return;
    }
    fm[field] = now;
    written = true;

    if (field === "clock_in") {
      message = offsetMinutes
        ? `Clocked in at ${now} (−${Math.abs(offsetMinutes)} min)`
        : `Clocked in at ${now}`;
      return;
    }

    // a pause / away still running ends with the day
    for (const kind of KINDS) endGap(fm, kind, minutes(now));

    const start = minutes(fm.clock_in);
    if (start == null) {
      message = `Clocked out at ${now} — no clock_in recorded for this note.`;
      return;
    }
    const pause = gapTotal(fm, "pause"), away = gapTotal(fm, "away");
    message = `Clocked out at ${now} — ${span(net(elapsed(start, minutes(now)), pause, away))} worked, ` +
      `${deducted(pause)} min break deducted` + (away ? `, ${span(away)} away` : "");
  });

  notify(message);
  return written;
};

// Ending the day also copies the open tasks into the Next Day callouts, as the
// "Move Open Tasks" button below the task log does.
const clockOut = async () => {
  if (!(await writeClock("clock_out", 5))) return;
  try {
    await dv.view("_globals/views/move-open-tasks");
    notify(await globalThis.moveOpenTasks(file));
  } catch (error) {
    notify(`Move Open Tasks failed: ${error.message ?? error}`);
  }
};

const toggleGap = async (kind) => {
  if (!file) { notify("Work time: no active daily note"); return; }
  const t = new Date();
  const now = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  let message = "";

  await app.fileManager.processFrontMatter(file, (fm) => {
    if (minutes(fm.clock_in) == null || minutes(fm.clock_out) != null) {
      message = `${LABEL[kind]} is only available between clock in and clock out.`;
      return;
    }
    const other = KINDS.find((k) => k !== kind);
    if (minutes(fm[`${other}_start`]) != null) {
      message = `${LABEL[other]} is running since ${fm[`${other}_start`]} — end it first.`;
      return;
    }
    const added = endGap(fm, kind, minutes(now));
    if (added == null) {
      fm[`${kind}_start`] = now;
      if (fm[`${kind}_total`] == null || fm[`${kind}_total`] === "") fm[`${kind}_total`] = 0;
      message = `${LABEL[kind]} started at ${now}`;
      return;
    }
    message = `${LABEL[kind]} ended — +${added} min (total ${span(fm[`${kind}_total`])})`;
  });

  notify(message);
};

// A re-render can run this into the same container again and append rather than
// replace, so drop any earlier copy first.
// Live Preview moves the cursor into a code block (or its callout) when you
// click its rendered output, which flips it to source. Keep clicks on the
// widget to the widget; the block's own "</>" button still opens the source.
if (!dv.container.dataset.keepRendered) {
  dv.container.dataset.keepRendered = "1";
  for (const type of ["mousedown", "click"])
    dv.container.addEventListener(type, (e) => e.stopPropagation());
}
dv.container.querySelectorAll(".worktime").forEach((e) => e.remove());
clearTicker();

// Both rows live in one container, centred by the same flex box, so they cannot
// drift onto different axes.
const box = dv.el("div", "", { cls: "worktime" });

function draw() {
  clearTicker();
  box.empty();
  const fm = frontmatter();
  const start = minutes(fm.clock_in);
  const end = minutes(fm.clock_out);

  const times = box.createEl("div", { cls: "worktime-row worktime-times" });
  // progress towards the daily target, with pause / leave-at / week captions
  const meter = box.createDiv({ cls: "worktime-meter" });
  const fill = meter.createDiv({ cls: "worktime-bar" }).createDiv({ cls: "worktime-fill" });
  const caps = meter.createDiv({ cls: "worktime-caps" });
  const capPause = caps.createSpan({ cls: "worktime-cap" });
  const capMain = caps.createSpan({ cls: "worktime-cap is-main" });
  const capWeek = caps.createSpan({ cls: "worktime-cap" });
  const updateMeter = (worked, at) => {
    const running = start != null && end == null;
    meter.toggleClass("is-hidden", start == null);
    meter.toggleClass("is-over", worked >= TARGET_MIN);
    fill.style.width = `${Math.min(100, Math.round((worked / TARGET_MIN) * 100))}%`;
    const gap = (kind) => (running ? gapSoFar(fm, kind, at) : gapTotal(fm, kind));
    const pause = gap("pause"), away = gap("away");
    capPause.setText([pause && `Pause ${span(pause)}`, away && `Away ${span(away)}`].filter(Boolean).join(" · "));
    capPause.title = KINDS.flatMap((k) => gapList(fm, k).map((p) => `${LABEL[k]} ${p}`)).join("\n");
    if (worked >= TARGET_MIN) capMain.setText(`${signed(worked - TARGET_MIN)} overtime`);
    else if (running) capMain.setText(`Leave at ${clock((start + TARGET_MIN + away + deducted(pause)) % 1440)}`);
    else capMain.setText(`${span(TARGET_MIN - worked)} short`);
    capMain.title = running
      ? `Target ${span(TARGET_MIN)} + ${deducted(pause)} min break` + (away ? ` + ${span(away)} away` : "")
      : `Target ${span(TARGET_MIN)}`;
    const wk = weekBalance();
    capWeek.setText(wk ? `Week ${signed(wk.balance)}` : "");
    capWeek.title = wk ? `${wk.days} closed day${wk.days === 1 ? "" : "s"} this week vs. ${span(TARGET_MIN)} each` : "";
    capWeek.toggleClass("is-neg", !!wk && wk.balance < 0);
  };
  const chip = (cls, text, tip) =>
    times.createEl("span", { cls: `worktime-chip ${cls}`, text, attr: tip ? { title: tip } : {} });

  // Always the same three slots - In, duration, Out - so the row keeps one shape
  // whatever is filled in, mirrored around the duration and lining the two
  // buttons up under In and Out. Empty slots show an em dash.
  const open = start != null && end == null;
  const paused = open && minutes(fm.pause_start) != null;
  const away = open && minutes(fm.away_start) != null;
  chip("is-in", start == null ? "In —" : `In ${clock(start)}`, "Arrival");
  if (start != null && end != null) {
    const pause = gapTotal(fm, "pause"), awayMin = gapTotal(fm, "away");
    const worked = net(elapsed(start, end), pause, awayMin);
    updateMeter(worked, end);
    chip("is-total", span(worked),
      `Total worked, ${deducted(pause)} min break deducted` +
      (pause ? ` (${pause} min tracked, minimum ${BREAK_MIN})` : ` (minimum ${BREAK_MIN})`) +
      (awayMin ? `, ${span(awayMin)} away` : ""));
  } else if (start != null) {
    const live = chip(paused ? "is-paused" : away ? "is-paused is-away" : "is-running", "", "");
    const tick = () => {
      const at = nowMin();
      const pause = gapSoFar(fm, "pause", at);
      const worked = Math.max(0, elapsed(start, at) - pause - gapSoFar(fm, "away", at));
      updateMeter(worked, at);
      if (paused || away) {
        const since = minutes(fm[paused ? "pause_start" : "away_start"]);
        live.textContent = `${paused ? "Paused" : "Away"} · ${span(elapsed(since, at))}`;
        live.title = `${paused ? "On a pause" : "Away (not tracked as pause)"} since ${clock(since)} — ${span(worked)} worked so far`;
      } else {
        live.textContent = span(worked);
        live.title = `Worked so far, ${pause} min paused — at least ${BREAK_MIN} min break comes off when you depart`;
      }
    };
    tick();
    const timer = window.setInterval(tick, TICK_SECONDS * 1000);
    globalThis.__worktimeTickers[path] = timer;
    dv.component.registerInterval(timer);   // also cleared when the note is closed
  } else {
    chip("is-empty", "—", "No time recorded yet");
    updateMeter(0, nowMin());
  }
  chip("is-out", end == null ? "Out —" : `Out ${clock(end)}`, "Departure");

  const actions = box.createEl("div", { cls: "worktime-row worktime-actions" });
  const action = (cls, label, handler, disabled = false, parent = actions) => {
    const b = parent.createEl("button", { cls: `worktime-btn ${cls}`, text: label });
    b.disabled = disabled;
    b.addEventListener("click", async () => {
      try {
        const before = JSON.stringify(frontmatter());
        await handler();
        // Frontmatter writes asynchronously; redraw as soon as the metadata
        // cache reflects it, giving up after a couple of seconds.
        let tries = 0;
        const poll = window.setInterval(() => {
          if (JSON.stringify(frontmatter()) !== before || ++tries > 10) {
            window.clearInterval(poll);
            draw();
          }
        }, 200);
        dv.component.registerInterval(poll);
      } catch (error) {
        notify(`Work time update failed: ${error.message ?? error}`);
      }
    });
  };
  action("is-in", "Clock In", () => writeClock("clock_in", -5));
  // Pause and Away share the middle slot, so the buttons still line up with the chips.
  const split = actions.createDiv({ cls: "worktime-split" });
  const gapButton = (kind, on, label, onLabel) => {
    action(on ? "is-pause is-resume" : "is-pause", on ? onLabel : label, () => toggleGap(kind),
      !open || (open && (paused || away) && !on), split);
  };
  gapButton("pause", paused, "Pause", "Resume");
  gapButton("away", away, "Away", "Back");
  action("is-out", "Clock out", clockOut);
}

draw();
