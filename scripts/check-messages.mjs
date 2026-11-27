// Checks that every language has exactly the message files and keys of
// messages/en, with the same {placeholders}. Run: npm run i18n:check
// (the type check also catches a missing key, but not an extra one, a
// missing file, or a placeholder that differs).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "messages");
const locales = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const files = (locale) => readdirSync(join(root, locale)).filter((f) => f.endsWith(".json")).sort();

function flatten(value, prefix = "", out = {}) {
  for (const [key, inner] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (inner && typeof inner === "object") flatten(inner, path, out);
    else out[path] = String(inner);
  }
  return out;
}

// {name}, and ICU arguments like {count, plural, ...}: the argument names
function placeholders(text) {
  const names = new Set();
  for (const match of text.matchAll(/\{\s*([A-Za-z_][\w]*)\s*(?:[,}])/g)) names.add(match[1]);
  return [...names].sort().join(",");
}

const problems = [];
const english = Object.fromEntries(
  files("en").map((f) => [f, flatten(JSON.parse(readFileSync(join(root, "en", f), "utf8")))]),
);
for (const locale of locales.filter((l) => l !== "en")) {
  const have = files(locale);
  for (const f of Object.keys(english)) if (!have.includes(f)) problems.push(`${locale}: missing file ${f}`);
  for (const f of have) {
    if (!english[f]) { problems.push(`${locale}: ${f} has no English file`); continue; }
    const other = flatten(JSON.parse(readFileSync(join(root, locale, f), "utf8")));
    for (const key of Object.keys(english[f])) {
      if (!(key in other)) problems.push(`${locale}/${f}: missing ${key}`);
      else if (placeholders(other[key]) !== placeholders(english[f][key]))
        problems.push(`${locale}/${f}: ${key} has placeholders {${placeholders(other[key])}}, English has {${placeholders(english[f][key])}}`);
      else if (!other[key].trim()) problems.push(`${locale}/${f}: ${key} is empty`);
    }
    for (const key of Object.keys(other)) if (!(key in english[f])) problems.push(`${locale}/${f}: extra key ${key}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem(s) in messages/`);
  process.exit(1);
}
const keys = Object.values(english).reduce((n, f) => n + Object.keys(f).length, 0);
console.log(`messages ok: ${locales.length} languages, ${Object.keys(english).length} files, ${keys} keys each`);
