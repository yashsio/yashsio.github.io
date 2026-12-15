#!/usr/bin/env node
/* ─────────────────────────────────────────────────────────────────────────────
   Build-time Markdown content renderer.

   Drop a `.md` file into content/blogs/ or content/docs/ and this script will
   generate its pane + header tab automatically. Nothing needs to be edited in
   index.html.

   Ordering is newest first:
     1. optional `date:` frontmatter (YYYY-MM-DD or any Date.parse-able value)
     2. a `YYYY-MM-DD-` filename prefix
     3. the file's latest git commit time (when this is a git checkout)
     4. the file's mtime
     5. filename, descending (so `05-x.md` sorts above `04-y.md`)

   A file named index.md / README.md (or one whose marker is `blogs` / `docs`)
   is pinned as the workspace's first pane.

   Frontmatter is optional. Minimal file:

     # My post title

     Body…

   Optional frontmatter:

     ---
     title: My post title    # else first `# heading`, else filename
     date: 2026-12-12        # controls newest-first ordering
     status: dummy           # shows the [DUMMY] badge
     tagline: "· linux · niri"
     tags: [linux, niri]
     tags_position: top      # top | bottom | before-keys
     marker: my-post         # else derived from filename
     nav: my post            # shorter header-tab label
     ---

   Usage:
     node scripts/build.mjs            rewrite generated regions in index.html
     node scripts/build.mjs --check    verify index.html is current (CI)
     node scripts/build.mjs --out DIR  write a deployable static site to DIR
     node scripts/build.mjs --watch    rebuild whenever content changes
   ──────────────────────────────────────────────────────────────────────────── */

import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  cpSync,
  watch,
  statSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { renderMarkdown, renderInline, escapeHtml } from './markdown.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIRS = ['blogs', 'docs'];

/* ── Frontmatter ───────────────────────────────────────────────────────────── */

function parseScalar(value) {
  const trimmed = String(value).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(value) {
  const inner = value.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  return inner.split(',').map(parseScalar);
}

function parseFrontmatter(source, file) {
  const normalized = source.replace(/\r\n?/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---[ \t]*\n?/);

  // Frontmatter is optional: a plain Markdown file is enough.
  if (!match) return { meta: {}, body: normalized };

  const meta = {};
  let listKey = null;

  for (const rawLine of match[1].split('\n')) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;

    const listItem = rawLine.match(/^\s+-\s+(.*)$/);
    if (listItem) {
      if (!listKey) throw new Error(`${file}: list item outside a list: ${rawLine}`);
      meta[listKey].push(parseScalar(listItem[1]));
      continue;
    }

    const kv = rawLine.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
    if (!kv) throw new Error(`${file}: cannot parse frontmatter line: ${rawLine}`);

    const [, key, value] = kv;
    if (value === '') {
      meta[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = parseInlineArray(value);
      listKey = null;
    } else {
      meta[key] = parseScalar(value);
      listKey = null;
    }
  }

  return { meta, body: normalized.slice(match[0].length) };
}

/* ── Naming + ordering ─────────────────────────────────────────────────────── */

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function prettifySlug(slug) {
  return slug.replace(/[-_]+/g, ' ').trim() || 'untitled';
}

// Strip a date/number prefix and the extension: `02-scrolling.md` → `scrolling`,
// `2026-12-12-launch.md` → `launch`.
function filenameSlug(name) {
  return (
    slugify(
      name
        .replace(/\.(md|markdown)$/i, '')
        .replace(/^\d{4}-\d{2}-\d{2}[\s._-]*/, '')
        .replace(/^\d+[\s._-]+/, ''),
    ) || 'untitled'
  );
}

function filenameDate(name) {
  const match = name.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return 0;
  const parsed = Date.parse(match[1]);
  return Number.isFinite(parsed) ? parsed : 0;
}

function takeFirstHeading(body) {
  const lines = body.split('\n');
  const index = lines.findIndex((line) => line.trim());
  if (index < 0) return { title: '', body };

  const match = lines[index].match(/^#\s+(.+?)\s*$/);
  if (!match) return { title: '', body };

  lines.splice(index, 1);
  return { title: match[1].trim(), body: lines.join('\n').replace(/^\n/, '') };
}

function gitTimestamp(relPath) {
  try {
    const output = execFileSync(
      'git',
      ['log', '-1', '--format=%ct', '--', relPath],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (/^\d+$/.test(output)) return Number(output) * 1000;
  } catch (_) {
    // Not a git checkout, or git is unavailable: fall through to mtime.
  }
  return 0;
}

function contentTimestamp(meta, relPath, name) {
  if (meta.date) {
    const parsed = Date.parse(meta.date);
    if (Number.isFinite(parsed)) return parsed;
  }

  const datedName = filenameDate(name);
  if (datedName > 0) return datedName;

  const committed = gitTimestamp(relPath);
  if (committed > 0) return committed;

  try {
    return statSync(join(root, relPath)).mtimeMs;
  } catch (_) {
    return 0;
  }
}

function readWorkspace(dir) {
  const fullDir = join(root, 'content', dir);
  const files = readdirSync(fullDir)
    .filter((name) => /\.(md|markdown)$/i.test(name))
    .sort();

  const entries = files.map((name) => {
    const rel = `content/${dir}/${name}`;
    const source = readFileSync(join(fullDir, name), 'utf8');
    const parsed = parseFrontmatter(source, rel);
    const meta = parsed.meta;

    const fileSlug = filenameSlug(name);
    const isIndexFile = /^(index|readme)$/i.test(fileSlug);
    const marker = String(
      meta.marker || (isIndexFile ? dir : `${dir === 'blogs' ? 'blog' : 'docs'}-${fileSlug}`),
    );

    if (!/^[a-z0-9-]+$/.test(marker)) {
      throw new Error(`${rel}: invalid marker "${marker}"`);
    }

    let body = parsed.body;
    let title = String(meta.title || '').trim();
    if (!title) {
      const heading = takeFirstHeading(body);
      title = heading.title;
      body = heading.body;
    }
    if (!title) title = prettifySlug(fileSlug);

    const pinned = isIndexFile || marker === dir || String(meta.pinned).toLowerCase() === 'true';

    return {
      dir,
      name,
      rel,
      marker,
      title,
      body,
      meta,
      slug: fileSlug,
      pinned,
      timestamp: contentTimestamp(meta, rel, name),
    };
  });

  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.marker)) {
      throw new Error(`${entry.rel}: duplicate marker "${entry.marker}"`);
    }
    seen.add(entry.marker);
  }

  // Index/overview first; then newest first. Filename descending is the final
  // tie-break so numbered files stay deterministic even without dates.
  entries.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    return b.name.localeCompare(a.name, 'en');
  });

  return entries;
}

