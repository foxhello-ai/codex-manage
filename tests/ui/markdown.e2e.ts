import { expect, test } from "@playwright/test";
import { installUiHarness, sessionId } from "./fixtures";

test("renders rich markdown, mermaid diagrams and copy actions without breaking mobile reading", async ({ page }) => {
  const h = await installUiHarness(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => undefined } });
  });
  await page.route(`**/api/sessions/${sessionId}?*`, async (route) => {
    const detail = structuredClone(h.getDetail(sessionId));
    const turn = detail.turns.at(-1)!;
    const answer = turn.items.find((item) => item.type === "agent_message" && item.phase === "final_answer");
    if (answer && answer.type === "agent_message") {
      answer.text = [
        "# 发布检查",
        "",
        "3. 构建前端",
        "4. 验证手机端",
        "",
        "- [x] Markdown 已加载",
        "- [ ] 等待远程主机验收",
        "",
        "| 项目 | 状态 | 备注 |",
        "| :--- | :---: | ---: |",
        "| Web | 通过 | 移动端 |",
        "| SSH | 待验收 | 远程会话 |",
        "",
        "```mermaid",
        "graph TD",
        "  A[手机浏览器] --> B[管理服务器]",
        "  B --> C[SSH 主机]",
        "```",
        "",
        "```ts",
        "const answer = '可复制的代码';",
        "```",
      ].join("\n");
    }
    await route.fulfill({ json: { session: detail } });
  });
  await page.goto(`/${sessionId}`);

  await expect(page.locator(".markdownContent h1")).toHaveText("发布检查");
  await expect(page.locator(".markdownContent ol")).toHaveAttribute("start", "3");
  await expect(page.locator(".taskListItem input[type=checkbox]")).toHaveCount(2);
  await expect(page.locator(".markdownTable")).toBeVisible();
  await expect(page.locator(".markdownTable th").nth(1)).toHaveCSS("text-align", "center");
  await expect(page.locator(".mermaidSvg svg")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("查看 Mermaid 源码")).toBeVisible();

  const code = page.locator(".markdownCode").last();
  await code.getByLabel("复制代码").click();
  await expect(code.getByText("已复制")).toBeVisible();
  await page.getByLabel("复制 Codex 回复").last().click();
  await expect(page.getByLabel("复制 Codex 回复").last()).toHaveText("已复制");
  await page.getByLabel("查看 Mermaid 源码").click();
  await expect(page.locator(".mermaidDiagram .markdownCode")).toBeVisible();
  await expect(page.getByLabel("收起 Mermaid 源码")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
