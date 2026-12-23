import type { ResponseParserConfig } from "../shared/models";

export type ParsedResponse = {
  parser: ResponseParserConfig;
  fields: Array<{ tag: string; label: string; render: "text" | "badge" | "datetime" | "multiline"; value: string }>;
};

export function parseResponseText(text: string, parsers: ResponseParserConfig[]): ParsedResponse | null {
  for (const parser of parsers) {
    if (!parser.enabled || parser.format !== "xml") continue;
    const root = extractTag(text, parser.rootTag);
    if (root === null) continue;
    const fields = parser.fields.map(field => ({
      tag: field.tag,
      label: field.label,
      render: field.render ?? "text",
      value: extractTag(root, field.tag) ?? ""
    }));
    if (parser.fields.some(field => field.required !== false && !fields.find(item => item.tag === field.tag)?.value)) continue;
    return { parser, fields };
  }
  return null;
}

function extractTag(source: string, tag: string): string | null {
  const safeTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`<${safeTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${safeTag}>`, "i"));
  return match ? decodeXml(match[1]!.trim()) : null;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
