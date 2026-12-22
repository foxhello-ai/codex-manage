import { createElement, useEffect, useId, useRef, useState, type ElementType, type ReactNode } from "react";

export function MarkdownContent({ text }: { text: string }) {
  const blocks = parseMarkdownBlocks(text ?? "");
  return <div className="markdownContent">{blocks.map((block, index) => renderMarkdownBlock(block, index))}</div>;
}

type MarkdownListItem = { text: string; checked?: boolean };
type TableAlign = "left" | "center" | "right";
type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: "paragraph"; text: string }
  | { type: "code"; language: string | null; text: string }
  | { type: "quote"; text: string }
  | { type: "list"; ordered: boolean; start?: number; items: MarkdownListItem[] }
  | { type: "table"; headers: string[]; align: TableAlign[]; rows: string[][] }
  | { type: "rule" };

function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let index = 0;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed) { flushParagraph(); index += 1; continue; }

    const fence = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fence) {
      flushParagraph();
      const marker = fence[1]![0];
      const language = fence[2]!.trim().split(/\s+/)[0] || null;
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s*${marker}{3,}\\s*$`).test(lines[index]!)) {
        code.push(lines[index]!);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", language, text: code.join("\n") });
      continue;
    }

    const heading = trimmed.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading) {
      flushParagraph();
      const hashes = trimmed.match(/^#+/)![0].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level: hashes, text: heading[1]! });
      index += 1;
      continue;
    }
    if (/^(?:\*\s*){3,}$/.test(trimmed) || /^(?:-\s*){3,}$/.test(trimmed) || /^(?:_\s*){3,}$/.test(trimmed)) {
      flushParagraph(); blocks.push({ type: "rule" }); index += 1; continue;
    }

    if (trimmed.startsWith(">")) {
      flushParagraph();
      const quote: string[] = [];
      while (index < lines.length && (lines[index]!.trim().startsWith(">") || !lines[index]!.trim())) {
        if (!lines[index]!.trim()) { quote.push(""); index += 1; continue; }
        quote.push(lines[index]!.trim().replace(/^>\s?/, "")); index += 1;
      }
      blocks.push({ type: "quote", text: quote.join("\n").trimEnd() });
      continue;
    }

    if (isTableHeader(lines[index], lines[index + 1])) {
      flushParagraph();
      const headers = splitTableRow(lines[index]!);
      const align = splitTableRow(lines[index + 1]!).map(cell => tableAlignment(cell));
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.trim() && lines[index]!.includes("|")) {
        rows.push(splitTableRow(lines[index]!)); index += 1;
      }
      blocks.push({ type: "table", headers, align, rows });
      continue;
    }

    const listMatch = line.match(/^\s{0,3}([-+*]|(\d+)[.)])\s+(.*)$/);
    if (listMatch) {
      flushParagraph();
      const ordered = Boolean(listMatch[2]);
      const start = ordered ? Number(listMatch[2]) : undefined;
      const items: MarkdownListItem[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? "";
        const match = current.match(/^\s{0,3}([-+*]|(\d+)[.)])\s+(.*)$/);
        if (!match || Boolean(match[2]) !== ordered) break;
        const task = match[3]!.match(/^\[([ xX])\]\s+(.*)$/);
        const item: MarkdownListItem = task ? { text: task[2]!, checked: task[1]!.toLowerCase() === "x" } : { text: match[3]! };
        index += 1;
        const continuation: string[] = [];
        while (index < lines.length && /^\s{2,}\S/.test(lines[index]!) && !/^\s{0,3}(?:[-+*]|\d+[.)])\s+/.test(lines[index]!)) {
          continuation.push(lines[index]!.trim()); index += 1;
        }
        if (continuation.length) item.text += `\n${continuation.join("\n")}`;
        items.push(item);
      }
      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    paragraph.push(line);
    index += 1;
  }
  flushParagraph();
  return blocks.length ? blocks : [{ type: "paragraph", text }];
}

function isTableHeader(header: string | undefined, separator: string | undefined): boolean {
  if (!header?.includes("|") || !separator?.includes("|")) return false;
  const cells = splitTableRow(separator);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell.trim()));
}
function splitTableRow(line: string): string[] {
  const value = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return value.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, "|").trim());
}
function tableAlignment(cell: string): TableAlign {
  const value = cell.trim();
  if (value.startsWith(":") && value.endsWith(":")) return "center";
  if (value.endsWith(":")) return "right";
  return "left";
}

function renderMarkdownBlock(block: MarkdownBlock, index: number): ReactNode {
  switch (block.type) {
    case "heading": {
      const Heading = `h${block.level}` as ElementType;
      return createElement(Heading, { key: index }, renderInlineMarkdown(block.text));
    }
    case "code":
      return <CodeBlock key={index} language={block.language} text={block.text} />;
    case "quote": return <blockquote key={index}>{renderInlineMarkdown(block.text)}</blockquote>;
    case "rule": return <hr key={index} />;
    case "table":
      return <div className="markdownTableWrap" key={index}><table className="markdownTable"><thead><tr>{block.headers.map((cell, i) => <th key={i} style={{ textAlign: block.align[i] ?? "left" }}>{renderInlineMarkdown(cell)}</th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{block.headers.map((_, cellIndex) => <td key={cellIndex} style={{ textAlign: block.align[cellIndex] ?? "left" }}>{renderInlineMarkdown(row[cellIndex] ?? "")}</td>)}</tr>)}</tbody></table></div>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return <List key={index} start={block.ordered && block.start !== 1 ? block.start : undefined}>{block.items.map((item, itemIndex) => <li key={itemIndex} className={item.checked === undefined ? undefined : "taskListItem"}>{item.checked !== undefined ? <input type="checkbox" checked={item.checked} readOnly aria-label={item.checked ? "已完成" : "未完成"} /> : null}{renderInlineMarkdown(item.text)}</li>)}</List>;
    }
    case "paragraph": return <p key={index}>{renderInlineMarkdown(block.text)}</p>;
  }
}

function CodeBlock({ language, text, renderMermaid = true }: { language: string | null; text: string; renderMermaid?: boolean }) {
  if (renderMermaid && (language?.toLowerCase() === "mermaid" || language?.toLowerCase() === "mmd")) return <MermaidDiagram source={text} fallbackLanguage={language} />;
  return <div className="markdownCode"><div className="markdownCodeHeader"><span>{language || "代码"}</span><CopyTextControl text={text} ariaLabel="复制代码" /></div><pre tabIndex={0}><code>{text}</code></pre></div>;
}

export function CopyTextControl({ text, label = "复制", copiedLabel = "已复制", ariaLabel = label, className = "" }: { text: string; label?: string; copiedLabel?: string; ariaLabel?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!await copyMarkdownText(text)) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return <span className={`markdownCopyControl${className ? ` ${className}` : ""}`} role="button" tabIndex={0} onClick={() => void copy()} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void copy(); } }} aria-label={ariaLabel} title={ariaLabel}>{copied ? copiedLabel : label}</span>;
}

function MermaidDiagram({ source, fallbackLanguage }: { source: string; fallbackLanguage: string }) {
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const container = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setSvg(""); setError("");
    void import("mermaid").then(async module => {
      if (cancelled) return;
      const mermaid = module.default;
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: { darkMode: true, background: "#1e2123", primaryColor: "#25352e", primaryTextColor: "#edf0ee", primaryBorderColor: "#afd8c4", lineColor: "#9ca7a3", secondaryColor: "#302e42", tertiaryColor: "#292e30" } });
      const result = await mermaid.render(id, source);
      if (cancelled) return;
      setSvg(result.svg);
      requestAnimationFrame(() => { if (container.current && result.bindFunctions) result.bindFunctions(container.current); });
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Mermaid 图表渲染失败"); });
    return () => { cancelled = true; };
  }, [id, source]);
  const [showSource, setShowSource] = useState(false);
  return <figure className="mermaidDiagram"><div className="mermaidHeader"><span>流程图</span><div className="mermaidActions"><span className="markdownCopyControl" role="button" tabIndex={0} onClick={() => setShowSource(value => !value)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setShowSource(value => !value); } }} aria-label={showSource ? "收起 Mermaid 源码" : "查看 Mermaid 源码"}>{showSource ? "收起源码" : "查看源码"}</span><CopyTextControl text={source} label="复制源码" ariaLabel="复制 Mermaid 源码" /></div></div>{showSource ? <CodeBlock language={fallbackLanguage} text={source} renderMermaid={false} /> : svg ? <div ref={container} className="mermaidSvg" dangerouslySetInnerHTML={{ __html: svg }} /> : error ? <div className="mermaidFallback"><span>Mermaid 暂时无法渲染，已保留源码</span><CodeBlock language={fallbackLanguage} text={source} renderMermaid={false} /></div> : <div className="mermaidLoading">正在绘制流程图…</div>}</figure>;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(!?\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*|_[^_]+_|https?:\/\/[^\s<]+)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(...renderLineBreaks(text.slice(cursor, match.index), nodes.length));
    const token = match[0]!;
    nodes.push(renderInlineToken(token, nodes.length));
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(...renderLineBreaks(text.slice(cursor), nodes.length));
  return nodes;
}
function renderLineBreaks(text: string, startIndex: number): ReactNode[] { return text.split("\n").flatMap((part, index) => index === 0 ? [part] : [<br key={`br-${startIndex}-${index}`} />, part]); }
function renderInlineToken(token: string, key: number): ReactNode {
  const image = token.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
  if (image) { const safeSrc = safeUrl(image[2]!); return safeSrc ? <img className="markdownImage" src={safeSrc} alt={image[1]} key={key} loading="lazy" /> : <span key={key}>{image[1]}</span>; }
  const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
  if (link) { const safeHref = safeUrl(link[2]!); return safeHref ? <a href={safeHref} key={key} target="_blank" rel="noreferrer">{link[1]}</a> : <span key={key}>{link[1]}</span>; }
  if (/^https?:\/\//.test(token)) return <a href={token} key={key} target="_blank" rel="noreferrer">{token}</a>;
  if (token.startsWith("`") && token.endsWith("`")) return <code key={key}>{token.slice(1, -1)}</code>;
  if ((token.startsWith("**") && token.endsWith("**")) || (token.startsWith("__") && token.endsWith("__"))) return <strong key={key}>{renderInlineMarkdown(token.slice(2, -2))}</strong>;
  if (token.startsWith("~~") && token.endsWith("~~")) return <del key={key}>{renderInlineMarkdown(token.slice(2, -2))}</del>;
  if ((token.startsWith("*") && token.endsWith("*")) || (token.startsWith("_") && token.endsWith("_"))) return <em key={key}>{renderInlineMarkdown(token.slice(1, -1))}</em>;
  return token;
}
function safeUrl(value: string): string | undefined { return /^(?:https?:\/\/|mailto:|\/|data:image\/)/.test(value) ? value : undefined; }
export async function copyMarkdownText(value: string): Promise<boolean> {
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(value); return true; } } catch { /* fallback */ }
  const textarea = document.createElement("textarea"); textarea.value = value; textarea.readOnly = true; textarea.style.position = "fixed"; textarea.style.opacity = "0"; document.body.appendChild(textarea); textarea.select(); const copied = document.execCommand("copy"); textarea.remove(); return copied;
}
