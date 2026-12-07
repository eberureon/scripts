// Shared git / Bitbucket access for dev-activity (one day) and week-overview (a week).
// Renders nothing. Loading it with dv.view() installs globalThis.devGit:
//   devGit.available                     false outside the desktop app
//   devGit.commits(fromKey, toKey)       your commits in [fromKey, toKey) across
//                                        all local repos -> { ts, list, repoCount }
//                                        list: { repo, repoName, hash, date, time, subject }, newest first
//   devGit.forget(fromKey, toKey)        drop cached commits for that range (refresh)
//   devGit.bb.authored({ states, since, until })
//                                        your Bitbucket PRs updated since `since` (YYYY-MM-DD)
//   devGit.bb.toReview({ states, since, until })
//                                        PRs where you are a reviewer (default: open ones),
//                                        updated since `since` when given
//                                        both -> { list } or { error: "no-token" | "auth" | "network" }
//                                        list: { title, url, repo, state, created, updated }, newest update first
//   devGit.bb.forget()                   drop cached pull requests (refresh)
// Read-only: runs `git` and `security` directly (argument arrays, no shell) and
// only GETs from the Bitbucket API. Results are cached in memory: ranges that
// ended before today for the session, anything including today for 10 min -
// Dataview re-renders hit the cache, not git or the network.
// Redefined on every load so edits here take effect without a restart; the
// caches live on globalThis and survive that.
//
// Bitbucket setup (once):
//   1. id.atlassian.com -> Security -> API tokens -> "Create API token with scopes",
//      app Bitbucket, scopes read:user:bitbucket + read:pullrequest:bitbucket
//      (+ read:repository:bitbucket if asked).
//   2. security add-generic-password -a <your atlassian email> -s obsidian-bitbucket -w
//      (prompts for the token). The token stays in the Keychain, never in the vault.
// Workspaces aren't configured: they're read from the bitbucket.org remotes of the
// local repos under REPO_ROOTS.

const REPO_ROOTS = ["~/Documents/workspace"];   // scanned for git repos
const DEPTH = 3;                                // how deep below a root to look
const CACHE_MS = 10 * 60e3;
const BB_API = "https://api.bitbucket.org/2.0";
const KEYCHAIN_SERVICE = "obsidian-bitbucket";
const REVIEW_REPO_DAYS = 30;                    // repos active this recently are searched for reviews
const SKIP = new Set(["node_modules", "target", "build", "dist", "vendor", "Library"]);

