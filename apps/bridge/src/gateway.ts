/**
 * The classroom host, behind the bridge.
 *
 * OpenMAIC runs as a single owner on the LMS host: anyone who reaches it is
 * that owner. Publishing its port would make every generated classroom public,
 * so the only way in is this proxy. It sits on the same network as OpenMAIC,
 * accepts the `atheniq_classroom` cookie the registrar sets when staff open a
 * course's classroom, verifies the bridge's own signature, and only then
 * forwards the request.
 *
 * Serving the classroom from a name under `atheniq.institute` is what makes the
 * embed work at all: the registrar and the classroom are then the same site, so
 * the browser sends the HttpOnly cookie to the iframe. The proxy also rewrites
 * the frame-ancestors policy, because OpenMAIC bakes its own list at build time
 * and the registrar is not on it.
 */

import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CLASSROOM_COOKIE, verifyClassroomToken } from "./auth.ts";

export interface GatewayOptions {
  /** The OpenMAIC origin the bridge reaches over the estate network. */
  baseUrl: string;
  /** The classroom token secret (BRIDGE_JWT_SECRET). */
  secret: string;
  /** The one origin allowed to frame the classroom. */
  frameAncestor: string;
  now?: () => Date;
  fetcher?: typeof fetch;
}

/** Headers that belong to one hop and must not be forwarded. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const SIGN_IN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Classroom — AthenIQ Institute</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#e2e8f0;font:16px/1.6 system-ui,sans-serif}main{max-width:34rem;padding:2rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0;color:#94a3b8}</style>
</head><body><main><h1>This classroom opens from the registrar.</h1>
<p>Open the course in the registrar and press “Open the classroom”. The classroom token lasts fifteen minutes.</p></main></body></html>`;

/** The classroom token the browser presented, if any. */
export function classroomToken(request: IncomingMessage): string {
  const header = request.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== CLASSROOM_COOKIE) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

/** Replace OpenMAIC's frame-ancestors list with the registrar and itself. */
export function framePolicy(policy: string, frameAncestor: string): string {
  const allowed = `frame-ancestors 'self' ${frameAncestor}`;
  if (/frame-ancestors/i.test(policy)) {
    return policy.replace(/frame-ancestors[^;]*/i, allowed);
  }
  return `${policy.replace(/;\s*$/, "")}; ${allowed}`;
}

function forwardedFor(request: IncomingMessage): string {
  const header = request.headers["x-forwarded-for"];
  const value = Array.isArray(header) ? header[0] : header;
  return value ? `${value}, ${request.socket.remoteAddress ?? ""}` : request.socket.remoteAddress ?? "";
}

/**
 * Answer the request from OpenMAIC when the caller holds a valid classroom
 * token, and with a short explanation when they do not.
 */
export async function serveClassroom(
  request: IncomingMessage,
  response: ServerResponse,
  options: GatewayOptions,
): Promise<void> {
  const token = classroomToken(request);
  const verified = token
    ? verifyClassroomToken(token, options.secret, { now: options.now?.() })
    : ({ ok: false } as const);

  if (!verified.ok) {
    response.statusCode = 401;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.end(SIGN_IN_PAGE);
    return;
  }

  const target = new URL(request.url ?? "/", options.baseUrl);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  headers["accept-encoding"] = "identity";
  headers["x-forwarded-host"] = request.headers.host ?? "";
  headers["x-forwarded-proto"] = "https";
  const client = forwardedFor(request);
  if (client) headers["x-forwarded-for"] = client;

  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = Readable.toWeb(request) as unknown as ReadableStream;
    init.duplex = "half";
  }

  let upstream: Response;
  try {
    upstream = await (options.fetcher ?? fetch)(target, init);
  } catch (error) {
    response.statusCode = 502;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.end(
      `<!doctype html><meta charset="utf-8"><title>Classroom unavailable</title><p>The classroom host is unreachable (${error instanceof Error ? error.message : String(error)}).</p>`,
    );
    return;
  }

  response.statusCode = upstream.status;
  const cookies =
    typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : [];
  upstream.headers.forEach((value, name) => {
    if (name === "content-length" || name === "content-encoding" || name === "x-frame-options") return;
    // Framing is decided here: OpenMAIC's build-time policy never named the
    // registrar, and its SAMEORIGIN header would win over a corrected policy.
    if (name === "content-security-policy") {
      response.setHeader(name, framePolicy(value, options.frameAncestor));
      return;
    }
    if (name === "set-cookie") return;
    response.setHeader(name, value);
  });
  if (cookies.length > 0) response.setHeader("set-cookie", cookies);

  if (!upstream.body) {
    response.end();
    return;
  }
  const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
  stream.on("error", () => response.end());
  stream.pipe(response);
}
