/* ─────────────────────────────────────────────────────────────────────────────
   Tiny trusted-content Markdown renderer.
   Only the subset used by content/blogs and content/docs is supported:
   headings, paragraphs, emphasis, inline code, links, images, lists,
   blockquotes, fenced code, tables, rules, and raw HTML passthrough.
   No dependencies; content is authored in this repo and therefore trusted.
   ──────────────────────────────────────────────────────────────────────────── */

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, '&#39;');
}

const CODE_MARK = '\u0000code\u0000';

/** Render inline Markdown (used for paragraphs, taglines, table cells, lists). */
export function renderInline(text) {
  const code = [];
  let out = String(text);

  // Pull code spans out first so their content is never re-processed.
  out = out.replace(/`([^`]+)`/g, (_, span) => {
    code.push(`<code>${escapeHtml(span)}</code>`);
    return `${CODE_MARK}${code.length - 1}\u0000`;
  });

  // Escape stray ampersands, but leave existing entities alone.
  out = out.replace(/&(?!#?\w+;)/g, '&amp;');

  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) =>
    `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" loading="lazy">`
  );
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) =>
    `<a href="${escapeAttr(href)}">${label}</a>`
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  return out.replace(/\u0000code\u0000(\d+)\u0000/g,
    (_, index) => code[Number(index)]);
}

const FENCE_RE = /^```([A-Za-z0-9_-]*)\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}/;

function isTableStart(line, next) {
  return line.includes('|') && next !== undefined && TABLE_SEP_RE.test(next) && next.includes('|');
}

function isBlockStart(line, next) {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    isTableStart(line, next) ||
    /^\s*>/.test(line) ||
    LIST_RE.test(line) ||
    /^\s*</.test(line)
  );
}

function splitCells(row) {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function renderTable(lines, start) {
  const header = splitCells(lines[start]);
  const rows = [];
  let i = start + 2;
  while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
    rows.push(splitCells(lines[i]));
    i += 1;
  }

  const head = header.map((cell) => `<th scope="col">${renderInline(cell)}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`)
    .join('\n');
  return {
    html: `<table class="keys-table">\n<thead><tr>${head}</tr></thead>\n<tbody>\n${body}\n</tbody>\n</table>`,
    next: i,
  };
}

function renderList(lines, start) {
  const ordered = /^\s*\d+\.\s+/.test(lines[start]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const match = lines[i].match(LIST_RE);
    if (!match || (/^\s*\d+\.\s+/.test(lines[i]) !== ordered)) break;
    items.push(`<li>${renderInline(match[3])}</li>`);
    i += 1;
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: `<${tag}>\n${items.join('\n')}\n</${tag}>`, next: i };
}

function renderBlocks(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = line.match(FENCE_RE);
    if (fence) {
      const language = fence[1];
      const code = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1; // closing fence
      const className = language ? ` class="language-${escapeAttr(language)}"` : '';
      out.push(
        `<pre class="code-block"><code${className}>${escapeHtml(code.join('\n'))}</code></pre>`
      );
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      // The pane title is generated separately, so body headings start at h3.
      const level = Math.min(6, Math.max(3, heading[1].length + 1));
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push('<hr>');
      i += 1;
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      const table = renderTable(lines, i);
      out.push(table.html);
      i = table.next;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoted = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote><p>${renderInline(quoted.join(' '))}</p></blockquote>`);
      continue;
    }

    if (LIST_RE.test(line)) {
      const list = renderList(lines, i);
      out.push(list.html);
      i = list.next;
      continue;
    }

    // Raw HTML block: keep authored markup (dl.kv, p.keys, span.todo, …) as-is.
    if (/^\s*</.test(line)) {
      const html = [];
      while (i < lines.length && lines[i].trim()) {
        html.push(lines[i]);
        i += 1;
      }
      out.push(html.join('\n').trim());
      continue;
    }

    // Paragraph: soft line breaks become spaces.
    const paragraph = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
  }

  return out;
}

/** Render a Markdown body to HTML. */
export function renderMarkdown(source) {
  return renderBlocks(source).join('\n');
}
