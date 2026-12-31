// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { loadRichDiff } from "../src/github/rich-diff";

const pull = { owner: "o", repo: "r", number: 1 };
const path = "docs/a #?&日本語.md";
const head = "c".repeat(40);
const render = (html: string) => loadRichDiff(pull, path, head, document, async () => Response.json({ proseDiffHtml: html }));

describe("rendered Markdown refresh", () => {
  it("loads only the requested path and revision and preserves rendered diff markup", async () => {
    const proseDiffHtml = `<article class="markdown-body entry-content container-lg">
      <ins><p class="rich-diff-level-zero">Added</p></ins><del>Removed</del>
      <markdown-accessiblity-table><table><tr><td align="right">Example</td></tr></table></markdown-accessiblity-table>
      <pre><code><span class="pl-k">let</span></code></pre>
      <a href="../guide.md">Guide</a><img src="https://github.com/icon.png" alt="icon">
      <input type="checkbox" checked>
    </article>`;
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ proseDiffHtml }));
    const article = await loadRichDiff(pull, path, head, document, fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, options] = fetchFn.mock.calls[0]!;
    expect(url).toBe(`/o/r/pull/1/page_data/rich_diff?${new URLSearchParams({ path, range: head })}`);
    expect(options).toMatchObject({ credentials: "same-origin", mode: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
    expect(article.isConnected).toBe(false);
    expect(article.matches("article.markdown-body")).toBe(true);
    expect(article.querySelector("ins > p.rich-diff-level-zero")?.textContent).toBe("Added");
    expect(article.querySelector("del")?.textContent).toBe("Removed");
    expect(article.querySelector("table td[align=right]")?.textContent).toBe("Example");
    expect(article.querySelector("pre code .pl-k")?.textContent).toBe("let");
    expect(article.querySelector("a")?.getAttribute("href")).toBe("../guide.md");
    expect(article.querySelector("img")?.getAttribute("alt")).toBe("icon");
    expect(article.querySelector("input")).toMatchObject({ checked: true, disabled: true });
  });

  it("keeps only document content, without active markup or extension hooks", async () => {
    const article = await render(`<button>Other UI</button><article class="markdown-body" onclick="run()">
      <div class="added js-action" style="position:fixed" data-margink-ui="comment-box" is="some-widget">
        <script>run()</script><style>body { display: none }</style><iframe srcdoc="hidden"></iframe>
        <a href="java&#10;script:run()" onclick="run()">Link</a><img src="data:text/html,unsafe" onerror="run()">
        <svg><script>run()</script></svg><form><input autofocus></form><some-widget></some-widget>
      </div></article>`);
    expect(article.textContent?.trim()).toBe("Link");
    expect(article.querySelector("div")?.className).toBe("added");
    expect(article.hasAttribute("onclick")).toBe(false);
    expect(article.querySelector("script, style, iframe, svg, form, input, some-widget, [is], [onclick], [style], [onerror], [href], [src], [data-margink-ui]")).toBeNull();
  });

  it("rejects missing, empty, or ambiguous Markdown instead of clearing the display", async () => {
    const body = '<article class="markdown-body">body</article>';
    for (const html of ["", "<p>Sign in</p>", '<article class="markdown-body"><script>run()</script></article>', body + body]) {
      await expect(render(html)).rejects.toThrow("rendered Markdown");
    }
    await expect(loadRichDiff(pull, path, head, document, async () => new Response(body))).rejects.toThrow("rendered Markdown");
    await expect(loadRichDiff(pull, path, head, document, async () => new Response("", { status: 504 }))).rejects.toThrow("504");
  });
});
