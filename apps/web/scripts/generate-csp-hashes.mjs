import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const appOutputDirectory = join(process.cwd(), '.next', 'server', 'app');
const manifestPath = join(process.cwd(), '.next', 'server', 'csp-hashes.json');
const checkOnly = process.argv.includes('--check');

function cspHash(value) {
  const digest = createHash('sha256').update(value, 'utf8').digest('base64');
  return `'sha256-${digest}'`;
}

function decodeHtmlAttribute(value) {
  const namedEntities = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    quot: '"',
  };

  return value.replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (entity, reference) => {
    if (reference.startsWith('#x')) {
      return String.fromCodePoint(Number.parseInt(reference.slice(2), 16));
    }
    if (reference.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(reference.slice(1), 10));
    }
    return namedEntities[reference.toLowerCase()] ?? entity;
  });
}

async function listHtmlFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listHtmlFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(fullPath);
    }
  }
  return files;
}

async function collectManifest() {
  const htmlFiles = await listHtmlFiles(appOutputDirectory);
  if (htmlFiles.length === 0) {
    throw new Error(`No prerendered HTML files found in ${appOutputDirectory}.`);
  }

  const scriptHashes = new Set();
  const styleElementHashes = new Set();
  const styleAttributeHashes = new Set();
  let inlineScriptBodies = 0;
  let styleElements = 0;
  let styleAttributes = 0;

  for (const file of htmlFiles) {
    const html = await readFile(file, 'utf8');

    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if (/\bsrc\s*=/.test(match[1]) || !match[2].trim()) continue;
      inlineScriptBodies += 1;
      scriptHashes.add(cspHash(match[2]));
    }

    for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
      if (!match[1].trim()) continue;
      styleElements += 1;
      styleElementHashes.add(cspHash(match[1]));
    }

    for (const match of html.matchAll(/\sstyle=["']([^"']*)["']/gi)) {
      styleAttributes += 1;
      styleAttributeHashes.add(cspHash(decodeHtmlAttribute(match[1])));
    }
  }

  if (scriptHashes.size === 0) {
    throw new Error('No inline script hashes were generated; refusing to write an empty CSP manifest.');
  }

  return {
    version: 1,
    scriptHashes: [...scriptHashes].sort(),
    styleElementHashes: [...styleElementHashes].sort(),
    styleAttributeHashes: [...styleAttributeHashes].sort(),
    counts: {
      htmlFiles: htmlFiles.length,
      inlineScriptBodies,
      uniqueScriptHashes: scriptHashes.size,
      styleElements,
      uniqueStyleElementHashes: styleElementHashes.size,
      styleAttributes,
      uniqueStyleAttributeHashes: styleAttributeHashes.size,
    },
  };
}

const generated = await collectManifest();
const serialized = `${JSON.stringify(generated, null, 2)}\n`;

if (checkOnly) {
  const existing = await readFile(manifestPath, 'utf8').catch(() => null);
  if (existing !== serialized) {
    throw new Error('CSP hash manifest is missing or stale; rerun the Web build.');
  }
  process.stdout.write(`CSP hash manifest verified: ${generated.counts.uniqueScriptHashes} script hashes, ${generated.counts.uniqueStyleElementHashes} style-element hashes, ${generated.counts.uniqueStyleAttributeHashes} style-attribute hashes.\n`);
} else {
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, serialized, { mode: 0o644 });
  process.stdout.write(`Generated CSP hash manifest for ${generated.counts.htmlFiles} HTML files (${generated.counts.uniqueScriptHashes} script hashes).\n`);
}
