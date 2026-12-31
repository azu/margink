import type { FetchLike } from "./comparison";
import { findInJson, isRecord, PAGE_HEADERS } from "./json";
import { pullPath, type PullRef } from "./pull";

/** Request the rendered comparison for exactly the head used to resolve comments. */
export async function loadRichDiff(pull: PullRef, path: string, headOid: string, doc: Document, fetchFn: FetchLike): Promise<Element> {
  const params = new URLSearchParams({ path, range: headOid });
  const res = await fetchFn(`${pullPath(pull)}/page_data/rich_diff?${params}`, {
    headers: PAGE_HEADERS,
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`GitHub returned ${res.status} for ${path}.`);
  const html = findInJson(await res.json().catch(() => null), (v) =>
    isRecord(v) && typeof v.proseDiffHtml === "string" ? v.proseDiffHtml : undefined,
  );
  const missing = `GitHub did not return a rendered Markdown diff for ${path}.`;
  if (!html) throw new Error(missing);

  // A template keeps the response inert, including scripts, images and custom elements.
  const template = doc.createElement("template");
  template.innerHTML = html;
  const articles = template.content.querySelectorAll("article.markdown-body");
  if (articles.length !== 1) throw new Error(missing);
  const article = copyElement(articles[0]!, doc);
  if (!article.textContent?.trim() && !article.querySelector("img[src], hr")) throw new Error(missing);
  return article;
}

const TAGS = new Set(`p h1 h2 h3 h4 h5 h6 blockquote ul ol li dl dt dd pre code kbd samp var div span br hr wbr
  a img strong b em i s u sub sup del ins mark small abbr details summary table thead tbody tfoot tr td th caption
  section article figure figcaption ruby rt rp bdi bdo q cite time`.split(/\s+/));
const WRAPPERS = new Set(["markdown-accessiblity-table", "markdown-accessibility-table", "g-emoji", "math-renderer", "picture"]);
const ATTRS = new Set(["title", "dir", "lang", "align", "alt", "width", "height", "loading", "colspan", "rowspan", "scope", "start", "open", "aria-label"]);
const PROSE_CLASS = /^(added|removed|changed|highlight|contains-task-list|task-list-item|emoji|anchor|heading-element|entry-content|container-lg|(?:pl|highlight|language|rich-diff|markdown)-[\w-]+)$/;

/** Rebuild document markup only. Never adopt GitHub's scripts, event handlers or UI hooks. */
function copyElement(from: Element, doc: Document): Element {
  const to = doc.createElement(from.localName);
  for (const { name, value } of from.attributes) {
    if (ATTRS.has(name)) to.setAttribute(name, value);
    if (name === "id" && value.startsWith("user-content-")) to.id = value;
    if ((to.localName === "a" && name === "href") || (to.localName === "img" && name === "src")) {
      const url = URL.parse(value, doc.baseURI);
      if (url && (/^https?:$/.test(url.protocol) || (to.localName === "a" && url.protocol === "mailto:"))) to.setAttribute(name, value);
    }
  }
  for (const cls of from.classList) {
    if (PROSE_CLASS.test(cls)) to.classList.add(cls);
  }
  copyChildren(from, to);
  return to;
}

function copyChildren(from: Element, to: Element): void {
  const doc = to.ownerDocument;
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      to.append(node.textContent!);
      continue;
    }
    if (!(node instanceof HTMLElement)) continue;
    const tag = node.localName;
    if (TAGS.has(tag)) to.append(copyElement(node, doc));
    else if (WRAPPERS.has(tag)) copyChildren(node, to);
    else if (tag === "input" && node.getAttribute("type") === "checkbox") {
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.disabled = true;
      checkbox.checked = node.hasAttribute("checked");
      checkbox.className = "task-list-item-checkbox";
      to.append(checkbox);
    }
  }
}
