import { displayedPath, fetchComparison, findFilePath, type Comparison, type FetchLike } from "../github/comparison";
import { parsePullUrl, type PullRef } from "../github/pull";
import { loadRichDiff } from "../github/rich-diff";
import { prepareRefresh } from "../lib/refresh-blocks";
import { isMarkdownPath } from "../lib/markdown";
import { RENDERED_ATTRIBUTE, SELECTORS } from "../lib/rendered";
import { UI_ATTRIBUTE } from "./comment-box";

// Put a dot in the margin without inserting text or moving the block. Tables
// and code blocks clip their overflow, so draw just inside their first cell/line.
export const REFRESH_STYLE = `
[data-margink-changed]:not(tr), tr[data-margink-changed] > :first-child { position: relative; }
[data-margink-changed]:not(tr)::before, tr[data-margink-changed] > :first-child::before {
  content: ""; position: absolute; pointer-events: none; width: 6px; height: 6px;
  left: -12px; top: calc(.5lh - 3px); border-radius: 50%; background: var(--fgColor-accent, #0969da);
}
li[data-margink-changed]::before { left: -2.6em; }
tr[data-margink-changed] > :first-child::before { left: 4px; top: calc(50% - 3px); }
pre[data-margink-changed]::before { left: 4px; top: calc(16px + .5lh - 3px); }
`;

const CONTROL = "button, a, [role=button]";
const IGNORE = `.js-stale-session-flash, .stale-session-flash, .markdown-body, .comment-body, .diff-table, [data-diff-anchor], [${UI_ATTRIBUTE}], [hidden], [aria-hidden=true]`;
const ACTION_LABEL = /^(?:(?:reload|refresh)\b|再読み込み$|更新$)/i;
const NOTICE_TEXT = [
  /out[ -]of[ -]date|outdated|(?:new|latest) (?:commits?|changes?|push|updates?|version)/i,
  /(?:pull request|branch|diff|files?).{0,25}(?:updated|changed)|(?:changes?|commits?) (?:to this pull request|.{0,25}(?:pushed|made|added))/i,
  /新しい(?:コミット|変更)|更新され/,
];

/** Only GitHub's PR update notice, never a sign-in alert or a link in the document. */
function isUpdateAction(control: Element): boolean {
  // GitHub's React "Files changed" toolbar marks its update action explicitly
  // and shows no notice text beside it.
  const visible = control.getAttribute("data-refresh-button-visible");
  if (visible !== null) return visible === "true" && !control.closest(IGNORE);
  const labels = [control.getAttribute("aria-label"), control.textContent, control.getAttribute("title")];
  if (!labels.some(s => s && ACTION_LABEL.test(s.trim()))) return false;
  if (control.closest(IGNORE)) return false;
  const description = control.getAttribute("aria-describedby");
  if (description) labels.push(control.ownerDocument.getElementById(description)?.textContent ?? "");
  if (NOTICE_TEXT.some(pattern => pattern.test(labels.join(" ")))) return true;
  let parent = control.parentElement;
  for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
    if (parent.matches("main, body")) break;
    const text = parent.textContent?.replace(/\s+/g, " ") ?? "";
    if (text.length > 500) break;
    if (NOTICE_TEXT.some(pattern => pattern.test(text))) return true;
  }
  return false;
}

/** Layout hides one copy of a toolbar action on each screen size. */
function isShown(el: Element): boolean {
  const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
  // Without layout (as in unit tests), every action counts as shown.
  return check ? check.call(el) : true;
}

/**
 * GitHub renders the toolbar's Refresh link twice and hides one copy with CSS,
 * so pick the one in view, and fall back to a hidden one only for layouts
 * that show none.
 */
function updateAction(doc: Document): Element | null {
  let hidden: Element | null = null;
  for (const el of doc.body.querySelectorAll(CONTROL)) {
    if (!isUpdateAction(el)) continue;
    if (isShown(el)) return el;
    hidden ??= el;
  }
  return hidden;
}

