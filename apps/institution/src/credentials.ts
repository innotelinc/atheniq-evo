/**
 * The credential register: the award records the public verification page reads.
 *
 * Verification used to be answered by the console, which owns `db.credentials`.
 * A page that asks another service what a credential is has not moved; the
 * records have to move with it (docs/console-migration.md, slice 1). So they
 * live here, in one JSON file under the institution's data directory, keyed on
 * the public verification id printed on the certificate.
 *
 * The registrar writes awards into this file in slice 2. Until then it holds
 * only the demonstration records, and the page reports exactly what the
 * register knows rather than guessing: an id it has never seen is not found,
 * and a revoked award says so with the date and the reason it was revoked.
 *
 * A corrupt file stops the process, for the same reason the registry does:
 * starting empty would verify nothing and say "no credential found" about
 * awards that exist.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The console's statuses, kept so a record can be written by either side. */
export type CredentialStatus = "issued" | "signed" | "revoked" | "queued" | "partial" | "failed";

export interface CredentialRecord {
  id: string;
  /** The public verification id printed on the certificate. */
  verifyId: string;
  /** `degree`, `certificate`, `course_completion`, … */
  type: string;
  subjectLabel: string;
  learner: { name: string };
  evidence: { grade?: string; credits?: number; gpa?: string; completedOn?: string };
  status: CredentialStatus;
  signer: { name: string; title: string };
  /** sha256 over the canonical award payload, as the signing service rendered it. */
  hash: string;
  issuedAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  /** Present only on demonstration records. */
  provenance?: "demo";
}

export interface CredentialData {
  version: 1;
  credentials: CredentialRecord[];
}

export class CredentialRegisterError extends Error {}

const VALID: ReadonlySet<CredentialStatus> = new Set([
  "issued",
  "signed",
  "revoked",
  "queued",
  "partial",
  "failed",
]);

/** An award is currently valid only while it is issued or signed. */
export function isCurrent(record: CredentialRecord): boolean {
  return record.status === "issued" || record.status === "signed";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyData(): CredentialData {
  return { version: 1, credentials: [] };
}

function validate(data: unknown, file: string): CredentialData {
  if (!isRecord(data) || data.version !== 1) {
    throw new CredentialRegisterError(`${file} is not a version 1 credential register; refusing to start over it`);
  }
  if (!Array.isArray(data.credentials)) {
    throw new CredentialRegisterError(`${file} has no credentials array`);
  }
  for (const entry of data.credentials) {
    if (!isRecord(entry) || typeof entry.verifyId !== "string" || !entry.verifyId.trim()) {
      throw new CredentialRegisterError(`${file} holds a record with no verification id`);
    }
    if (typeof entry.status !== "string" || !VALID.has(entry.status as CredentialStatus)) {
      throw new CredentialRegisterError(`${file} holds ${entry.verifyId} with an unknown status`);
    }
  }
  return data as unknown as CredentialData;
}

/**
 * Demonstration awards for a preview. They carry the console's seed ids so a
 * certificate printed from the preview console still resolves here.
 */
function demoRecords(): CredentialRecord[] {
  return [
    {
      id: "cred_demo0001",
      provenance: "demo",
      verifyId: "7f3c1a92e5b44d0a9c6e2b81",
      type: "degree",
      subjectLabel: "MSc Machine Intelligence",
      learner: { name: "Nadia Rahman" },
      evidence: { grade: "Distinction", credits: 120, gpa: "3.9", completedOn: "2026-06-26" },
      status: "issued",
      signer: { name: "Darnel Hunter", title: "Registrar" },
      hash: "9f2b7c41d0e6a8531c47be90f8ad6e2b37c01548ba9e6d7c2f8013a45bc96d70",
      issuedAt: "2026-07-02T09:15:00.000Z",
      revokedAt: null,
      revokeReason: null,
    },
    {
      id: "cred_demo0002",
      provenance: "demo",
      verifyId: "b1d84e07c2f94a3e8d15f0aa",
      type: "certificate",
      subjectLabel: "Graduate Certificate in Applied Machine Learning",
      learner: { name: "Jonas Weber" },
      evidence: { grade: "Pass", credits: 30, completedOn: "2026-04-11" },
      status: "revoked",
      signer: { name: "Darnel Hunter", title: "Registrar" },
      hash: "3d81c6a05f2e94b7d0c14a6f8be2571903ad6c48f1e09b72c5d38a604e71bf92",
      issuedAt: "2026-05-01T11:40:00.000Z",
      revokedAt: "2026-09-18T08:02:00.000Z",
      revokeReason: "Awarded in error: the assessment record was superseded on appeal.",
    },
  ];
}

export class CredentialRegister {
  private data: CredentialData;
  private readonly file: string;

  private constructor(file: string, data: CredentialData) {
    this.file = file;
    this.data = data;
  }

  static open(dataDir: string, options: { seedDemo?: boolean } = {}): CredentialRegister {
    const directory = resolve(dataDir);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "credentials.json");

    if (existsSync(file)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      } catch (error) {
        throw new CredentialRegisterError(
          `${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return new CredentialRegister(file, validate(parsed, file));
    }

    const register = new CredentialRegister(file, emptyData());
    if (options.seedDemo) register.data.credentials.push(...demoRecords());
    register.persist();
    return register;
  }

  static inMemory(records: CredentialRecord[] = []): CredentialRegister {
    return new CredentialRegister("", { version: 1, credentials: [...records] });
  }

  get size(): number {
    return this.data.credentials.length;
  }

  all(): readonly CredentialRecord[] {
    return this.data.credentials;
  }

  /**
   * Resolve a verification id. The certificate prints a 24-character id; a
   * person retyping it may give a prefix, so an unambiguous prefix resolves and
   * an ambiguous one does not: guessing between two awards is worse than asking
   * for the whole id.
   */
  find(query: string): CredentialRecord | null {
    const key = query.trim().toLowerCase();
    if (!key) return null;
    const exact = this.data.credentials.find(
      (record) => record.verifyId.toLowerCase() === key || record.id.toLowerCase() === key,
    );
    if (exact) return exact;
    if (key.length < 8) return null;
    const prefixed = this.data.credentials.filter((record) =>
      record.verifyId.toLowerCase().replace(/-/g, "").startsWith(key.replace(/-/g, "")),
    );
    return prefixed.length === 1 ? (prefixed[0] as CredentialRecord) : null;
  }

  put(record: CredentialRecord): void {
    const index = this.data.credentials.findIndex((entry) => entry.verifyId === record.verifyId);
    if (index >= 0) this.data.credentials[index] = record;
    else this.data.credentials.push(record);
    this.persist();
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
