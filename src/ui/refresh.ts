import { displayedPath, fetchComparison, findFilePath, type Comparison, type FetchLike } from "../github/comparison";
import { parsePullUrl, type PullRef } from "../github/pull";
import { loadRichDiff } from "../github/rich-diff";
import { prepareRefresh } from "../lib/refresh-blocks";
import { isMarkdownPath } from "../lib/markdown";
import { LINE_BLOCKS, RENDERED_ATTRIBUTE, SELECTORS } from "../lib/rendered";
import { UI_ATTRIBUTE } from "./comment-box";

// Mark each block changed by the last refresh with a blue bar touching the
// right edge of GitHub's green/red line, which stays as it is, and a faint blue
// background across the block. The marks live in one overlay per file so
// tables, lists and code blocks need no changes.
export const REFRESH_STYLE = `
[data-margink-ui="changed-marks"] { position: absolute; inset: 0; pointer-events: none; z-index: -1; }
[data-margink-ui="changed-marks"] > div { position: absolute; border-radius: 0 4px 4px 0; background: color-mix(in srgb, var(--fgColor-accent, #4493f8) 12%, transparent); }
[data-margink-ui="changed-marks"] > div::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--fgColor-accent, #4493f8); }
`;

function articleOf(root: Element): Element {
  return root.querySelector("article.markdown-body") ?? root;
}

/**
 * Distance from a top-level block to the right edge of GitHub's change line,
 * measured on github.com (a 4px line about 21px left of the text).
 */
const LINE_OFFSET = 17;
/** How long the result of a refresh stays in the toolbar. */
const DONE_MS = 5000;
const marksObserver = new WeakMap<Element, ResizeObserver>();

/** Whether a child holds only blocks that the refresh compares on their own. */
function comparedApart(el: Element): boolean {
  if (el.matches(LINE_BLOCKS)) return true;
  if (!el.querySelector(LINE_BLOCKS)) return false;
  const own = (node: Node): boolean => node instanceof Element
    ? !node.matches(LINE_BLOCKS) && (node.matches("img, input") || [...node.childNodes].some(own))
    : !!node.textContent?.trim();
  return ![...el.childNodes].some(own);
}

/**
 * The vertical spans of a block's own content. A list item's box includes its
 * nested lists and paragraphs, which are compared and marked on their own, so
 * mark only the item's own content before, between and after them.
 */
function ownSpans(el: Element): [number, number][] {
  const rect = el.getBoundingClientRect();
  if (!el.matches("li")) return [[rect.top, rect.bottom]];
  const spans: [number, number][] = [];
  let top = rect.top;
  let content = false;
  for (const node of el.childNodes) {
    if (node instanceof Element && comparedApart(node)) {
      const nested = node.getBoundingClientRect();
      if (content) spans.push([top, nested.top]);
      top = nested.bottom;
      content = false;
    } else if (node.textContent?.trim() || (node instanceof Element && (node.matches("img, input") || node.querySelector("img, input")))) {
      content = true;
    }
  }
  if (content) spans.push([top, rect.bottom]);
  return spans;
}

/** Draw the marks for the blocks changed in one file, and keep them in place. */
export function paintChangedMarks(root: Element): void {
  const doc = root.ownerDocument;
  root.querySelector(':scope > [data-margink-ui="changed-marks"]')?.remove();
  marksObserver.get(root)?.disconnect();
  const article = articleOf(root);
  const changed = [...article.querySelectorAll("[data-margink-changed]")];
  if (!changed.length) return;
  const layer = doc.createElement("div");
  layer.setAttribute(UI_ATTRIBUTE, "changed-marks");
  const view = doc.defaultView;
  // Sit behind the text but above the file's own background.
  const style = (root as HTMLElement).style;
  if (view && view.getComputedStyle(root).position === "static") style.position = "relative";
  style.isolation = "isolate";
  root.append(layer);
  const draw = () => {
    const base = root.getBoundingClientRect();
    const right = article.getBoundingClientRect().right - base.left;
    layer.replaceChildren(...changed.filter(el => el.isConnected).flatMap((el) => {
      let block = el;
      while (block.parentElement && block.parentElement !== article) block = block.parentElement;
      const left = block.getBoundingClientRect().left - base.left - LINE_OFFSET;
      return ownSpans(el).map(([top, bottom]) => {
        const mark = doc.createElement("div");
        mark.style.cssText = `left:${left}px;top:${top - base.top}px;width:${Math.max(0, right - left)}px;height:${Math.max(0, bottom - top)}px`;
        return mark;
      });
    }));
  };
  draw();
  const Observer = view?.ResizeObserver;
  if (Observer) {
    const observer = new Observer(draw);
    observer.observe(article);
    marksObserver.set(root, observer);
  }
}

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


export class MarkdownRefresh {
  private readonly versions = new WeakMap<Element, Comparison>();
  private readonly host: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly status: HTMLElement;

  private action: Element | null = null;
  private revision = 0;
  /** Documents already brought up to date since GitHub last offered an update. */
  private fresh = new WeakSet<Element>();
  private doneTimer: ReturnType<typeof setTimeout> | undefined;
  private scheduleSync: () => void = () => {};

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
      :host([data-state=done]) button { display: none; }
      :host([data-state=done]) [role=status]::before { content: "✓ "; color: var(--fgColor-success, #1a7f37); }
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
      this.fresh = new WeakSet();
      this.onNativeRefresh();
    };
    const sync = (action: Element | null) => {
      if (action !== this.action) {
        // GitHub offers an update, or re-renders its Refresh control, as it may
        // for newer commits: every file may be behind again.
        if (action) this.fresh = new WeakSet();
        this.action?.removeEventListener("click", nativeRefresh, true);
        this.action = action;
        this.revision++;
        action?.addEventListener("click", nativeRefresh, true);
        this.status.textContent = "";
      }
      if (!action || !renderedFiles(this.doc).length) return this.host.remove();
      if (action.nextElementSibling !== this.host) action.after(this.host);
      // Offer the button only while the file in view may be behind; keep the
      // result of the last refresh in view until it fades.
      const root = readingFile(this.doc);
      const upToDate = !!root && this.fresh.has(articleOf(root));
      this.host.style.display = upToDate && this.host.dataset.state !== "done" ? "none" : "";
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
    // Scrolling to another file decides whether the button is offered.
    this.doc.addEventListener("scroll", schedule, { passive: true, capture: true });
    this.scheduleSync = schedule;
  }

  /** Show the result briefly in place of the button, then hide both. */
  private showDone(): void {
    clearTimeout(this.doneTimer);
    this.host.dataset.state = "done";
    this.doneTimer = setTimeout(() => {
      delete this.host.dataset.state;
      this.status.textContent = "";
      this.scheduleSync();
    }, DONE_MS);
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
    clearTimeout(this.doneTimer);
    delete this.host.dataset.state;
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
      this.fresh.add(next);
      const count = next.querySelectorAll("[data-margink-changed]").length;
      status.textContent = count ? `Updated · ${count} changed ${count === 1 ? "block" : "blocks"}` : "Markdown up to date";
      this.showDone();
      restore();
      paintChangedMarks(root);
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