function onFilesPage(doc: Document): boolean {
  const url = new URL(doc.location.href);
  return !!parsePullUrl(url.href) && /\/pull\/\d+\/(?:files|changes)\/?$/.test(url.pathname) && !url.searchParams.has("range");
}

function renderedFiles(doc: Document): Element[] {
  return [...doc.querySelectorAll(SELECTORS.proseRoot)].filter((root) => {
    if (root.closest("[hidden], [aria-hidden=true]") || root.querySelector(SELECTORS.proseRoot)) return false;
    const path = displayedPath(root);
    return path ? isMarkdownPath(path) : !!root.querySelector("article.markdown-body");
  });
}

function readingFile(doc: Document): Element | undefined {
  let best: Element | undefined;
  let height = 0;
  for (const root of renderedFiles(doc)) {
    const rect = root.getBoundingClientRect();
    const visible = Math.min(rect.bottom, doc.defaultView!.innerHeight) - Math.max(rect.top, 0);
    if (visible > height) {
      best = root;
      height = visible;
    }
  }
  return best;
}

const articleOf = (root: Element) => root.querySelector("article.markdown-body") ?? root;

export class MarkdownRefresh {
  private readonly versions = new WeakMap<Element, Comparison>();
  private readonly host: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly status: HTMLElement;

  private action: Element | null = null;
  private revision = 0;

