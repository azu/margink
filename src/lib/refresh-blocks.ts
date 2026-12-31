import { LINE_BLOCKS, SELECTORS } from "./rendered";

const IGNORED = `${SELECTORS.removed}, [data-margink-ui], .anchor, svg, script, style`;
const CHANGED = "data-margink-changed";

/** GitHub rewrites relative references to include the current commit. */
function reference(url: string | null): string {
  return (url ?? "").replace(/(\/(?:blob|raw)\/|^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/)[\da-f]{40,64}\//i, "$1");
}

/** Compare the head side of each block, independent of GitHub's diff wrappers. */
function keyOf(block: Element): string {
  function content(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    // In particular, nested list items and paragraphs get their own dots.
    if (el !== block && el.matches(`${IGNORED}, ${LINE_BLOCKS}`)) return "";
    if (el.tagName === "IMG") return `\0img:${el.getAttribute("alt") ?? ""}\0${reference(el.getAttribute("src"))}\0`;
    if (el.matches('input[type="checkbox"]')) return (el as HTMLInputElement).checked ? "[x]" : "[ ]";
    const text = Array.from(el.childNodes, content).join("");
    // Separate cell boundaries and semantic formatting from literal text.
    if (el.tagName === "A" && text) return `\0a:${reference(el.getAttribute("href"))}\0${text}\0`;
    if (el.tagName === "BR") return "\0br\0";
    if (text && el.matches("td, th, strong, em, code")) return `\0${el.tagName}\0${text}\0`;
    return text;
  }

  const text = content(block);
  return text.trim() ? block.tagName + ":" + (block.tagName === "PRE" ? text : text.trim().replace(/\s+/g, " ")) : "";
}

function blocks(root: Element) {
  return Array.from(root.querySelectorAll(LINE_BLOCKS))
    .filter((el) => !el.closest(IGNORED))
    .map((el) => ({ el, key: keyOf(el) }))
    .filter(({ key }) => key);
}

/** Use the neighboring blocks to distinguish repetitions, then pair any remaining copies in order. */
function matchBlocks(current: Element, next: Element): Map<Element, Element> {
  next.querySelectorAll(`[${CHANGED}]`).forEach((el) => el.removeAttribute(CHANGED));
  const before = blocks(current);
  const after = blocks(next);
  const matches = new Map<Element, Element>();
  const used = new Set<Element>();
  for (const neighbor of [-1, 1, 0]) {
    const keyAt = (list: typeof before, i: number) =>
      neighbor ? JSON.stringify([list[i]!.key, list[i + neighbor]?.key]) : list[i]!.key;
    const available = new Map<string, Element[]>();
    for (let i = before.length - 1; i >= 0; i--) {
      const { el } = before[i]!;
      if (used.has(el)) continue;
      const key = keyAt(before, i);
      if (!available.has(key)) available.set(key, []);
      available.get(key)!.push(el);
    }
    after.forEach(({ el }, i) => {
      if (matches.has(el)) return;
      const old = available.get(keyAt(after, i))?.pop();
      if (old) {
        matches.set(el, old);
        used.add(old);
      }
    });
  }
  for (const { el } of after) if (!matches.has(el)) el.setAttribute(CHANGED, "");
  return matches;
}

function scrollParent(el: Element): Element {
  const doc = el.ownerDocument;
  for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /^(auto|scroll|overlay)$/.test(doc.defaultView!.getComputedStyle(p).overflowY)) return p;
  }
  return doc.scrollingElement ?? doc.documentElement;
}

/** A closed disclosure can hide the reading position or move everything below it. */
function keepDisclosures(current: Element, next: Element): void {
  const states = new Map<string, boolean[]>();
  const summary = (el: Element) => el.querySelector(":scope > summary")?.textContent?.trim() ?? "";
  for (const el of current.querySelectorAll("details")) {
    const key = summary(el);
    if (!states.has(key)) states.set(key, []);
    states.get(key)!.push(el.open);
  }
  for (const el of next.querySelectorAll("details")) {
    const open = states.get(summary(el))?.shift();
    if (open !== undefined) el.open = open;
  }
}

/** Call the returned function immediately after swapping the two documents. */
export function prepareRefresh(current: Element, next: Element): () => void {
  keepDisclosures(current, next);
  const matches = matchBlocks(current, next);
  const scroller = scrollParent(current);
  const original = scroller.scrollTop;
  const view = current.ownerDocument.defaultView!;
  const bounds = scroller === current.ownerDocument.documentElement ? null : scroller.getBoundingClientRect();
  const middle = (Math.max(0, bounds?.top ?? 0) + Math.min(view.innerHeight, bounds?.bottom ?? view.innerHeight)) / 2;
  let anchor: Element | undefined;
  let top = 0;
  let distance = Infinity;
  for (const [el, old] of matches) {
    const rect = old.getBoundingClientRect();
    if (!rect.height) continue;
    const gap = Math.max(0, rect.top - middle, middle - rect.bottom);
    // A parent item's rectangle can span its entire nested list.
    if (gap < distance || (gap === distance && anchor?.contains(el))) {
      anchor = el;
      top = rect.top;
      distance = gap;
    }
  }
  if (!anchor) return () => {
    scroller.scrollTop = original;
  };

  const target = anchor;
  // The summary itself may have changed while the passage inside survived.
  for (let details = target.closest("details"); details; details = details.parentElement?.closest("details") ?? null) {
    details.open = true;
  }
  function restore() {
    const rect = target.getBoundingClientRect();
    if (rect.height) scroller.scrollTop += rect.top - top;
    else scroller.scrollTop = original;
  }
  return () => {
    restore();
    // Images above the passage may change its position after the first layout.
    // Once the reviewer scrolls, never pull them back to the old position.
    let last = scroller.scrollTop;
    function onLoad() {
      if (!target.isConnected || scroller.scrollTop !== last) return;
      restore();
      last = scroller.scrollTop;
    }
    for (const image of next.querySelectorAll("img")) {
      if (image.complete || !(image.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      image.addEventListener("load", onLoad, { once: true });
      image.addEventListener("error", onLoad, { once: true });
    }
  };
}
