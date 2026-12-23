import { describe, expect, it } from "vitest";
import { parseResponseText } from "./responseParser";
import { BUILTIN_RESPONSE_PARSERS } from "../server/services/ResponseParserStore";

describe("response parser", () => {
  it("turns heartbeat XML into declared fields", () => {
    const parsed = parseResponseText(`\n<heartbeat>\n  <automationid>job-1</automationid>\n  <decision>DONT_NOTIFY</decision>\n  <message>09:06 生产网关健康，订单链路正常。</message>\n</heartbeat>`, BUILTIN_RESPONSE_PARSERS);
    expect(parsed?.parser.id).toBe("builtin-heartbeat");
    expect(parsed?.fields.map(field => [field.label, field.value])).toEqual([
      ["自动化任务", "job-1"],
      ["通知决策", "DONT_NOTIFY"],
      ["消息", "09:06 生产网关健康，订单链路正常。"]
    ]);
  });

  it("leaves unmatched content to markdown", () => {
    expect(parseResponseText("<other><message>hello</message></other>", BUILTIN_RESPONSE_PARSERS)).toBeNull();
  });

  it("decodes XML entities and rejects missing required fields", () => {
    const parser = [{ ...BUILTIN_RESPONSE_PARSERS[0]!, fields: [{ tag: "message", label: "消息", required: true }] }];
    expect(parseResponseText("<heartbeat><message>A &amp; B</message></heartbeat>", parser)?.fields[0]?.value).toBe("A & B");
    expect(parseResponseText("<heartbeat><decision>ok</decision></heartbeat>", parser)).toBeNull();
  });
});
