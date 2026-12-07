/**
 * The part of the public site staff edit without a deploy.
 *
 * Programs, courses and terms are institutional decisions and live in code and
 * the catalog. The announcement bar, the home hero and the admissions contact
 * are operational: a term deadline moves, an open evening is announced, a phone
 * number changes. Those are edited from the console (or from OpenMaus through
 * the Atheniq MCP) and written here, one JSON file, atomically.
 *
 * Everything is a string with a maximum length. An empty value means "use the
 * published copy", so a staff member can clear an override and get the original
 * page back rather than a blank headline.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The site as a page renders it: overrides already resolved to published copy. */
export interface ResolvedSite {
  announcement: string;
  announcementHref: string;
  heroEyebrow: string;
  heroTitle: string;
  heroLede: string;
  heroNote: string;
  contactEmail: string;
}

export interface SiteSettings {
  version: 1;
  /** A public announcement bar; empty hides the bar. */
  announcement: string;
  /** Optional in-site path or https URL for the announcement's "Read more". */
  announcementHref: string;
  heroEyebrow: string;
  heroTitle: string;
  heroLede: string;
  heroNote: string;
  /** Shown in the footer in place of admissions@<mail domain> when set. */
  contactEmail: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** The copy the public site shipped with. Empty fields fall back to these. */
export const SITE_DEFAULTS: Omit<SiteSettings, "version" | "updatedAt" | "updatedBy"> = {
  announcement: "",
  announcementHref: "",
  heroEyebrow: "AthenIQ Institute · An institute for the age of machine intelligence",
  heroTitle: "Learn deeply. Build what comes next.",
  heroLede:
    "Small cohorts, studio teaching and an AI classroom that knows the material and the learner. Degrees and credentials that anyone can verify.",
  // Empty: the home page composes the note from the live application cycle.
  heroNote: "",
  contactEmail: "",
};

/** The one list of editable fields, their limits, and therefore the API's shape. */
export const SITE_LIMITS = {
  announcement: 200,
  announcementHref: 300,
  heroEyebrow: 160,
  heroTitle: 120,
  heroLede: 400,
  heroNote: 240,
  contactEmail: 200,
} as const;

export type SiteField = keyof typeof SITE_LIMITS;

const FIELDS = Object.keys(SITE_LIMITS) as SiteField[];

function empty(): SiteSettings {
  return { version: 1, ...SITE_DEFAULTS, updatedAt: null, updatedBy: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, limit) : "";
}

function href(value: unknown): string {
  const clean = text(value, SITE_LIMITS.announcementHref);
  if (!clean) return "";
  if (clean.startsWith("/") && !clean.startsWith("//")) return clean;
  if (/^https:\/\//i.test(clean)) return clean;
  return "";
}

function validate(data: unknown, file: string): SiteSettings {
  if (!isRecord(data) || data.version !== 1) {
    throw new Error(`${file} is not a version 1 site settings file`);
  }
  const settings = empty();
  for (const field of FIELDS) settings[field] = text(data[field], SITE_LIMITS[field]);
  settings.announcementHref = href(data.announcementHref);
  settings.updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : null;
  settings.updatedBy = typeof data.updatedBy === "string" ? data.updatedBy.slice(0, 200) : null;
  return settings;
}

export class Site {
  private data: SiteSettings;
  private readonly file: string;

  private constructor(file: string, data: SiteSettings) {
    this.file = file;
    this.data = data;
  }

  static open(dataDir: string): Site {
    const directory = resolve(dataDir);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "site.json");
    if (existsSync(file)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      } catch (error) {
        throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
      return new Site(file, validate(parsed, file));
    }
    const site = new Site(file, empty());
    site.persist();
    return site;
  }

  /** A site that is never written. For tests. */
  static inMemory(): Site {
    return new Site("", empty());
  }

  get(): SiteSettings {
    return { ...this.data };
  }

  /** Resolved copy: an empty override becomes the published default. */
  resolved(): ResolvedSite {
    return {
      announcement: this.data.announcement,
      announcementHref: this.data.announcementHref,
      heroEyebrow: this.data.heroEyebrow || SITE_DEFAULTS.heroEyebrow,
      heroTitle: this.data.heroTitle || SITE_DEFAULTS.heroTitle,
      heroLede: this.data.heroLede || SITE_DEFAULTS.heroLede,
      heroNote: this.data.heroNote || SITE_DEFAULTS.heroNote,
      contactEmail: this.data.contactEmail,
    };
  }

  /**
   * Apply a patch. Unknown keys are ignored, not refused: the caller (a console
   * form, an MCP tool) may send the whole record back, and the store keeps the
   * fields it owns.
   */
  update(patch: Record<string, unknown>, actor: string, now: Date = new Date()): SiteSettings {
    for (const field of FIELDS) {
      if (!(field in patch)) continue;
      if (field === "announcementHref") this.data.announcementHref = href(patch[field]);
      else this.data[field] = text(patch[field], SITE_LIMITS[field]);
    }
    this.data.updatedAt = now.toISOString();
    this.data.updatedBy = actor.slice(0, 200);
    this.persist();
    return this.get();
  }

  private persist(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp-${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows does not implement POSIX modes; the file is still user-scoped.
    }
  }
}
