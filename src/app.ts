import crypto from "crypto";
import net from "net";
import express, { type NextFunction, type Request, type Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import entitiesRouter from "./routes/entities.js";
import searchRouter from "./routes/search.js";
import ledgerRouter from "./routes/ledger.js";
import cacheRouter from "./routes/cache.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const PORT_RE = /^[1-9]\d{0,4}$/;

function isValidPort(portStr: string): boolean {
  if (!PORT_RE.test(portStr)) return false;
  const port = Number(portStr);
  return port >= 1 && port <= 65535;
}

function extractHostname(hostHeader: string): string | null {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1) return null;
    const ipv6 = trimmed.slice(1, end);
    if (!net.isIPv6(ipv6)) return null;
    const rest = trimmed.slice(end + 1);
    if (rest.length > 0 && (!rest.startsWith(":") || !isValidPort(rest.slice(1)))) {
      return null;
    }
    return `[${ipv6}]`;
  }
  const colon = trimmed.indexOf(":");
  if (colon !== -1) {
    if (trimmed.indexOf(":", colon + 1) !== -1) return null;
    const portStr = trimmed.slice(colon + 1);
    if (!isValidPort(portStr)) return null;
    const hostname = trimmed.slice(0, colon);
    return HOSTNAME_RE.test(hostname) ? hostname : null;
  }
  return HOSTNAME_RE.test(trimmed) ? trimmed : null;
}

function normalizeAllowedHostEntry(entry: string): string | null {
  const trimmed = entry.trim().toLowerCase();
  if (!trimmed) return null;
  if (net.isIPv6(trimmed)) {
    return `[${trimmed}]`;
  }
  return extractHostname(trimmed);
}

function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader || !hostHeader.trim()) return false;
  const host = extractHostname(hostHeader);
  if (!host) return false;
  const allowed = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const extra = (process.env.ABYSS_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => normalizeAllowedHostEntry(h))
    .filter((h): h is string => h !== null);
  for (const h of extra) allowed.add(h);
  return allowed.has(host);
}

function isCrossSiteBrowserRequest(req: Request): boolean {
  const secFetchSite = req.header("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return true;
  }
  const origin = req.header("origin")?.trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const reqHost = (req.header("host") ?? "").trim().toLowerCase();
      if (!reqHost || originHost !== reqHost) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function hasReverseProxyHeaders(req: Request): boolean {
  return Boolean(
    req.header("x-forwarded-for") ||
    req.header("x-forwarded-host") ||
    req.header("x-forwarded-proto") ||
    req.header("x-real-ip") ||
    req.header("cf-connecting-ip") ||
    req.header("true-client-ip") ||
    req.header("forwarded") ||
    req.header("via")
  );
}

function hasMutatingCsrfHeader(req: Request): boolean {
  const mediaType = (req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType === "application/json") {
    return true;
  }
  const xRequestedWith = (req.header("x-requested-with") ?? "").trim().toLowerCase();
  return xRequestedWith === "xmlhttprequest";
}

function keysMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

const app = express();
app.disable("x-powered-by");

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  next();
});

app.use((req, res, next) => {
  if (!isAllowedHost(req.header("host"))) {
    res.status(403).json({ error: "Forbidden host" });
    return;
  }
  if (isCrossSiteBrowserRequest(req)) {
    res.status(403).json({ error: "Cross-site requests are forbidden" });
    return;
  }
  next();
});

app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use((req, res, next) => {
  const apiKey = process.env.ABYSS_API_KEY?.trim();
  if (!apiKey) {
    const ip = req.socket.remoteAddress ?? "";
    const isLoopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
    if (!isLoopback || hasReverseProxyHeaders(req)) {
      res.status(401).json({ error: "ABYSS_API_KEY required for non-loopback or proxied access" });
      return;
    }
    if (MUTATING_METHODS.has(req.method.toUpperCase()) && !hasMutatingCsrfHeader(req)) {
      res.status(403).json({
        error: "Mutating requests require Content-Type: application/json or X-Requested-With: XMLHttpRequest",
      });
      return;
    }
    next();
    return;
  }
  const auth = req.header("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : (req.header("x-api-key")?.trim() ?? "");
  if (!keysMatch(provided, apiKey)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
});

app.use(express.json({ limit: "10mb" }));

app.use("/entities", entitiesRouter);
app.use("/search", searchRouter);
app.use("/ledger", ledgerRouter);
app.use("/revert", ledgerRouter);
app.use("/cache", cacheRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) {
    res.end();
    return;
  }
  const errType = (err as { type?: string } | null)?.type;
  const errStatus =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { statusCode?: number } | null)?.statusCode;

  if (errType === "entity.too.large" || errStatus === 413) {
    res.status(413).json({ error: "Payload too large." });
    return;
  }
  if (err instanceof SyntaxError || err instanceof URIError || errType === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  res.status(500).json({ error: "Internal server error." });
});

export default app;
