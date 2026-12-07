/*
 * Ticket Links: renders issue keys (e.g. ABC-123) as links to an issue tracker.
 * The note text is never changed. Rules (prefixes + URL template) live in the
 * vault's plugin data.json, so no tracker URL is part of this source.
 * No build step: Obsidian provides obsidian and @codemirror/* at runtime.
 */
const { Plugin, PluginSettingTab, Setting, editorLivePreviewField } = require("obsidian");
const { ViewPlugin, Decoration, EditorView } = require("@codemirror/view");
const { RangeSetBuilder, Prec } = require("@codemirror/state");
let syntaxTree = null;
try { ({ syntaxTree } = require("@codemirror/language")); } catch (_) { /* optional */ }

const DEFAULTS = { rules: [] }; // { prefixes: "ABC, XY", url: "https://example.com/browse/{key}" }
const SKIP_NODE = /code|link|url|formatting-link|hmd-codeblock|hmd-frontmatter|math/i;
const SKIP_SELECTOR = "a, code, pre, .ticket-link";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Compile rules into one matcher: { regex, urlFor(key) } or null when unconfigured. */
function compile(rules) {
  const byPrefix = new Map();
  for (const r of rules || []) {
    if (!r || !r.url || !r.url.includes("{key}")) continue;
    for (const p of String(r.prefixes || "").split(/[\s,]+/)) {
      if (p && !byPrefix.has(p)) byPrefix.set(p, r.url);
    }
  }
  if (!byPrefix.size) return null;
  const alt = [...byPrefix.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join("|");
  return {
    regex: new RegExp(`(?<![\\w-])(?:${alt})-\\d+(?![\\w-])`, "g"),
    urlFor(key) {
      const tpl = byPrefix.get(key.slice(0, key.lastIndexOf("-")));
      return tpl ? tpl.split("{key}").join(encodeURIComponent(key)) : null;
    },
  };
}

function openUrl(url) {
  window.open(url, "_blank", "noopener");
}

// ------------------------------------------------------------- reading view
function linkifyElement(el, matcher) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.parentElement && node.parentElement.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
      matcher.regex.lastIndex = 0;
      return matcher.regex.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  for (const node of nodes) {
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    matcher.regex.lastIndex = 0;
    for (let m; (m = matcher.regex.exec(text)); ) {
      const url = matcher.urlFor(m[0]);
      if (!url) continue;
      frag.append(text.slice(last, m.index));
      const a = document.createElement("a");
      a.className = "ticket-link";
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = m[0];
      frag.append(a);
      last = m.index + m[0].length;
    }
    if (last === 0) continue;
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

// ------------------------------------------------------------- editor (Live Preview / source)
function editorExtension(plugin) {
  function build(view) {
    const builder = new RangeSetBuilder();
    const matcher = plugin.matcher;
    if (!matcher) return builder.finish();
    const tree = syntaxTree ? syntaxTree(view.state) : null;
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.sliceDoc(from, to);
      matcher.regex.lastIndex = 0;
      for (let m; (m = matcher.regex.exec(text)); ) {
        const start = from + m.index;
        const end = start + m[0].length;
        if (tree) {
          const name = tree.resolveInner(start, 1).name;
          if (SKIP_NODE.test(name)) continue;
        }
        const url = matcher.urlFor(m[0]);
        if (!url) continue;
        builder.add(start, end, Decoration.mark({
          class: "ticket-link",
          attributes: { "data-ticket-href": url, title: url },
        }));
      }
    }
    return builder.finish();
  }

  const decorations = ViewPlugin.fromClass(class {
    constructor(view) { this.version = plugin.version; this.decorations = build(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged || this.version !== plugin.version) {
        this.version = plugin.version;
        this.decorations = build(u.view);
      }
    }
  }, { decorations: (v) => v.decorations });

  const clicks = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) return false;
      const el = event.target instanceof Element && event.target.closest(".ticket-link[data-ticket-href]");
      if (!el) return false;
      // Live Preview: a plain click opens, like a rendered link. Source mode: Cmd/Ctrl-click.
      const livePreview = editorLivePreviewField ? view.state.field(editorLivePreviewField, false)
        : !!view.dom.closest(".is-live-preview");
      if (!livePreview && !(event.metaKey || event.ctrlKey)) return false;
      event.preventDefault();
      openUrl(el.getAttribute("data-ticket-href"));
      return true;
    },
  });

  return [decorations, Prec.highest(clicks)];
}

// ------------------------------------------------------------- plugin
module.exports = class TicketLinksPlugin extends Plugin {
  async onload() {
    this.version = 0;
    await this.loadSettings();
    this.registerMarkdownPostProcessor((el) => { if (this.matcher) linkifyElement(el, this.matcher); });
    this.registerEditorExtension(editorExtension(this));
    this.addSettingTab(new TicketLinksSettingTab(this.app, this));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.recompile();
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.recompile();
    this.app.workspace.updateOptions();
  }

  recompile() {
    this.matcher = compile(this.settings.rules);
    this.version++;
  }
};

class TicketLinksSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl } = this;
    const rules = this.plugin.settings.rules;
    containerEl.empty();
    containerEl.createEl("p", {
      text: "Each rule maps project prefixes (comma separated, case sensitive) to a URL template. " +
        "{key} is replaced by the full key, e.g. ABC-123. Reopen notes in reading view to refresh them.",
    });

    rules.forEach((rule, i) => {
      new Setting(containerEl)
        .setName(`Rule ${i + 1}`)
        .addText((t) => t.setPlaceholder("ABC, XY").setValue(rule.prefixes || "")
          .onChange(async (v) => { rule.prefixes = v; await this.plugin.saveSettings(); }))
        .addText((t) => {
          t.setPlaceholder("https://example.com/browse/{key}").setValue(rule.url || "")
            .onChange(async (v) => { rule.url = v.trim(); await this.plugin.saveSettings(); });
          t.inputEl.style.width = "24em";
        })
        .addExtraButton((b) => b.setIcon("trash").setTooltip("Remove rule")
          .onClick(async () => { rules.splice(i, 1); await this.plugin.saveSettings(); this.display(); }));
    });

    new Setting(containerEl).addButton((b) => b.setButtonText("Add rule").setCta()
      .onClick(async () => { rules.push({ prefixes: "", url: "" }); await this.plugin.saveSettings(); this.display(); }));
  }
}
