#!/usr/bin/env node
/**
 * Guard: US English in tracked text.
 *
 * This repository is written in US English. The spellings had drifted in
 * strings, docs, comments and identifiers, and a hand sweep fixed them once.
 * This check keeps them from coming back: it reads every tracked text file
 * (`git ls-files`, so `.env` templates such as `.env.example` and
 * `deploy/coolify/.env.coolify.example` are included, while a gitignored
 * `.env` is not) and fails on a British form.
 *
 *   npm run check:us-english                      # the whole repository
 *   node scripts/check-us-english.mjs apps/bridge # one project, or any paths
 *
 * Exit status: 0 clean, 1 findings, 2 not inside a Git checkout.
 *
 * RULES is the authority on what counts as British; add a pair there rather
 * than changing text by hand. A legitimate quotation can be exempted two ways:
 *
 *   - put `us-english-ignore` anywhere on the line, or
 *   - add the path to ALLOWED_FILES with a comment saying why. Only this script
 *     and its test need that today: they have to name the forms.
 *
 * Deliberately not rules: "forwards" (the US verb — the noun is "forward"),
 * "analyses" and "analysis" (the US plural and noun), "cancellation" (US),
 * and "fulfilled"/"fulfilling" (the doubled l is correct in both).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RULES = [
  { pattern: "artefacts?", use: "artifact" },
  { pattern: "favourites?", use: "favorite" },
  { pattern: "favour(?:able|ably|ed|ing|s)?", use: "favor" },
  { pattern: "flavours?|flavoured|flavouring", use: "flavor" },
  { pattern: "saviours?|savoured|savouring", use: "savor" },
  { pattern: "colours?|coloured|colourful|colouring", use: "color" },
  { pattern: "behaviours?|behavioural", use: "behavior" },
  { pattern: "centres?|centred", use: "center" },
  { pattern: "licences?", use: "license" },
  { pattern: "organis(?:e|ed|es|er|ers|ing|ation|ations)", use: "organize / organization" },
  { pattern: "initialis(?:e|ed|es|ing|ation|ations)", use: "initialize" },
  { pattern: "normalis(?:e|ed|es|ing|ation|ations)", use: "normalize" },
  { pattern: "serialis(?:e|ed|es|ing|ation|ations)", use: "serialize" },
  { pattern: "analys(?:e|ed|ing)", use: "analyze" },
  { pattern: "catalogues?", use: "catalog" },
  { pattern: "programmes?", use: "program" },
  { pattern: "whilst", use: "while" },
  { pattern: "amongst", use: "among" },
  { pattern: "amidst", use: "amid" },
  { pattern: "judgements?", use: "judgment" },
  { pattern: "acknowledgements?", use: "acknowledgment" },
  { pattern: "recognis(?:e|ed|es|ing)", use: "recognize" },
  { pattern: "apologis(?:e|ed|es|ing)", use: "apologize" },
  { pattern: "prioritis(?:e|ed|es|ing|ation)", use: "prioritize" },
  { pattern: "customis(?:e|ed|es|ing|ation)", use: "customize" },
  { pattern: "optimis(?:e|ed|es|ing|ation)", use: "optimize" },
  { pattern: "summaris(?:e|ed|es|ing|ation)", use: "summarize" },
  { pattern: "utilis(?:e|ed|es|ing|ation)", use: "utilize" },
  { pattern: "emphasis(?:e|ed|es|ing)", use: "emphasize" },
  { pattern: "minimis(?:e|ed|es|ing)", use: "minimize" },
  { pattern: "maximis(?:e|ed|es|ing)", use: "maximize" },
  { pattern: "realis(?:e|ed|es|ing|ation)", use: "realize" },
  { pattern: "sanitis(?:e|ed|es|ing|ation)", use: "sanitize" },
  { pattern: "fulfils?|fulfilment", use: "fulfill / fulfillment" },
  { pattern: "enrols?|enrolments?", use: "enroll / enrollment" },
  { pattern: "defences?", use: "defense" },
  { pattern: "offences?", use: "offense" },
  { pattern: "pretences?", use: "pretense" },
  { pattern: "grey(?:s|er|est)?", use: "gray" },
  { pattern: "modelling|modelled", use: "modeling / modeled" },
  { pattern: "labelling|labelled", use: "labeling / labeled" },
  { pattern: "cancelling|cancelled", use: "canceling / canceled" },
  { pattern: "travelling|travelled|travellers?", use: "traveling / traveled / traveler" },
  { pattern: "fuelling|fuelled", use: "fueling / fueled" },
  { pattern: "dialling|dialled", use: "dialing / dialed" },
  { pattern: "signalling|signalled", use: "signaling / signaled" },
  { pattern: "totalling|totalled", use: "totaling / totaled" },
  { pattern: "equalling|equalled", use: "equaling / equaled" },
  { pattern: "levelling|levelled", use: "leveling / leveled" },
  { pattern: "marvellous", use: "marvelous" },
  { pattern: "jewellery", use: "jewelry" },
  { pattern: "counsellors?|counselling", use: "counselor / counseling" },
  { pattern: "neighbours?|neighbourhoods?", use: "neighbor / neighborhood" },
  { pattern: "honours?|honoured|honourable|honourably", use: "honor" },
  { pattern: "rumours?", use: "rumor" },
  { pattern: "humours?", use: "humor" },
  { pattern: "labours?|laboured|labourers?", use: "labor" },
  { pattern: "odours?", use: "odor" },
  { pattern: "vapours?", use: "vapor" },
  { pattern: "armours?|armoured", use: "armor" },
  { pattern: "endeavours?|endeavoured|endeavouring", use: "endeavor" },
  { pattern: "vigour|rigour", use: "vigor / rigor" },
  { pattern: "harbours?", use: "harbor" },
  { pattern: "parlours?", use: "parlor" },
  { pattern: "splendour", use: "splendor" },
  { pattern: "tumours?", use: "tumor" },
  { pattern: "clamour", use: "clamor" },
  { pattern: "metres?", use: "meter" },
  { pattern: "litres?", use: "liter" },
  { pattern: "fibres?", use: "fiber" },
  { pattern: "cheques?", use: "check" },
  { pattern: "tyres?", use: "tire" },
  { pattern: "kerbs?", use: "curb" },
  { pattern: "ploughs?|ploughed|ploughing", use: "plow" },
  { pattern: "draughts?", use: "draft" },
  { pattern: "manoeuvres?|manoeuvred|manoeuvring", use: "maneuver" },
  { pattern: "aluminium", use: "aluminum" },
  { pattern: "sulph(?:ur|uric|ate|ates)", use: "sulfur / sulfate" },
  { pattern: "moulds?|moulded|moulding", use: "mold" },
  { pattern: "smoulders?|smouldered|smouldering", use: "smolder" },
  { pattern: "moustaches?", use: "mustache" },
  { pattern: "cosy", use: "cozy" },
  { pattern: "theatres?", use: "theater" },
  { pattern: "calibres?", use: "caliber" },
  { pattern: "sombres?", use: "somber" },
  { pattern: "lustres?", use: "luster" },
  { pattern: "mitres?", use: "miter" },
  { pattern: "ochres?", use: "ocher" },
  { pattern: "sabres?", use: "saber" },
  { pattern: "spectres?", use: "specter" },
  { pattern: "pyjamas", use: "pajamas" },
  { pattern: "speciality|specialities", use: "specialty" },
  { pattern: "orientated", use: "oriented" },
  { pattern: "learnt", use: "learned" },
  { pattern: "spelt", use: "spelled" },
  { pattern: "maths", use: "math" },
  { pattern: "towards", use: "toward" },
  { pattern: "afterwards", use: "afterward" },
  { pattern: "backwards", use: "backward" },
  { pattern: "upwards", use: "upward" },
  { pattern: "downwards", use: "downward" },
  { pattern: "practis(?:e|ed|es|ing)", use: "practice" },
  { pattern: "storeys?", use: "story" },
  { pattern: "ageing", use: "aging" },
  { pattern: "sceptics?|sceptical|scepticism", use: "skeptic / skeptical / skepticism" },
  { pattern: "sizeable", use: "sizable" },
  { pattern: "saleable", use: "salable" },
  { pattern: "likeable", use: "likable" },
  { pattern: "enquir(?:y|ies)", use: "inquiry" },
  { pattern: "skilful", use: "skillful" },
  { pattern: "wilful", use: "willful" },
  { pattern: "instalments?", use: "installment" },
];

/** Files that have to spell the British forms in order to check for them. */
const ALLOWED_FILES = new Set(["scripts/check-us-english.mjs", "scripts/check-us-english.test.mjs"]);

