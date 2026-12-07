// Football match chip: the live match, the last result (for 24 h) or the next
// fixture of one team, from OpenLigaDB (free, no API key).
//   await dv.view("_globals/views/football-match", { slot })   // slot: optional element
// The team is configured per vault, not in this repo: <vault>/.obsidian/football-match.json
//   { "team": "<OpenLigaDB team search term>", "teamId": 123, "short": "ABC" }
// `team` goes into the API URL, `teamId` identifies "our" side, `short` is its label.
// Without that file the chip renders nothing. Settings can also be passed as input.
// Renders from the localStorage cache straight away and refreshes in the
// background, so the note never waits on the network. Offline it shows the
// cached match, or nothing.

const CONFIG_FILE = `${app.vault.configDir}/football-match.json`;
const TTL = 60 * 60e3;           // normal refresh
const TTL_MATCHDAY = 5 * 60e3;   // around a kickoff
const moment = window.moment;

async function loadConfig() {
  if (input?.team) return input;
  try { return JSON.parse(await app.vault.adapter.read(CONFIG_FILE)); } catch { return null; }
}
const cfg = await loadConfig();
const slot = input?.slot ?? dv.el("div", "");
if (!cfg?.team) return;

const URL = `https://api.openligadb.de/getmatchesbyteam/${encodeURIComponent(cfg.team)}/1/2`;
const CACHE_KEY = `football-match-cache:${cfg.team}`;
const isOurs = (t) => (cfg.teamId != null && t?.teamId === cfg.teamId) ||
  (cfg.teamId == null && (t?.teamName ?? "").toLowerCase().includes(cfg.team.toLowerCase()));
const competition = (m) => ({ bl1: "BL", ucl: "UCL", dfb: "Pokal" }[m.leagueShortcut] ?? (m.leagueShortcut ?? "").toUpperCase());
const kickoff = (m) => new Date(m.matchDateTimeUTC).getTime();
const short = (t) => (isOurs(t) && cfg.short ? cfg.short : t.shortName || t.teamName);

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
  const chip = slot.createDiv({ cls: `fm fm-${kind}`, attr: { title: tip } });
  chip.createSpan({ cls: "fm-dot" });

  if (kind === "next") {
    const home = isOurs(m.team1);
    const opp = home ? m.team2 : m.team1;
    const soon = when.diff(moment(), "days") < 6;
    chip.createSpan({ cls: "fm-label", text: home ? "vs" : "@" });
    chip.createSpan({ cls: "fm-team", text: short(opp) });
    chip.createSpan({ cls: "fm-sep", text: "·" });
    chip.createSpan({ text: when.format(soon ? "ddd HH:mm" : "D. MMM HH:mm") });
  } else {
    const [a, b] = score(m);
    const ourGoals = isOurs(m.team1) ? a : b, oppGoals = isOurs(m.team1) ? b : a;
    chip.addClass(ourGoals > oppGoals ? "is-win" : ourGoals < oppGoals ? "is-loss" : "is-draw");
    if (kind === "live") chip.createSpan({ cls: "fm-livetag", text: "Live" });
    chip.createSpan({ cls: "fm-team", text: short(m.team1) });
    chip.createSpan({ cls: "fm-score", text: `${a} : ${b}` });
    chip.createSpan({ cls: "fm-team", text: short(m.team2) });
  }
  chip.createSpan({ cls: "fm-comp", text: competition(m) });
}

const cached = readCache();
if (cached?.data) render(cached.data);

const matchday = (cached?.data ?? []).some((m) => Math.abs(kickoff(m) - Date.now()) < 4 * 3600e3);
const stale = !cached || Date.now() - cached.ts > (matchday ? TTL_MATCHDAY : TTL);
if (stale && !globalThis.__footballMatchFetch) {
  globalThis.__footballMatchFetch = getJson(URL)
    .then((data) => { if (Array.isArray(data)) { writeCache(data); if (slot.isConnected) render(data); } })
    .catch((e) => console.warn("football-match:", e))
    .finally(() => { globalThis.__footballMatchFetch = null; });
}
