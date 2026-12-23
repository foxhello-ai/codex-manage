import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ResponseParserStore } from "./ResponseParserStore";

describe("ResponseParserStore", () => {
  it("keeps built-in rules, persists custom rules, and writes private files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-response-parser-"));
    const file = join(directory, "parsers.json");
    const store = new ResponseParserStore(file);
    expect((await store.list()).map(parser => parser.id)).toContain("builtin-heartbeat");
    const saved = await store.upsert({ name: "订单通知", enabled: true, format: "xml", rootTag: "order_notice", title: "订单通知", fields: [{ tag: "message", label: "消息", render: "multiline", required: true }] });
    expect(saved.id).toMatch(/^custom_/);
    expect((await store.list()).some(parser => parser.id === saved.id)).toBe(true);
    expect(JSON.parse(await readFile(file, "utf8")).parsers[0].fields[0].tag).toBe("message");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("does not allow deleting the built-in parser", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-response-parser-"));
    const store = new ResponseParserStore(join(directory, "parsers.json"));
    await expect(store.remove("builtin-heartbeat")).rejects.toThrow("内置解析器");
  });
});