/* ── Pane + tab rendering ──────────────────────────────────────────────────── */

function tagsList(tags) {
  if (!tags.length) return '';
  return `<ul class="tags">${tags.map((tag) => `<li>${escapeHtml(tag)}</li>`).join('')}</ul>`;
}

function renderPane(entry, column) {
  const { meta, body, marker, title, name, dir } = entry;
  const tags = Array.isArray(meta.tags) ? meta.tags : [];
  const out = [];

  const taglineParts = [];
  if (meta.status === 'dummy') taglineParts.push('<span class="todo">[DUMMY]</span>');
  if (meta.tagline) taglineParts.push(renderInline(meta.tagline));
  if (taglineParts.length) out.push(`<p class="tagline">${taglineParts.join(' ')}</p>`);

  out.push(`<h2 id="${marker}-title">${escapeHtml(title)}</h2>`);

  const tagsHtml = tagsList(tags);
  const tagsPosition = meta.tags_position || 'bottom';
  if (tagsHtml && tagsPosition === 'top') out.push(tagsHtml);

  let renderedBody = renderMarkdown(body).trim();
  let tagsPlaced = tagsPosition === 'top';

  if (tagsHtml && tagsPosition === 'before-keys') {
    const keysMatch = renderedBody.match(/(<p class="keys">[\s\S]*<\/p>)$/);
    if (keysMatch && keysMatch.index !== undefined) {
      renderedBody =
        renderedBody.slice(0, keysMatch.index).trimEnd() +
        '\n' + tagsHtml +
        '\n' + keysMatch[1];
      tagsPlaced = true;
    }
  }

  if (renderedBody) out.push(renderedBody);
  if (tagsHtml && !tagsPlaced) out.push(tagsHtml);

  const paneTag = dir === 'docs' ? 'section' : 'article';
  const statusLabel =
    meta.status === 'dummy' ? '[DUMMY]' : meta.date ? escapeHtml(meta.date) : 'md';
  const ariaLabel = escapeHtml(`${title} scrollable content`);

  return [
    `<${paneTag} class="pane" id="${marker}" tabindex="-1" aria-labelledby="${marker}-title">`,
    `<div class="pane-bar"><span><span class="pane-id">[${column}]</span> ${escapeHtml(`${dir}/${name}`)}</span><span class="dim">${statusLabel}</span></div>`,
    `<div class="pane-body" tabindex="0" role="region" aria-label="${ariaLabel}">`,
    ...out,
    `</div>`,
    `</${paneTag}>`,
  ].join('\n');
}

