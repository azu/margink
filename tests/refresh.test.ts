// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://github.com/o/r/pull/1/changes"}
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadComparison } from "../src/github/comparison";
import { Controller } from "../src/ui/controller";

const before = "a".repeat(40);
const first = "b".repeat(40);
const latest = "c".repeat(40);
const path = "docs/guide.md";
const route = "/o/r/pull/1/changes";
const comparison = (headOid: string) => ({
  payload: { pullRequestsChangesRoute: {
    comparison: { fullDiff: { baseOid: before, headOid } },
    diffSummaries: [{ path, pathDigest: "aaaa" }, { path: "other.md", pathDigest: "bbbb" }],
  } },
});
const article = (html: string) => `<article class="markdown-body entry-content container-lg"><ins>${html}</ins></article>`;
const initial = article("<p>Above</p><p>Reading</p><p>Below</p>");
const updated = article("<p>Added</p><p>Above</p><p>Reading</p><p>Edited</p>");
const response = (html: string) => Response.json({ proseDiffHtml: html });
const notice = '<div role="alert">New commits were pushed. <button id="reload"><span>Refresh</span></button></div>';
const ui = () => document.querySelector('[data-margink-ui="refresh"]')?.shadowRoot;
const button = () => ui()!.querySelector("button")!;
const message = () => ui()!.querySelector("[role=status]")!.textContent;
const marked = () => [...document.querySelectorAll("[data-margink-changed]")].map(el => el.textContent);
const tick = () => new Promise(requestAnimationFrame);
const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const controller = new Controller(document, fetchFn);
let root: HTMLElement;

beforeAll(() => controller.start());
beforeEach(async () => {
  history.replaceState(null, "", route);
  fetchFn.mockReset().mockImplementation(async url => {
    if (url === route) return Response.json(comparison(latest));
    if (url.includes("/page_data/rich_diff?")) return response(updated);
    if (url === `/o/r/raw/${latest}/${path}`) return new Response("Added\nAbove\nReading\nEdited");
    if (url === "/o/r/pull/1/page_data/create_review_comment") return Response.json({ thread: {} });
    throw new Error("Unexpected request " + url);
  });
  document.body.innerHTML = `
    <script type="application/json">${JSON.stringify(comparison(first))}</script>
    <section id="diff-aaaa" role="region">
      <div data-diff-header-wrapper><h3><a href="#diff-aaaa"><code>\u200e${path}\u200e</code></a></h3></div>
      <div class="prose-diff position-relative"><div>${initial}</div></div>
    </section>
    <section id="diff-bbbb" data-path="other.md"><div class="prose-diff">${initial}</div></section>
    <section data-path="app.ts"><table class="diff-table"><tbody><tr>
      <td class="blob-num" data-line-number="3" id="diff-xR3"></td><td class="blob-code">code</td>
    </tr></tbody></table></section>`;
  root = document.querySelector(".prose-diff")!;
  root.getBoundingClientRect = () => new DOMRect(10, -120, 500, 1400);
  document.querySelector<HTMLElement>("#diff-bbbb .prose-diff")!.getBoundingClientRect = () => new DOMRect(0, 720, 500, 600);
  document.body.insertAdjacentHTML("afterbegin", notice);
  await vi.waitFor(() => expect(ui()).toBeTruthy());
});

