/**
 * The Institute as the phone reads it: one public, read-only record of the
 * parts of the site the app draws.
 *
 * The app is a client of this site, not a second edition of it. Everything here
 * comes from `content.ts` and the date helpers the pages use, so a tab that
 * shows the admissions cycle cannot advertise an intake the site has already
 * closed. Nothing is learner-specific: this function reads no cookie, no
 * session and no record.
 *
 * The shape is deliberately the rendered set and nothing wider — the brand, the
 * hero, the intake, the programs with their fees, the commitments, the
 * statistics and the six links the screen offers. Faculty, the calendar rows
 * and the long program prose stay on the page that can show them; adding a
 * field here means teaching the app to draw it.
 */

import { PRINCIPLES, PROGRAMS, STATS, applicationCycle, applicationState, formatDate } from "./content.ts";

const BRAND = {
  name: "AthenIQ Institute",
  tagline: "An institute for the age of machine intelligence",
} as const;

export function instituteRecord(now: Date = new Date()) {
  const cycle = applicationCycle(now);

  return {
    brand: BRAND,
    hero: {
      title: "Learn deeply. Build what comes next.",
      lede:
        "Small cohorts, studio teaching and an AI classroom that knows the material and the learner. Degrees and credentials that anyone can verify.",
      note: `${cycle.name} intake · priority deadline ${formatDate(cycle.applicationsPriority)} · no application fee`,
    },
    admissions: {
      cycle: {
        name: cycle.name,
        /** `open`, `before`, `after` or `not-accepting` — decided here, not by the phone. */
        state: applicationState(cycle, now),
        opens: formatDate(cycle.applicationsOpen),
        priority: formatDate(cycle.applicationsPriority),
        closes: formatDate(cycle.applicationsClose),
        starts: formatDate(cycle.starts),
      },
    },
    programs: PROGRAMS.map((program) => ({
      slug: program.slug,
      name: program.name,
      credential: program.credential,
      level: program.level,
      duration: program.duration,
      credits: program.credits,
      tuition: program.tuition,
      tuitionUnit: program.tuitionUnit,
      summary: program.summary,
      /** The page on the site that teaches this program. */
      path: `/academics/${program.slug}`,
    })),
    principles: PRINCIPLES,
    stats: STATS,
    links: {
      site: "/",
      admissions: "/admissions",
      apply: "/admissions/apply",
      verify: "/verify",
    },
  };
}
