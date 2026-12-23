import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ResponseParserConfig, ResponseParserField } from "../../shared/models";

export type StoredResponseParser = Omit<ResponseParserConfig, "builtin"> & { builtin?: false };
type StoreFile = { parsers?: StoredResponseParser[] };

export const BUILTIN_RESPONSE_PARSERS: ResponseParserConfig[] = [
  {
    id: "builtin-heartbeat",
    name: "Heartbeat 自动化回报",
    enabled: true,
    format: "xml",
    rootTag: "heartbeat",
    title: "Heartbeat 回报",
    builtin: true,
    fields: [
      { tag: "automationid", label: "自动化任务", render: "text", required: true },
      { tag: "decision", label: "通知决策", render: "badge", required: true },
      { tag: "message", label: "消息", render: "multiline", required: true }
    ]
  }
];

export class ResponseParserStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async list(): Promise<ResponseParserConfig[]> {
    const stored = (await this.read()).parsers;
    return [...BUILTIN_RESPONSE_PARSERS, ...stored].map(parser => ({ ...parser, fields: parser.fields.map(field => ({ ...field })) }));
  }

  async get(id: string): Promise<ResponseParserConfig | null> {
    return (await this.list()).find(parser => parser.id === id) ?? null;
  }

  async upsert(input: Omit<ResponseParserConfig, "id" | "builtin" | "createdAt" | "updatedAt"> & { id?: string }): Promise<ResponseParserConfig> {
    const normalized = normalizeParser(input);
    const id = input.id?.trim() || `custom_${slug(normalized.name)}_${randomUUID().slice(0, 8)}`;
    if (!/^custom_[a-z0-9_-]+$/.test(id)) throw new Error("解析器 ID 格式不正确");
    if (BUILTIN_RESPONSE_PARSERS.some(parser => parser.id === id)) throw new Error("内置解析器不能覆盖");
    const now = new Date().toISOString();
    return this.enqueue(async () => {
      const data = await this.read();
      const current = data.parsers.find(parser => parser.id === id);
      const next: StoredResponseParser = {
        id,
        ...normalized,
        createdAt: current?.createdAt ?? now,
        updatedAt: now
      };
      const parsers = current
        ? data.parsers.map(parser => parser.id === id ? next : parser)
        : [...data.parsers, next];
      await this.write({ parsers });
      return { ...next };
    });
  }

  async remove(id: string): Promise<boolean> {
    if (BUILTIN_RESPONSE_PARSERS.some(parser => parser.id === id)) throw new Error("内置解析器不能删除");
    return this.enqueue(async () => {
      const data = await this.read();
      const parsers = data.parsers.filter(parser => parser.id !== id);
      if (parsers.length === data.parsers.length) return false;
      await this.write({ parsers });
      return true;
    });
  }

  private async read(): Promise<{ parsers: StoredResponseParser[] }> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as StoreFile;
      return { parsers: Array.isArray(parsed.parsers) ? parsed.parsers.filter(isStoredParser) : [] };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return { parsers: [] };
      throw error;
    }
  }

  private async write(data: StoreFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.filePath);
      await chmod(this.filePath, 0o600);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeChain.then(operation, operation);
    this.writeChain = result.then(() => undefined, () => undefined);
    return result;
  }
}

function normalizeParser(input: Omit<ResponseParserConfig, "id" | "builtin" | "createdAt" | "updatedAt">): Omit<StoredResponseParser, "id" | "createdAt" | "updatedAt"> {
  const name = input.name.trim();
  const rootTag = input.rootTag.trim();
  if (!name || name.length > 80) throw new Error("解析器名称不正确");
  if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(rootTag)) throw new Error("rootTag 不正确");
  const fields = input.fields.map(normalizeField).filter(Boolean) as ResponseParserField[];
  if (fields.length === 0 || fields.length > 50) throw new Error("至少配置一个字段，最多 50 个");
  return {
    name,
    enabled: input.enabled !== false,
    format: "xml",
    rootTag,
    title: input.title?.trim() || name,
    fields
  };
}

function normalizeField(input: ResponseParserField): ResponseParserField | null {
  const tag = input?.tag?.trim();
  const label = input?.label?.trim();
  if (!tag || !label || !/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(tag) || label.length > 80) return null;
  return { tag, label, render: input.render === "badge" || input.render === "datetime" || input.render === "multiline" ? input.render : "text", required: input.required !== false };
}

function isStoredParser(value: unknown): value is StoredResponseParser {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && item.id.startsWith("custom_") && typeof item.name === "string"
    && typeof item.rootTag === "string" && item.format === "xml" && Array.isArray(item.fields)
    && item.fields.every(field => Boolean(field && typeof field === "object" && typeof (field as Record<string, unknown>).tag === "string" && typeof (field as Record<string, unknown>).label === "string"));
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "parser";
}