describe("GitHub's pull request update notice", () => {
  it("supports an icon action described by the new-commit notice", async () => {
    document.querySelector("[role=alert]")!.outerHTML = `
      <div id="notice">This pull request has been updated.</div>
      <div><button aria-label="Refresh" aria-describedby="notice"></button></div>`;
    await vi.waitFor(() => expect(ui()?.host.previousElementSibling?.getAttribute("aria-label")).toBe("Refresh"));
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("supports the toolbar's Refresh link, which has no notice text beside it", async () => {
    document.querySelector("[role=alert]")!.outerHTML = `
      <section><h2 class="sr-only">Pull request toolbar</h2><div>
        <a data-component="Button" type="button" data-refresh-button-visible="true" aria-label="Refresh" href="${route}"><span>Refresh</span></a>
        <span>0 / 5 viewed</span></div></section>`;
    await vi.waitFor(() => expect(ui()?.host.previousElementSibling?.getAttribute("data-refresh-button-visible")).toBe("true"));
    document.querySelector("[data-refresh-button-visible]")!.setAttribute("data-refresh-button-visible", "false");
    await vi.waitFor(() => expect(ui()).toBeFalsy());
    document.querySelector("[data-refresh-button-visible]")!.setAttribute("data-refresh-button-visible", "true");
    await vi.waitFor(() => expect(ui()).toBeTruthy());
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("only adds a manual action, leaves GitHub's button alone and handles a replacement notice", async () => {
    expect(button().textContent).toBe("Refresh Markdown");
    const native = vi.fn();
    document.querySelector("#reload")!.addEventListener("click", native);
    document.querySelector<HTMLElement>("#reload")!.click();
    expect(native).toHaveBeenCalledOnce();
    document.querySelector("[role=alert]")!.remove();
    document.body.insertAdjacentHTML("afterbegin", `
      <div class="js-stale-session-flash">New changes. <a href="">Reload</a> to refresh your session.</div>
      <div role="alert">Could not load files. <button>Reload</button></div>
      <div class="markdown-body">New commits <a href="#">Refresh</a></div>`);
    await tick();
    expect(ui()).toBeFalsy();
    document.body.insertAdjacentHTML("afterbegin", '<div hidden>This page is out of date. <a href="">Reload</a> to see the latest.</div>');
    await tick();
    expect(ui()).toBeFalsy();
    document.querySelector("div[hidden]")!.removeAttribute("hidden");
    await vi.waitFor(() => expect(ui()).toBeTruthy());
    expect(document.querySelectorAll('[data-margink-ui="refresh"]')).toHaveLength(1);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("leaves single-commit views, source-only views and other PR tabs alone", async () => {
    for (const url of [route + "/abcd", route + "?range=abcd", "/o/r/pull/1"]) {
      history.replaceState(null, "", url);
      document.body.append(document.createElement("span"));
      await vi.waitFor(() => expect(ui()).toBeFalsy());
    }
    history.replaceState(null, "", "/o/r/pull/1/files");
    document.querySelectorAll(".prose-diff").forEach(el => el.remove());
    await tick();
    expect(ui()).toBeFalsy();
    document.querySelector("#diff-aaaa")!.append(root);
    await vi.waitFor(() => expect(ui()).toBeTruthy());
  });
});

describe("refresh in place", () => {
  it("does not infer the version of an outdated source diff from a newer head", async () => {
    document.querySelector('script[type="application/json"]')!.remove();
    const pull = { owner: "o", repo: "r", number: 1 };
    await expect(loadComparison(pull, document, fetchFn, true)).rejects.toThrow("displayed version");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("defers to a native refresh started while Markdown is loading", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    fetchFn.mockResolvedValueOnce(Response.json(comparison(latest))).mockReturnValueOnce(promise);
    button().click();
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2));
    document.querySelector<HTMLButtonElement>("#reload")!.click();
    resolve(response(updated));
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    expect(root.textContent).not.toContain("Edited");
  });

  it("renders the latest source again when GitHub does not support rich diffs", async () => {
    root.className = "";
    root.setAttribute("data-margink-rendered", "head");
    root.innerHTML = '<article class="markdown-body"><p>Reading</p><p>Below</p></article>';
    const fallbackOid = "d".repeat(40);
    fetchFn.mockResolvedValueOnce(Response.json(comparison(fallbackOid))).mockResolvedValueOnce(
      new Response("Added\n\nReading\n\nEdited\n\n<script>alert(1)</script>"),
    );
    button().click();
    await vi.waitFor(() => expect(marked()).toEqual(["Added", "Edited"]));
    expect(fetchFn.mock.calls.map(call => call[0])).toEqual([route, `/o/r/raw/${fallbackOid}/${path}`]);
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector(".markdown-body")?.textContent).toContain("Reading");
  });

  it("keeps the file when it has disappeared from the comparison", async () => {
    const payload = comparison(latest);
    payload.payload.pullRequestsChangesRoute.diffSummaries.shift();
    fetchFn.mockResolvedValueOnce(Response.json(payload));
    button().click();
    await vi.waitFor(() => expect(message()).toContain("file not found"));
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(root.textContent).toContain("Reading");
  });

  it("replaces only the current document and marks edits since the last successful display", async () => {
    const other = document.querySelector("#diff-bbbb article");
    const old = root.querySelector("article");
    const reload = document.querySelector("#reload");
    button().click();
    button().click();
    await vi.waitFor(() => expect(marked()).toEqual(["Added", "Edited"]));
    expect(old!.isConnected).toBe(false);
    expect(document.querySelector("#diff-bbbb article")).toBe(other);
    expect(document.querySelector("#reload")).toBe(reload);
    expect(fetchFn.mock.calls.map(call => call[0])).toEqual([route, `/o/r/pull/1/page_data/rich_diff?path=docs%2Fguide.md&range=${latest}`]);
    expect(fetchFn.mock.calls[0]![1]?.cache).toBe("no-store");
    expect(location.pathname).toBe(route);
    button().click();
    await vi.waitFor(() => expect(message()).toBe("Markdown up to date"));
    expect(marked()).toEqual([]);
  });

  it("marks changed blocks, shows the result in place of the button, then offers it only for a file still behind", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const host = () => document.querySelector<HTMLElement>('[data-margink-ui="refresh"]')!;
      button().click();
      await vi.waitFor(() => expect(message()).toContain("Updated · 2 changed blocks"));
      expect(root.querySelectorAll('[data-margink-ui="changed-marks"] > div')).toHaveLength(2);
      expect(host().dataset.state).toBe("done");
      expect(host().style.display).toBe("");
      vi.advanceTimersByTime(5000);
      await vi.waitFor(() => expect(host().style.display).toBe("none"));
      expect(message()).toBe("");
      // Another Markdown file, not refreshed yet, comes into view.
      root.getBoundingClientRect = () => new DOMRect(10, -2000, 500, 100);
      document.dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(host().style.display).toBe(""));
      root.getBoundingClientRect = () => new DOMRect(10, -120, 500, 1400);
      document.dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(host().style.display).toBe("none"));
      // GitHub re-renders its Refresh control, as it may for newer commits.
      const reload = document.querySelector("#reload")!;
      reload.replaceWith(reload.cloneNode(true));
      await vi.waitFor(() => expect(host().style.display).toBe(""));
      button().click();
      await vi.waitFor(() => expect(message()).toBe("Markdown up to date"));
      vi.advanceTimersByTime(5000);
      await vi.waitFor(() => expect(host().style.display).toBe("none"));
      // GitHub's own refresh makes every file a candidate again.
      document.querySelector<HTMLElement>("#reload")!.click();
      document.dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(host().style.display).toBe(""));
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a list item's mark where its nested list starts", async () => {
    const { paintChangedMarks } = await import("../src/ui/refresh");
    const doc = document.createElement("div");
    doc.innerHTML = '<article class="markdown-body"><ul><li data-margink-changed="">Prepare<ul><li>Install</li></ul></li></ul></article>';
    document.body.append(doc);
    const item = doc.querySelector("li")!;
    doc.getBoundingClientRect = () => new DOMRect(0, 0, 500, 200);
    item.getBoundingClientRect = () => new DOMRect(40, 10, 400, 60);
    item.querySelector("ul")!.getBoundingClientRect = () => new DOMRect(60, 35, 380, 35);
    paintChangedMarks(doc);
    const heights = () => [...doc.querySelectorAll<HTMLElement>('[data-margink-ui="changed-marks"] > div')].map(m => m.style.height);
    expect(heights()).toEqual(["25px"]);
    // Text after the nested list is the item's own content too.
    item.append("Restart");
    item.getBoundingClientRect = () => new DOMRect(40, 10, 400, 85);
    paintChangedMarks(doc);
    expect(heights()).toEqual(["25px", "25px"]);
    // A paragraph after the nested list is compared on its own.
    item.lastChild!.remove();
    item.insertAdjacentHTML("beforeend", "<p>Restart</p>");
    item.querySelector("p")!.getBoundingClientRect = () => new DOMRect(60, 70, 380, 25);
    paintChangedMarks(doc);
    expect(heights()).toEqual(["25px"]);
    // A quotation with its own text belongs to the item, as in the comparison.
    item.innerHTML = "<blockquote>New step</blockquote>";
    item.getBoundingClientRect = () => new DOMRect(40, 10, 400, 30);
    item.querySelector("blockquote")!.getBoundingClientRect = () => new DOMRect(60, 10, 380, 30);
    paintChangedMarks(doc);
    expect(heights()).toEqual(["30px"]);
    // An item holding only an image or a checkbox is still marked.
    for (const html of ['<img src="new.png" alt="">', '<input type="checkbox" disabled>']) {
      item.innerHTML = html;
      item.getBoundingClientRect = () => new DOMRect(40, 10, 400, 30);
      paintChangedMarks(doc);
      expect(heights()).toEqual(["30px"]);
    }
  });

  it("does not reuse stale embedded data on failure, erase earlier marks, or reload on retry", async () => {
    button().click();
    await vi.waitFor(() => expect(marked()).toHaveLength(2));
    const current = root.querySelector("article");
    fetchFn.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(comparison(latest))).mockResolvedValueOnce(new Response("", { status: 504 }));
    button().click();
    await vi.waitFor(() => expect(message()).toContain("could not read"));
    button().click();
    await vi.waitFor(() => expect(message()).toContain("504"));
    expect(marked()).toEqual(["Added", "Edited"]);
    expect(root.querySelector("article")).toBe(current);
    expect(button().disabled).toBe(false);
  });

  it("protects a draft started before or during the request", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    fetchFn.mockReturnValueOnce(promise);
    button().click();
    controller.startBlockDraft(root.querySelector("p")!, root);
    const input = root.querySelector('[data-margink-ui="comment-box"]')!.shadowRoot!.querySelector("textarea")!;
    input.value = "Keep my words";
    resolve(Response.json(comparison(latest)));
    await vi.waitFor(() => expect(message()).toContain("Finish"));
    const calls = fetchFn.mock.calls.length;
    button().click();
    expect(message()).toContain("Finish");
    expect(fetchFn).toHaveBeenCalledTimes(calls);
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("Keep my words");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    button().click();
    await vi.waitFor(() => expect(marked()).toHaveLength(2));
  });

  it("keeps an unfinished edit to a previously posted comment in view", async () => {
    const card = document.createElement("div");
    card.setAttribute("data-margink-ui", "posted-comment");
    const shadow = card.attachShadow({ mode: "open" });
    shadow.innerHTML = '<div data-editing><textarea>Editing</textarea></div>';
    root.querySelector("article")!.append(card);
    button().click();
    expect(message()).toContain("Finish");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(root.contains(card)).toBe(true);
  });

  it("discards responses if the reader changes the file view or leaves the PR", async () => {
    for (const change of [() => root.querySelector("article")!.replaceWith(root.querySelector("article")!.cloneNode(true)), () => history.pushState(null, "", "/o/r/pull/2/changes")]) {
      const { promise, resolve } = Promise.withResolvers<Response>();
      fetchFn.mockReturnValueOnce(promise);
      button().click();
      change();
      resolve(Response.json(comparison(latest)));
      await vi.waitFor(() => expect(button().disabled).toBe(false));
      expect(root.textContent).not.toContain("Edited");
    }
  });

  it("uses the refreshed version for new Markdown comments and keeps untouched code on its old version", async () => {
    button().click();
    await vi.waitFor(() => expect(marked()).toHaveLength(2));
    controller.startBlockDraft(root.querySelectorAll("p")[2]!, root);
    async function post() {
      const shadow = document.querySelector('[data-margink-ui="comment-box"]')!.shadowRoot!;
      const input = shadow.querySelector("textarea")!;
      input.dispatchEvent(new Event("beforeinput"));
      input.value = "Here";
      const confirm = shadow.querySelector<HTMLButtonElement>(".publish")!;
      await vi.waitFor(() => expect(confirm.disabled).toBe(false));
      confirm.click();
      await vi.waitFor(() => expect(input.isConnected).toBe(false));
      return JSON.parse(String(fetchFn.mock.calls.at(-1)![1]?.body));
    }
    expect(await post()).toMatchObject({ comparisonEndOid: latest, path, line: 3, text: "Here" });
    button().click();
    await vi.waitFor(() => expect(document.querySelector('details [data-margink-ui="posted-comment"]')).toBeTruthy());
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".blob-code")!);
    controller.armCodeDraft(range, true);
    expect(await post()).toMatchObject({ comparisonEndOid: first, path: "app.ts", line: 3 });
  });
});
