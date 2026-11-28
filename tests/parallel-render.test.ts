import { afterEach, describe, expect, it, vi } from "vitest";
const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
import { state } from "../src/state";
import { renderItemDetail } from "../src/ui/render";

const item = (translated: string, md = "An article with formatted content."): any => ({
  id: 1, subscription_id: 1, title: "Formatted article", link: "https://example.com/article",
  content_md: md, description: null, is_read: true, is_favorite: false,
  is_read_later: false, is_ignored: false, published_at: null, tags: null,
  translated_content: translated,
});

const pair = (original: string, translated: string) =>
  `<div class="translation-paragraph"><div class="paragraph-original">${original}</div>` +
  `<div class="paragraph-translated">${translated}</div></div>`;

function renderTranslation(article: ReturnType<typeof item>) {
  document.body.innerHTML = '<div id="detail-content"></div>';
  state.selectedItem = article;
  state.translationStateByItemId.set(article.id, {
    useTranslation: true, inProgressContent: null, abortController: null,
    hasError: false, errorMessage: null,
  });
  renderItemDetail(article);
  return document.querySelector(".bilingual-content")!;
}

describe("parallel layout with formatted originals", () => {
  afterEach(() => {
    state.translationStateByItemId.clear();
    state.selectedItem = null;
    document.body.replaceChildren();
  });

  it("normalizes bare pairs and keeps formatted blocks inside their grid cells", () => {
    const fixture = '<div class="bilingual-content">' +
      '<div class="paragraph-original">bare original</div><div class="paragraph-translated">裸对译文</div>' +
      pair("## Metrics\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", "指标表") +
      pair('```rust\nfn main() { println!("a long code line"); }\n```', "代码") +
      pair("- one\n- two", "列表") +
      pair("![chart](https://example.com/chart.png)", "") + "</div>";
    const bi = renderTranslation(item(fixture));

    expect(bi.classList.contains("parallel")).toBe(true);
    const rows = bi.querySelectorAll(".translation-paragraph");
    expect(rows.length).toBe(5);
    rows.forEach((row) => {
      expect(Array.from(row.children).map((el) => el.className)).toEqual([
        "paragraph-original", "paragraph-translated",
      ]);
    });
    for (const selector of ["table", "pre", "ul", "img", "h2"]) {
      const formatted = bi.querySelector(`.paragraph-original ${selector}`);
      expect(formatted).toBeTruthy();
      expect(formatted!.closest(".paragraph-original")!.parentElement!.className)
        .toBe("translation-paragraph");
    }
    expect(rows[4].querySelector(".paragraph-original img")?.getAttribute("src"))
      .toBe("https://example.com/chart.png");
    expect(rows[4].querySelector(".paragraph-translated")?.textContent).toBe("");
  });

  it("renders escaped originals and translated code from the backend", () => {
    const figure = pair('&lt;img src="https://example.com/chart.png" alt="Chart"&gt;', "");
    const code = pair("Returns `Option&lt;Vec&lt;String&gt;&gt;` if x &lt; y.",
      "<p>当 x &lt; y 时返回 Option&lt;Vec&lt;String&gt;&gt;。</p>");
    const bi = renderTranslation(item(figure + code));
    expect(bi.querySelectorAll(".translation-paragraph")).toHaveLength(2);
    expect(bi.querySelector(".paragraph-original img")?.getAttribute("src"))
      .toBe("https://example.com/chart.png");
    expect(bi.querySelector(".paragraph-original code")?.textContent).toBe("Option<Vec<String>>");
    expect(bi.querySelectorAll(".paragraph-translated")[1].textContent)
      .toBe("当 x < y 时返回 Option<Vec<String>>。");
  });

  it("preserves source text and both translations through Markdown and HTML rendering", () => {
    const prose = "The first paragraph has **important words** and `inline_code`.";
    const quote = "> The second paragraph is a quoted conclusion.";
    const html = pair(prose, "第一段有重要词语和代码。") + pair(quote, "第二段是引用的结论。");
    const bi = renderTranslation(item(html, `${prose}\n\n${quote}`));
    const originals = bi.querySelectorAll(".paragraph-original");
    const translations = bi.querySelectorAll(".paragraph-translated");
    expect(originals.length).toBe(2);
    expect(translations.length).toBe(2);
    expect(originals[0].textContent).toContain("The first paragraph has important words and inline_code.");
    expect(originals[0].querySelector("strong")?.textContent).toBe("important words");
    expect(originals[0].querySelector("code")?.textContent).toBe("inline_code");
    expect(originals[1].querySelector("blockquote")?.textContent).toContain("The second paragraph is a quoted conclusion.");
    expect(translations[0].textContent).toContain("第一段有重要词语和代码。");
    expect(translations[1].textContent).toContain("第二段是引用的结论。");
  });
});
