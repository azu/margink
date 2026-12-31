// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { prepareRefresh } from "../src/lib/refresh-blocks";

function setup(before: string, after: string) {
  document.body.innerHTML = `<section><article class="markdown-body">${before}</article></section>`;
  const current = document.querySelector("article")!;
  const next = document.createElement("article");
  next.innerHTML = after;
  return { current, next, container: document.querySelector("section")! };
}

function marked(el: Element) {
  return Array.from(el.querySelectorAll("[data-margink-changed]"));
}

describe("changes since the last Markdown refresh", () => {
  it("compares the head text, ignoring old additions, removed blocks, and Margink cards", () => {
    const { current, next } = setup(
      '<h1 class="added">Title</h1><p>Read <del>old</del><ins>this</ins>.</p><p>Still<span data-margink-ui="posted-comment">Posted</span> here.</p><p>Gone</p>',
      '<ins><h1>Title</h1></ins><p>Read this.</p><p>Still here.</p><p class="removed">Gone</p><p><del>Also gone</del></p><p><ins>New</ins></p>',
    );
    const text = next.textContent;
    prepareRefresh(current, next);
    expect(marked(next)).toEqual([next.lastElementChild]);
    expect(next.textContent).toBe(text);
    expect(current.textContent).toContain("Posted");
  });

  it("marks just the new occurrence of repeated text, then drops the old dot", () => {
    const { current, next } = setup(
      "<p>Same</p><h2>Section</h2><p>Same</p>",
      "<p>Same</p><p>Same</p><h2>Section</h2><p>Same</p>",
    );
    prepareRefresh(current, next);
    expect(marked(next)).toEqual([next.children[1]]);
    current.replaceWith(next);
    const latest = next.cloneNode(true) as Element;
    latest.querySelector("h2")!.textContent = "Edited";
    prepareRefresh(next, latest);
    expect(marked(latest)).toEqual([latest.querySelector("h2")]);
    expect(marked(next)).toHaveLength(1);
  });

  it("marks only the affected list item, row, checkbox and code block", () => {
    const { current, next } = setup(
      '<ul><li><p>Parent</p><ul><li>Before</li></ul></li><li><input type="checkbox">Task</li></ul><table><tr><td>a</td><td>bc</td></tr></table><pre><code>  line</code></pre>',
      '<ul><li><p>Parent</p><ul><li>After</li></ul></li><li><input type="checkbox" checked>Task</li></ul><table><tr><td>ab</td><td>c</td></tr></table><pre><code> line</code></pre>',
    );
    prepareRefresh(current, next);
    expect(marked(next).map((el) => [el.tagName, el.textContent])).toEqual([
      ["LI", "After"], ["LI", "Task"], ["TR", "abc"], ["PRE", " line"],
    ]);
  });

  it("distinguishes identical paragraphs in different sections even when both ends change", () => {
    const { current, next } = setup(
      "<h1>Title</h1><h2>A</h2><p>Same</p><h2>B</h2><p>Same</p><p>End</p>",
      "<h1>Updated</h1><p>Same</p><h2>A</h2><p>Same</p><h2>B</h2><p>Same</p><p>New end</p>",
    );
    prepareRefresh(current, next);
    expect(marked(next)).toEqual([next.firstElementChild, next.children[1], next.lastElementChild]);
  });

  it("ignores commit rewrites in GitHub links and images but detects a changed destination", () => {
    const markup = (oid: string, to: string) => `<p><a href="/o/r/blob/${oid}/a.md">A</a></p>
      <p><img src="https://raw.githubusercontent.com/o/r/${oid}/logo.png" alt="logo"></p>
      <p><a href="${to}">More</a></p>`;
    const { current, next } = setup(markup("a".repeat(40), "./b.md"), markup("b".repeat(40), "./c.md"));
    prepareRefresh(current, next);
    expect(marked(next)).toEqual([next.lastElementChild]);
  });
});

function position(el: Element, y: number, height = 24) {
  el.getBoundingClientRect = () => new DOMRect(0, y, 300, height);
}