const node = (() => {
  try { return { cp: require("child_process"), fs: require("fs"), path: require("path"), os: require("os") }; }
  catch { return null; }
})();
const moment = window.moment;

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  const env = { ...process.env, PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` };
  node.cp.execFile(cmd, args, { timeout: 15000, maxBuffer: 8e6, env, ...opts },
    (err, out) => resolve({ ok: !err, out: String(out ?? "") }));
});

const findRepos = () => {
  const { fs, path, os } = node;
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === ".git")) { found.push(dir); return; }
    if (depth >= DEPTH) return;
    for (const e of entries)
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)) walk(path.join(dir, e.name), depth + 1);
  };
  for (const root of REPO_ROOTS) walk(root.replace(/^~(?=\/|$)/, os.homedir()), 0);
  return found;
};

const repos = () => (globalThis.__devRepos && Date.now() - globalThis.__devRepos.ts < CACHE_MS)
  ? globalThis.__devRepos.list
  : (globalThis.__devRepos = { ts: Date.now(), list: findRepos() }).list;

// each repo's own user.email (work and private identities): read from
// .git/config without spawning git, falling back to the global one
const emailOf = (repo, globalEmail) => {
  try {
    const cfg = node.fs.readFileSync(node.path.join(repo, ".git", "config"), "utf8");
    const user = cfg.match(/\[user\]([^[]*)/i)?.[1] ?? "";
    return user.match(/^\s*email\s*=\s*(.+?)\s*$/im)?.[1] ?? globalEmail;
  } catch { return globalEmail; }
};

const includesToday = (toKey) => toKey > moment().format("YYYY-MM-DD");
const cache = () => (globalThis.__devCommits ??= {});

// Two views asking for the same range at once share one scan.
const inflight = (globalThis.__devCommitsInflight ??= {});
function commits(fromKey, toKey) {
  const k = `${fromKey}..${toKey}`;
  const hit = cache()[k];
  if (hit && (!includesToday(toKey) || Date.now() - hit.ts < CACHE_MS)) return Promise.resolve(hit);
  return (inflight[k] ??= scan(fromKey, toKey).finally(() => delete inflight[k]));
}

async function scan(fromKey, toKey) {
  const k = `${fromKey}..${toKey}`;

  const all = repos();
  // Skip repos with no git activity since the range began: a commit always
  // touches .git/logs/HEAD (fetches touch FETCH_HEAD), so an older mtime means
  // nothing to find - a stat instead of a process. Most repos drop out here.
  const since = moment(fromKey, "YYYY-MM-DD").valueOf();
  const touched = (repo) => ["logs/HEAD", "FETCH_HEAD"].some((f) => {
    try { return node.fs.statSync(node.path.join(repo, ".git", f)).mtimeMs >= since; } catch { return false; }
  });
  const globalEmail = (globalThis.__devGlobalEmail ??= (await run("git", ["config", "--global", "user.email"])).out.trim());
  const list = [];
  const queue = all.filter(touched);
  const worker = async () => {
    while (queue.length) {
      const repo = queue.shift();
      const email = emailOf(repo, globalEmail);
      if (!email) continue;
      const { out } = await run("git", ["log", "--all", "--no-merges", `--author=${email}`,
        `--since=${fromKey} 00:00`, `--until=${toKey} 00:00`, "--date=format:%Y-%m-%d %H:%M",
        "--pretty=format:%h%x09%ad%x09%s"], { cwd: repo });
      for (const l of out.split("\n").filter(Boolean)) {
        const [hash, stamp, ...subject] = l.split("\t");
        const [date, time] = stamp.split(" ");
        list.push({ repo, repoName: node.path.basename(repo), hash, date, time, subject: subject.join("\t") });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  list.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  return (cache()[k] = { ts: Date.now(), list, repoCount: all.length });
}

// ---- Bitbucket ------------------------------------------------------------------------
// Credentials from the Keychain, kept in memory for the session only.
async function credentials() {
  if (globalThis.__bbCreds) return globalThis.__bbCreds;
  const [token, item] = await Promise.all([
    run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"]),
    run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE]),
  ]);
  const user = item.out.match(/"acct"<blob>="([^"]*)"/)?.[1];
  if (!token.ok || !token.out.trim() || !user) return null;
  return (globalThis.__bbCreds = { user, token: token.out.trim() });
}

const requestUrl = (() => { try { return require("obsidian").requestUrl; } catch { return null; } })();
class BbError extends Error { constructor(kind) { super(kind); this.kind = kind; } }

async function get(url) {
  const creds = await credentials();
  if (!creds) throw new BbError("no-token");
  const headers = { Authorization: `Basic ${btoa(`${creds.user}:${creds.token}`)}`, Accept: "application/json" };
  let status, json;
  try {
    if (requestUrl) {
      const r = await requestUrl({ url, headers, throw: false });
      status = r.status; json = status < 400 ? r.json : null;
    } else {
      const r = await fetch(url, { headers });
      status = r.status; json = status < 400 ? await r.json() : null;
    }
  } catch { throw new BbError("network"); }
  if (status === 401 || status === 403) { globalThis.__bbCreds = null; throw new BbError("auth"); }
  if (status === 404) return null;
  if (status >= 400) throw new BbError("network");
  return json;
}

// follow `next` links; `more(page)` decides whether to keep going
async function pages(url, more = () => true, max = 10) {
  const values = [];
  for (let i = 0; url && i < max; i++) {
    const page = await get(url);
    if (!page) break;
    values.push(...(page.values ?? []));
    if (!more(page)) break;
    url = page.next;
  }
  return values;
}

const me = async () => (globalThis.__bbMe ??= await get(`${BB_API}/user`));

const pr = (p) => ({
  title: p.title ?? "",
  url: p.links?.html?.href ?? "",
  repo: p.destination?.repository?.name ?? p.destination?.repository?.full_name ?? "",
  state: String(p.state ?? "").toLowerCase(),
  created: p.created_on,
  updated: p.updated_on,
});

const bbCache = () => (globalThis.__bbCache ??= {});
// cached + deduped; errors come back as { error } and are not cached
function cached(k, ttlForever, load) {
  const c = bbCache();
  const hit = c[k];
  if (hit?.data && (ttlForever || Date.now() - hit.ts < CACHE_MS)) return Promise.resolve(hit.data);
  if (hit?.pending) return hit.pending;
  const pending = load()
    .then((list) => { c[k] = { ts: Date.now(), data: { list } }; return c[k].data; })
    .catch((e) => { delete c[k]; if (!(e instanceof BbError)) console.error("dev-git:", e); return { error: e.kind ?? "network" }; });
  c[k] = { pending };
  return pending;
}

// { ws, slug } of a repo whose origin points at bitbucket.org, else null
const bbRemote = (repo) => {
  try {
    const cfg = node.fs.readFileSync(node.path.join(repo, ".git", "config"), "utf8");
    const m = cfg.match(/bitbucket\.org[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\s*$/im);
    return m ? { ws: m[1].toLowerCase(), slug: m[2].toLowerCase() } : null;
  } catch { return null; }
};

// every Bitbucket workspace that has a local clone
const workspaces = () => [...new Set(repos().map(bbRemote).filter(Boolean).map((r) => r.ws))];

function authored({ states = ["OPEN"], since = null, until = null } = {}) {
  const k = `authored|${states.join(",")}|${since}|${until}`;
  const past = !!until && until <= moment().format("YYYY-MM-DD");
  return cached(k, past, async () => {
    const user = await me();
    if (!user?.uuid) throw new BbError("auth");
    const qs = states.map((st) => `state=${st}`).join("&");
    // newest update first: stop paging once a page reaches back past `since`
    const sinceMs = since ? moment(since, "YYYY-MM-DD").valueOf() : null;
    const values = (await Promise.all(workspaces().map((ws) => pages(
      `${BB_API}/workspaces/${encodeURIComponent(ws)}/pullrequests/${encodeURIComponent(user.uuid)}?${qs}&sort=-updated_on&pagelen=50`,
      (page) => !sinceMs || (page.values ?? []).every((p) => moment(p.updated_on).valueOf() >= sinceMs),
    )))).flat();
    return values.map(pr)
      .filter((p) => !sinceMs || moment(p.updated).valueOf() >= sinceMs)
      .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  });
}

// "workspace/slug" of local Bitbucket repos with git activity in the last
// REVIEW_REPO_DAYS (or since `sinceMs`, when that reaches further back)
const recentSlugs = (sinceMs = null) => {
  const since = Math.min(Date.now() - REVIEW_REPO_DAYS * 864e5, sinceMs ?? Infinity);
  const slugs = new Set();
  for (const repo of repos()) {
    const active = ["logs/HEAD", "FETCH_HEAD"].some((f) => {
      try { return node.fs.statSync(node.path.join(repo, ".git", f)).mtimeMs >= since; } catch { return false; }
    });
    if (!active) continue;
    const r = bbRemote(repo);
    if (r) slugs.add(`${encodeURIComponent(r.ws)}/${encodeURIComponent(r.slug)}`);
  }
  return [...slugs];
};

// Bitbucket has no workspace-wide reviewer search, so ask each recently active repo.
function toReview({ states = ["OPEN"], since = null, until = null } = {}) {
  const k = `review|${states.join(",")}|${since}|${until}`;
  const past = !!until && until <= moment().format("YYYY-MM-DD");
  return cached(k, past, async () => {
    const user = await me();
    if (!user?.uuid) throw new BbError("auth");
    const sinceMs = since ? moment(since, "YYYY-MM-DD").valueOf() : null;
    const clauses = [
      `reviewers.uuid="${user.uuid}"`,
      `(${states.map((st) => `state="${st}"`).join(" OR ")})`,
      ...(sinceMs ? [`updated_on >= ${moment(sinceMs).format()}`] : []),
    ];
    const q = encodeURIComponent(clauses.join(" AND "));
    const queue = recentSlugs(sinceMs);
    const found = [];
    const worker = async () => {
      while (queue.length) {
        const slug = queue.shift();
        found.push(...await pages(`${BB_API}/repositories/${slug}/pullrequests?q=${q}&pagelen=50`, () => true, 2));
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return found.map(pr).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  });
}

globalThis.devGit = {
  available: !!node,
  commits,
  forget: (fromKey, toKey) => { delete cache()[`${fromKey}..${toKey}`]; },
  bb: { authored, toReview, forget: () => { globalThis.__bbCache = {}; } },
  REPO_ROOTS,
};
