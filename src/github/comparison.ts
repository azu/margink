import { findInJson, isRecord, PAGE_HEADERS } from "./json";
import { pullPath, type PullRef } from "./pull";

export interface Comparison {
  baseOid: string;
  headOid: string;
  /** Changed file paths keyed by GitHub's path digest (the `diff-<digest>` anchor). */
  pathsByDigest: Map<string, string>;
}

const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Extract the comparison from any JSON payload GitHub embeds or returns. */
export function parseComparison(payloads: unknown[]): Comparison | null {
  let oids: { baseOid: string; headOid: string } | undefined;
  const pathsByDigest = new Map<string, string>();

  for (const payload of payloads) {
    oids ??= findInJson(payload, (v) => {
      if (!isRecord(v)) return undefined;
      const { baseOid, headOid } = v;
      if (typeof baseOid === "string" && typeof headOid === "string" && OID.test(baseOid) && OID.test(headOid)) {
        return { baseOid, headOid };
      }
      return undefined;
    });
    collectDigests(payload, pathsByDigest, 0);
  }
  return oids ? { ...oids, pathsByDigest } : null;
}

function collectDigests(value: unknown, out: Map<string, string>, depth: number): void {
  if (depth > 40 || value === null || typeof value !== "object") return;
  if (isRecord(value) && typeof value.path === "string" && typeof value.pathDigest === "string") {
    out.set(value.pathDigest, value.path);
  }
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) collectDigests(child, out, depth + 1);
}

/** JSON embedded in the current page by GitHub's React views. */
export function embeddedJson(doc: Document): unknown[] {
  const result: unknown[] = [];
  doc.querySelectorAll('script[type="application/json"]').forEach((script) => {
    try {
      result.push(JSON.parse(script.textContent ?? ""));
    } catch {
      // Not JSON we can use.
    }
  });
  return result;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** A refresh must never fall back to the comparison embedded in the old page. */
export async function fetchComparison(pull: PullRef, fetchFn: FetchLike): Promise<Comparison> {
  const res = await fetchFn(`${pullPath(pull)}/changes`, {
    headers: PAGE_HEADERS, credentials: "same-origin", mode: "same-origin", cache: "no-store",
  });
  const comparison = res.ok && parseComparison([await res.json()]);
  if (!comparison) throw new Error("Margink could not read this pull request's commits from GitHub.");
  return comparison;
}

export async function loadComparison(pull: PullRef, doc: Document, fetchFn: FetchLike, outdated = false): Promise<Comparison> {
  // A live request after a push can return a new head for an unchanged screen.
  const embedded = embeddedJson(doc);
  if (outdated) {
    const original = parseComparison(embedded);
    if (!original) throw new Error("Refresh the file before commenting. Margink could not identify the displayed version.");
    return original;
  }
  try {
    const comparison = await fetchComparison(pull, fetchFn);
    for (const payload of embedded) collectDigests(payload, comparison.pathsByDigest, 0);
    return comparison;
  } catch (error) {
    const fallback = parseComparison(embedded);
    if (!fallback) throw error;
    return fallback;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** React wraps file names in left-to-right marks in the sticky file header. */
export function displayedPath(root: Element): string | null {
  const file = root.closest("[data-tagsearch-path], [data-path], [data-file-path], [id^='diff-']");
  if (!file) return null;
  return file.getAttribute("data-tagsearch-path") ?? file.getAttribute("data-path") ?? file.getAttribute("data-file-path")
    ?? file.querySelector('[data-diff-header-wrapper] h3 a[href^="#diff-"] code')?.textContent?.replace(/^\u200e|\u200e$/g, "") ?? null;
}

/** Find the changed file a rendered root belongs to. */
export async function findFilePath(root: Element, comparison: Comparison): Promise<string | null> {
  for (let el: Element | null = root; el; el = el.parentElement) {
    const attr = el.getAttribute("data-tagsearch-path") ?? el.getAttribute("data-path") ?? el.getAttribute("data-file-path");
    if (attr) return attr;
    if (el.id.startsWith("diff-")) {
      const digest = el.id.slice("diff-".length);
      const known = comparison.pathsByDigest.get(digest);
      if (known) return known;
      const displayed = displayedPath(root);
      if (displayed) return displayed;
      if (!/^[a-f0-9]{64}$/.test(digest)) continue;
      for (const path of comparison.pathsByDigest.values()) {
        if ((await sha256Hex(path)) === digest) return path;
      }
    }
  }
  return null;
}
