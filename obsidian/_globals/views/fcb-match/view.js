// FC Bayern match chip: the live match, the last result (for 24 h) or the next
// fixture, from OpenLigaDB (free, no API key).
//   await dv.view("_globals/views/fcb-match", { slot })   // slot: optional element
// Renders from the localStorage cache straight away and refreshes in the
// background, so the note never waits on the network. Offline it shows the
// cached match, or nothing.

const URL = "https://api.openligadb.de/getmatchesbyteam/Bayern/1/2";
const CACHE_KEY = "fcb-match-cache";
const TTL = 60 * 60e3;           // normal refresh
const TTL_MATCHDAY = 5 * 60e3;   // around a kickoff
const FCB_TEAM_ID = 40;
const moment = window.moment;

const slot = input?.slot ?? dv.el("div", "");
const isFcb = (t) => t?.teamId === FCB_TEAM_ID || /Bayern München/i.test(t?.teamName ?? "");
const competition = (m) => ({ bl1: "BL", ucl: "UCL", dfb: "Pokal" }[m.leagueShortcut] ?? (m.leagueShortcut ?? "").toUpperCase());
const kickoff = (m) => new Date(m.matchDateTimeUTC).getTime();
const short = (t) => (isFcb(t) ? "FCB" : t.shortName || t.teamName);

const readCache = () => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; } };
const writeCache = (data) => { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data })); } catch {} };

async function getJson(url) {
  try {
    const { requestUrl } = require("obsidian");
    return (await requestUrl({ url })).json;
  } catch {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
}

const score = (m) => {
  const res = m.matchResults ?? [];
  const r = res.find((x) => x.resultTypeID === 2) ?? res.at(-1);
  if (r) return [r.pointsTeam1, r.pointsTeam2];
  const g = (m.goals ?? []).at(-1);           // live: last goal carries the score
  return g ? [g.scoreTeam1, g.scoreTeam2] : [0, 0];
};

function pick(matches) {
  const now = Date.now();
  const s = [...(matches ?? [])].sort((a, b) => kickoff(a) - kickoff(b));
  const live = s.find((m) => !m.matchIsFinished && kickoff(m) <= now && now - kickoff(m) < 3 * 3600e3);
  const last = s.filter((m) => m.matchIsFinished).at(-1);
  const next = s.find((m) => !m.matchIsFinished && kickoff(m) > now);
  if (live) return { kind: "live", m: live };
  if (last && now - kickoff(last) < 24 * 3600e3) return { kind: "result", m: last };
  if (next) return { kind: "next", m: next };
  if (last) return { kind: "result", m: last };
  return null;
}

function render(matches) {
  slot.empty();
  const p = pick(matches);
  if (!p) return;
  const { kind, m } = p;
  const when = moment(m.matchDateTimeUTC);
  const tip = `${m.leagueName} · ${when.format("ddd D. MMM, HH:mm")}` +
    (m.location?.locationCity ? ` · ${m.location.locationCity}` : "");
  const chip = slot.createDiv({ cls: `fcbm fcbm-${kind}`, attr: { title: tip } });
  chip.createSpan({ cls: "fcbm-dot" });

  if (kind === "next") {
    const home = isFcb(m.team1);
    const opp = home ? m.team2 : m.team1;
    const soon = when.diff(moment(), "days") < 6;
    chip.createSpan({ cls: "fcbm-label", text: home ? "vs" : "@" });
    chip.createSpan({ cls: "fcbm-team", text: short(opp) });
    chip.createSpan({ cls: "fcbm-sep", text: "·" });
    chip.createSpan({ text: when.format(soon ? "ddd HH:mm" : "D. MMM HH:mm") });
  } else {
    const [a, b] = score(m);
    const fcbGoals = isFcb(m.team1) ? a : b, oppGoals = isFcb(m.team1) ? b : a;
    chip.addClass(fcbGoals > oppGoals ? "is-win" : fcbGoals < oppGoals ? "is-loss" : "is-draw");
    if (kind === "live") chip.createSpan({ cls: "fcbm-livetag", text: "Live" });
    chip.createSpan({ cls: "fcbm-team", text: short(m.team1) });
    chip.createSpan({ cls: "fcbm-score", text: `${a} : ${b}` });
    chip.createSpan({ cls: "fcbm-team", text: short(m.team2) });
  }
  chip.createSpan({ cls: "fcbm-comp", text: competition(m) });
}

const cached = readCache();
if (cached?.data) render(cached.data);

const matchday = (cached?.data ?? []).some((m) => Math.abs(kickoff(m) - Date.now()) < 4 * 3600e3);
const stale = !cached || Date.now() - cached.ts > (matchday ? TTL_MATCHDAY : TTL);
if (stale && !globalThis.__fcbMatchFetch) {
  globalThis.__fcbMatchFetch = getJson(URL)
    .then((data) => { if (Array.isArray(data)) { writeCache(data); if (slot.isConnected) render(data); } })
    .catch((e) => console.warn("fcb-match:", e))
    .finally(() => { globalThis.__fcbMatchFetch = null; });
}
