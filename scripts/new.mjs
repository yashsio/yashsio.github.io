#!/usr/bin/env node
/* ─────────────────────────────────────────────────────────────────────────────
   Scaffold a new blog post or docs page.

     node scripts/new.mjs blogs "Sharp scrolling + monocle"
     node scripts/new.mjs docs "Keyboard"          (aliases: blog / doc)

   Drops a Markdown file into content/<workspace>/ and rebuilds. The build
   script discovers the file automatically and generates its pane + header tab,
   newest first. Only the Markdown file is created.
   ──────────────────────────────────────────────────────────────────────────── */

import { writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function slugify(title) {
  return title
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-') || 'post';
}

function isoDate() {
  return new Date().toISOString().slice(0, 10);
}

function main() {
  const raw = process.argv.slice(2);
  if (!raw.length || !raw.slice(1).join(' ').trim()) {
    throw new Error('usage: node scripts/new.mjs <blogs|docs> "Title"');
  }

  const workspaceArg = raw[0] === 'blog' ? 'blogs' : raw[0] === 'doc' ? 'docs' : raw[0];
  if (workspaceArg !== 'blogs' && workspaceArg !== 'docs') {
    throw new Error(`workspace must be blogs or docs, got "${raw[0]}"`);
  }
  const workspace = workspaceArg;
  const title = raw.slice(1).join(' ').trim();
  const slug = slugify(title);

  const contentDir = join(root, 'content', workspace);
  let mdName = `${slug}.md`;
  let counter = 2;
  while (existsSync(join(contentDir, mdName))) {
    mdName = `${slug}-${counter}.md`;
    counter += 1;
  }
  const mdPath = join(contentDir, mdName);

  const frontmatter = [
    '---',
    `title: ${JSON.stringify(title)}`,
    `date: ${isoDate()}`,
    '---',
    '',
    `Write the ${workspace === 'docs' ? 'documentation' : 'post'} here.`,
    '',
  ].join('\n');

  writeFileSync(mdPath, frontmatter);
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

  console.log(`created content/${workspace}/${mdName}`);
  console.log('pane + header tab generated automatically (newest first).');
}

try {
  main();
} catch (error) {
  console.error(`new.mjs: ${error.message}`);
  process.exit(1);
}