/** A line carrying this marker is a quotation, not this repository's spelling. */
const IGNORE_MARKER = "us-english-ignore";

const COMBINED = new RegExp(`\\b(?:${RULES.map((rule) => rule.pattern).join("|")})\\b`, "gi");
const MATCHERS = RULES.map((rule) => ({ use: rule.use, regex: new RegExp(`^(?:${rule.pattern})$`, "i") }));

/**
 * Every British form in `text`, in order, with the US spelling to use instead.
 * Exported so the test can pin the rules without touching the filesystem.
 */
export function findBritish(text) {
  const found = [];
  for (const match of text.matchAll(COMBINED)) {
    const word = match[0];
    const rule = MATCHERS.find((candidate) => candidate.regex.test(word));
    if (rule) found.push({ word, index: match.index ?? 0, use: rule.use });
  }
  return found;
}

/** Every tracked path, NUL-separated so a name with spaces stays one entry. */
function trackedFiles(paths) {
  const args = ["ls-files", "-z"];
  if (paths.length > 0) args.push("--", ...paths);
  const output = execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024 });
  return output.toString("utf8").split("\0").filter(Boolean);
}

function main(paths) {
  const scope = paths.length > 0 ? paths.join(" ") : "repository";
  let files;
  try {
    files = trackedFiles(paths);
  } catch {
    console.error("check-us-english: git ls-files failed; run this inside the repository.");
    return 2;
  }

  const findings = [];
  let scanned = 0;

  for (const file of files) {
    if (ALLOWED_FILES.has(file)) continue;

    let bytes;
    try {
      bytes = readFileSync(file);
    } catch {
      continue; // tracked but deleted in the working tree; a checkout will restore it
    }
    // A NUL in the first block means binary; tracked images and PDFs are not text.
    if (bytes.subarray(0, 8000).includes(0)) continue;

    const text = bytes.toString("utf8");
    if (!text) continue;
    scanned += 1;

    text.split(/\r?\n/).forEach((line, index) => {
      if (line.includes(IGNORE_MARKER)) return;
      for (const hit of findBritish(line)) {
        findings.push({ file, line: index + 1, ...hit });
      }
    });
  }

  if (findings.length === 0) {
    console.log(`check-us-english: ${scope} — ${scanned} tracked text file(s), ok`);
    return 0;
  }

  console.error(`check-us-english: ${findings.length} British spelling(s) in ${scope}:`);
  console.error("");
  for (const finding of findings.slice(0, 200)) {
    console.error(`  ${finding.file}:${finding.line}  ${finding.word} → use "${finding.use}"`);
  }
  if (findings.length > 200) console.error(`  … and ${findings.length - 200} more`);
  console.error("");
  console.error("Use the US form, or put `us-english-ignore` on a line that quotes one.");
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