describe("reading position", () => {
  it("keeps the same paragraph in view after a large insertion above it", () => {
    const paragraphs = Array.from({ length: 70 }, (_, i) => `<p>Paragraph ${i + 1}</p>`).join("");
    const { current, next } = setup(paragraphs, "<p>Inserted</p>".repeat(15) + paragraphs);
    const scroller = document.documentElement;
    scroller.scrollTop = 1200;
    for (const article of [current, next]) {
      [...article.children].forEach((el, i) => {
        el.getBoundingClientRect = () => new DOMRect(0, i * 52 - scroller.scrollTop, 400, 40);
      });
    }
    const top = current.children[30]!.getBoundingClientRect().top;
    const restore = prepareRefresh(current, next);
    current.replaceWith(next);
    restore();
    expect(next.children[45]!.getBoundingClientRect().top).toBe(top);
    expect(marked(next)).toHaveLength(15);
  });

  it("keeps disclosures open around the reading position even if the summary changed", () => {
    const { current, next } = setup(
      "<details><summary>A</summary><p>Hidden</p></details><details open><summary>B</summary><p>Reading</p></details>",
      "<details open><summary>A</summary><p>Hidden</p></details><details><summary>Edited</summary><p>Reading</p></details>",
    );
    position(current.querySelector("details[open] p")!, 370);
    prepareRefresh(current, next);
    expect([...next.querySelectorAll("details")].map(el => el.open)).toEqual([false, true]);
  });

  it("uses the nested item at the reading position, not its parent", () => {
    const { current, next } = setup(
      "<ul><li>A<ul><li>B</li></ul></li></ul>",
      "<ul><li>A<ul><li>Added</li><li>B</li></ul></li></ul>",
    );
    document.documentElement.scrollTop = 100;
    position(current.querySelector("li")!, 140, 420);
    position(current.querySelector("li li")!, 380);
    const restore = prepareRefresh(current, next);
    current.replaceWith(next);
    position(next.querySelector("li")!, 140, 480);
    position(next.querySelector("li li:last-child")!, 440);
    restore();
    expect(document.documentElement.scrollTop).toBe(160);
  });

  it("keeps the passage nearest the middle of a nested scrolling viewport at the same height", () => {
    const { current, next, container } = setup("<p>Here</p><p>Below</p>", "<p>Added</p><p>Here</p><p>Below</p>");
    Object.defineProperties(container, { clientHeight: { value: 200 }, scrollHeight: { value: 1200 } });
    container.style.overflowY = "auto";
    container.scrollTop = 100;
    position(container, 80, 200);
    position(current.children[0]!, 170);
    position(current.children[1]!, 380);
    const restore = prepareRefresh(current, next);
    current.replaceWith(next);
    position(next.children[1]!, 240);
    position(next.children[2]!, 540);
    restore();
    expect(container.scrollTop).toBe(170);
  });

  it("uses a nearby surviving passage, then accounts for images until the reader scrolls", () => {
    const { current, next } = setup("<p>Lost</p><p>Next</p>", '<p><img src="/a"><img src="/b"></p><p>Next</p>');
    const scroller = document.documentElement;
    scroller.scrollTop = 150;
    position(current.children[0]!, 380);
    position(current.children[1]!, 410);
    const restore = prepareRefresh(current, next);
    current.replaceWith(next);
    position(next.children[1]!, 400);
    restore();
    expect(scroller.scrollTop).toBe(140);
    position(next.children[1]!, 490);
    next.querySelectorAll("img")[0]!.dispatchEvent(new Event("load"));
    expect(scroller.scrollTop).toBe(220);
    scroller.scrollTop = 300;
    next.querySelectorAll("img")[1]!.dispatchEvent(new Event("load"));
    expect(scroller.scrollTop).toBe(300);
  });

  it("falls back to the old scroll offset when no passage survived", () => {
    const { current, next } = setup("<p>Gone</p>", "<p>Other</p>");
    document.documentElement.scrollTop = 190;
    const restore = prepareRefresh(current, next);
    current.replaceWith(next);
    document.documentElement.scrollTop = 110;
    restore();
    expect(document.documentElement.scrollTop).toBe(190);
  });
});
