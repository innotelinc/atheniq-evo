// Print the measured WCAG 2.1 contrast ratio for every pair the theme palette
// promises, for all five themes in both modes. Reads atheniq-themes.css, so the
// numbers cannot drift from the file that ships.
//
//   node scripts/check-atheniq-themes.mjs
//
// Exit 0 when every pair passes, 1 when one fails.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "apps/institution/public/atheniq-themes.css");
const css = readFileSync(file, "utf8");

const NAMES = {
  solar: "Solar",
  "neon-bloom": "Neon Bloom",
  "cyan-surge": "Cyan Surge",
  "lime-circuit": "Lime Circuit",
  ink: "Ink",
};

// [foreground, background, label, minimum ratio]
const PAIRS = [
  ["ink", "paper", "Body text on page", 4.5],
  ["ink", "card", "Body text on card", 4.5],
  ["ink", "paper-2", "Body text on raised area", 4.5],
  ["ink-2", "paper", "Soft text on page", 4.5],
  ["muted", "paper", "Muted text on page", 4.5],
  ["muted", "card", "Muted text on card", 4.5],
  ["signal", "paper", "Link on page", 4.5],
  ["signal", "card", "Link on card", 4.5],
  ["signal-ink", "signal", "Button label on signal", 4.5],
  ["brass", "paper", "Brass accent on page", 4.5],
  ["good", "paper", "Good on page", 4.5],
  ["warn", "paper", "Warn on page", 4.5],
  ["bad", "paper", "Bad on page", 4.5],
  ["rule-strong", "paper", "Control edge on page", 3],
];

function channel(v) {
  v /= 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const h = hex.replace("#", "");
  return (
    0.2126 * channel(parseInt(h.slice(0, 2), 16)) +
    0.7152 * channel(parseInt(h.slice(2, 4), 16)) +
    0.0722 * channel(parseInt(h.slice(4, 6), 16))
  );
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const blocks = [
  ...css.matchAll(/:root\[data-theme="([a-z-]+)"\]\s*\{([^}]*)\}/g),
].map((m) => {
  const tokens = {};
  for (const decl of m[2].matchAll(/--([a-z0-9-]+):\s*light-dark\((#?[0-9a-fA-F]+),\s*(#?[0-9a-fA-F]+)\);/g)) {
    tokens[decl[1]] = { light: decl[2], dark: decl[3] };
  }
  return { slug: m[1], tokens };
});

let fails = 0;
let measured = 0;
let worst = { ratio: Infinity, where: "" };

for (const theme of blocks) {
  for (const mode of ["light", "dark"]) {
    const missing = PAIRS.filter(([fg, bg]) => !theme.tokens[fg]?.[mode] || !theme.tokens[bg]?.[mode]);
    if (missing.length) {
      console.error(`${theme.slug} ${mode}: missing ${missing.map((p) => `--${p[0]}/--${p[1]}`).join(", ")}`);
      fails += missing.length;
      continue;
    }
    console.log(`\n${NAMES[theme.slug] ?? theme.slug} · ${mode}`);
    for (const [fg, bg, label, min] of PAIRS) {
      const a = theme.tokens[fg][mode];
      const b = theme.tokens[bg][mode];
      const r = ratio(a, b);
      const ok = r >= min;
      measured++;
      if (!ok) fails++;
      if (r < worst.ratio) worst = { ratio: r, where: `${theme.slug} ${mode}: ${label}` };
      console.log(
        `  ${label.padEnd(26)} ${a} on ${b}  ${r.toFixed(2).padStart(5)}:1  min ${min.toFixed(1)}  ${ok ? "PASS" : "FAIL"}`,
      );
    }
  }
}

console.log(`\n${blocks.length} themes, ${measured} pairs measured, ${fails} failing`);
console.log(`Lowest ratio: ${worst.ratio.toFixed(2)}:1 (${worst.where})`);
process.exit(fails ? 1 : 0);