function renderWorkspace(dir, entries) {
  return entries.map((entry, index) => renderPane(entry, index + 1)).join('\n\n');
}

function navLabel(entry) {
  if (entry.meta.nav) return String(entry.meta.nav);
  if (entry.pinned && /^(index|readme)$/i.test(entry.slug)) return 'index';
  return entry.slug;
}

function renderNav(dir, entries) {
  return entries
    .map(
      (entry, index) =>
        `<a href="#${entry.marker}" data-column="${index + 1}">${index + 1} ${escapeHtml(navLabel(entry))}</a>`,
    )
    .join('\n');
}

/* ── Inject generated regions into index.html ──────────────────────────────── */

function replaceRegion(html, name, indent, content) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `([ \\t]*)<!-- ${escaped}:start -->[\\s\\S]*?<!-- ${escaped}:end -->`,
  );
  if (!re.test(html)) throw new Error(`index.html is missing the ${name} region`);
  return html.replace(re, `${indent}<!-- ${name}:start -->\n${content}\n${indent}<!-- ${name}:end -->`);
}

function inject(html, byDir) {
  let out = html;

  for (const dir of CONTENT_DIRS) {
    const entries = byDir.get(dir);

    out = replaceRegion(out, `content-nav:${dir}`, '        ', renderNav(dir, entries));
    // Keep pane markup at column 0: indentation inside <pre><code> is content.
    out = replaceRegion(out, `content-workspace:${dir}`, '    ', renderWorkspace(dir, entries));
  }

  return out;
}

/* ── Deployable output ─────────────────────────────────────────────────────── */

const STATIC_FILES = ['resume.html', 'styles.css', 'script.js', 'favicon.svg'];

function copySite(outDir, indexHtml) {
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), indexHtml);
  for (const file of STATIC_FILES) cpSync(join(root, file), join(out, file));
  cpSync(join(root, 'fonts'), join(out, 'fonts'), { recursive: true });
  writeFileSync(join(out, '.nojekyll'), '');
  return out;
}

/* ── CLI ───────────────────────────────────────────────────────────────────── */

function collectAll() {
  const byDir = new Map();
  for (const dir of CONTENT_DIRS) byDir.set(dir, readWorkspace(dir));
  return byDir;
}

function renderInPlace() {
  const indexPath = join(root, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const rendered = inject(source, collectAll());
  if (rendered !== source) writeFileSync(indexPath, rendered);
  return rendered;
}

function runWatch() {
  const rebuild = (label) => {
    try {
      renderInPlace();
      console.log(`re-rendered (${label})`);
    } catch (error) {
      console.error(`re-render failed: ${error.message}`);
    }
  };

  rebuild('startup');

  let timer = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => rebuild('content change'), 100);
  };

  for (const dir of CONTENT_DIRS) {
    watch(join(root, 'content', dir), { recursive: true }, schedule);
  }
  console.log(`watching ${CONTENT_DIRS.map((d) => `content/${d}`).join(' + ')} …`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--watch')) {
    runWatch();
    return;
  }

  const check = args.includes('--check');
  const outFlag = args.indexOf('--out');
  const outDir = outFlag >= 0 ? args[outFlag + 1] : null;
  if (outFlag >= 0 && !outDir) throw new Error('--out needs a directory');

  if (!check && !outDir) {
    const byDir = collectAll();
    const count = [...byDir.values()].reduce((sum, list) => sum + list.length, 0);
    renderInPlace();
    console.log(`rendered ${count} markdown panes into index.html`);
    return;
  }

  const indexPath = join(root, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const byDir = collectAll();
  const rendered = inject(source, byDir);
  const paneCount = [...byDir.values()].reduce((sum, list) => sum + list.length, 0);

  if (check) {
    if (rendered !== source) {
      throw new Error(
        'index.html content is stale — run `node scripts/build.mjs` and commit the result',
      );
    }
    console.log(`markdown content check ok (${paneCount} panes)`);
    return;
  }

  // --out DIR
  const out = copySite(outDir, rendered);
  console.log(`wrote static site to ${out} (${paneCount} panes)`);
}

try {
  main();
} catch (error) {
  console.error(`build.mjs: ${error.message}`);
  process.exit(1);
}