  constructor(
    private readonly doc: Document,
    private readonly fetchFn: FetchLike,
    private readonly renderSource: (pull: PullRef, oid: string, path: string) => Promise<DocumentFragment>,
    private readonly onReplaced: () => void,
    private readonly onNativeRefresh: () => void,
  ) {
    this.host = doc.createElement("span");
    this.host.setAttribute(UI_ATTRIBUTE, "refresh");
    const shadow = this.host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>
      :host { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-inline-start: 8px; font-size: 12px; }
      button { color: var(--fgColor-default, #1f2328); background: var(--button-default-bgColor-rest, #f6f8fa);
        padding: 3px 9px; border: 1px solid var(--borderColor-default, #d1d9e0); border-radius: 6px;
        font: inherit; font-weight: 500; line-height: 20px; cursor: pointer; white-space: nowrap; }
      button:hover { background: var(--button-default-bgColor-hover, #eff2f5); }
      button:disabled { opacity: .65; cursor: progress; }
      [role=status]:empty { display: none; }
    </style><button type="button" title="Update only the rendered Markdown file in view">Refresh Markdown</button><span role="status"></span>`;
    this.button = shadow.querySelector("button")!;
    this.status = shadow.querySelector("[role=status]")!;
    this.button.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.refresh();
    });
  }

  get outdated(): boolean {
    return !!this.action?.isConnected;
  }

  start(): void {
    const nativeRefresh = () => {
      this.revision++;
      this.onNativeRefresh();
    };
    const sync = (action: Element | null) => {
      if (action !== this.action) {
        this.action?.removeEventListener("click", nativeRefresh, true);
        this.action = action;
        this.revision++;
        action?.addEventListener("click", nativeRefresh, true);
        this.status.textContent = "";
      }
      if (!action || !renderedFiles(this.doc).length) this.host.remove();
      else if (action.nextElementSibling !== this.host) action.after(this.host);
    };

    // Check the whole page again after each batch of changes instead of only
    // the changed nodes: React can replace the toolbar, or remove the button,
    // in a batch that does not mention the action. Batches come often while
    // large PRs mount rows, so run at most one check per frame.
    let route = this.doc.location.pathname + this.doc.location.search;
    let pending = false;
    const check = () => {
      pending = false;
      const current = this.doc.location.pathname + this.doc.location.search;
      if (current !== route) {
        route = current;
        nativeRefresh();
      }
      sync(onFilesPage(this.doc) ? updateAction(this.doc) : null);
    };
    const schedule = () => {
      if (pending) return;
      pending = true;
      const view = this.doc.defaultView;
      if (view?.requestAnimationFrame) view.requestAnimationFrame(check);
      else setTimeout(check, 16);
    };
    check();
    new MutationObserver((records) => {
      // Our own insertion changes the page too; it needs no new check.
      if (records.every(record => record.target === this.host.parentNode && [...record.addedNodes, ...record.removedNodes].every(node => node === this.host))) return;
      schedule();
    }).observe(this.doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "aria-hidden", "class", "data-refresh-button-visible"] });
    this.doc.defaultView?.addEventListener("resize", schedule, { passive: true });
  }

  comparisonFor(root: Element): Comparison | undefined {
    return this.versions.get(articleOf(root));
  }

  private async refresh(): Promise<void> {
    const { doc, button, status } = this;
    const pull = parsePullUrl(doc.location.href);
    if (!pull || !onFilesPage(doc) || button.disabled) return;
    const root = readingFile(doc);
    if (!root) {
      status.textContent = "Scroll to the rendered Markdown file first.";
      return;
    }
    const current = articleOf(root);
    const route = doc.location.pathname + doc.location.search;
    const revision = this.revision;
    const stillCurrent = () => revision === this.revision && route === doc.location.pathname + doc.location.search &&
      this.host.isConnected && current.isConnected && articleOf(root) === current;
    const hasDraft = () => root.querySelector('[data-margink-ui="comment-box"]') ||
      [...root.querySelectorAll('[data-margink-ui="posted-comment"]')].some(card =>
        card.shadowRoot?.querySelector("[data-editing], textarea[readonly]"));
    const wait = "Finish the open comment in this file, then try again.";
    button.disabled = true;
    status.textContent = "Updating…";
    try {
      if (hasDraft()) throw new Error(wait);
      const comparison = await fetchComparison(pull, this.fetchFn);
      if (!stillCurrent()) return;
      const path = await findFilePath(root, comparison);
      if (!path || !isMarkdownPath(path) || (comparison.pathsByDigest.size && ![...comparison.pathsByDigest.values()].includes(path))) {
        throw new Error("Markdown file not found in the latest changes.");
      }
      let next: Element;
      if (root.hasAttribute(RENDERED_ATTRIBUTE)) {
        // GitHub cannot serve a rich diff for a file rendered by Margink.
        next = doc.createElement("article");
        next.className = "markdown-body";
        next.append(await this.renderSource(pull, comparison.headOid, path));
      } else {
        next = await loadRichDiff(pull, path, comparison.headOid, doc, this.fetchFn);
      }
      if (!stillCurrent()) return;
      if (readingFile(doc) !== root) {
        status.textContent = "View changed. Try again.";
        return;
      }
      if (hasDraft()) throw new Error(wait);
      const restore = prepareRefresh(current, next);
      keepPostedCards(root);
      if (current === root) root.replaceChildren(next);
      else current.replaceWith(next);
      this.versions.set(next, comparison);
      const count = next.querySelectorAll("[data-margink-changed]").length;
      status.textContent = count ? `Updated · ${count} changed ${count === 1 ? "block" : "blocks"}` : "Markdown up to date";
      restore();
      this.onReplaced();
    } catch (error) {
      if (stillCurrent()) status.textContent = error instanceof Error ? error.message : "Markdown refresh failed. Try again.";
    } finally {
      if (status.textContent === "Updating…") status.textContent = "";
      button.disabled = false;
    }
  }
}

/** The old cards still link to GitHub, but their ranges belong to the old text. */
function keepPostedCards(root: Element): void {
  const cards = root.querySelectorAll('[data-margink-ui="posted-comment"]');
  if (!cards.length) return;
  const details = root.ownerDocument.createElement("details");
  details.setAttribute(UI_ATTRIBUTE, "previous-comments");
  const summary = root.ownerDocument.createElement("summary");
  summary.textContent = `Comments on the previous version (${cards.length})`;
  details.append(summary, ...cards);
  root.after(details);
}
