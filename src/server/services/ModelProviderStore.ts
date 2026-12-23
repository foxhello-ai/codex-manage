import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ModelOption, ModelProviderInput, ModelProviderSummary } from "../../shared/models";

export type StoredModelProvider = Omit<ModelProviderInput, "wireApi"> & {
  wireApi: "responses" | "chat_completions";
  id: string;
  apiKey: string;
  createdAt: string;
  updatedAt: string;
};

type StoreFile = { providers?: StoredModelProvider[] };

export class ModelProviderStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async list(): Promise<ModelProviderSummary[]> {
    return (await this.read()).providers.map(toSummary);
  }

  async get(id: string): Promise<StoredModelProvider | null> {
    return (await this.read()).providers.find((provider) => provider.id === id) ?? null;
  }

  async getModelOptions(): Promise<ModelOption[]> {
    return (await this.read()).providers.flatMap((provider) => provider.models.map((model, index) => ({
      id: `${provider.id}:${model}`,
      model,
      displayName: `${provider.name} / ${model}`,
      description: provider.baseUrl,
      hidden: false,
      isDefault: false,
      supportedReasoningEfforts: [],
      defaultReasoningEffort: null,
      upgradeModel: null,
      upgradeCopy: null,
      providerId: provider.id,
      providerName: provider.name,
      providerOrder: index
    })));
  }

  async upsert(input: ModelProviderInput & { id?: string }): Promise<ModelProviderSummary> {
    const now = new Date().toISOString();
    const normalized = normalizeInput(input);
    const id = input.id?.trim() || `codex_manage_${slug(normalized.name)}_${randomUUID().slice(0, 8)}`;
    if (!/^codex_manage_[a-z0-9_-]+$/.test(id)) throw new Error("Provider ID 格式不正确");
    return this.enqueue(async () => {
      const data = await this.read();
      const current = data.providers.find((provider) => provider.id === id);
      const next: StoredModelProvider = {
        id,
        ...normalized,
        apiKey: input.apiKey?.trim() || current?.apiKey || "",
        createdAt: current?.createdAt ?? now,
        updatedAt: now
      };
      if (!next.apiKey) throw new Error("API Key 不能为空");
      const providers = current
        ? data.providers.map((provider) => provider.id === id ? next : provider)
        : [...data.providers, next];
      await this.write({ providers });
      return toSummary(next);
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const data = await this.read();
      const providers = data.providers.filter((provider) => provider.id !== id);
      if (providers.length === data.providers.length) return false;
      await this.write({ providers });
      return true;
    });
  }

  async discover(input: { baseUrl: string; apiKey?: string; id?: string }): Promise<{ models: string[]; status: number | null; error: string | null }> {
    const stored = input.id ? await this.get(input.id) : undefined;
    const base = input.baseUrl.trim().replace(/\/$/, "");
    if (!/^https?:\/\//i.test(base)) throw new Error("API Base URL 必须是 http(s) 地址");
    const apiKey = input.apiKey?.trim() || stored?.apiKey || "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const response = await fetch(`${base}/models`, { headers, signal: controller.signal });
      const body = await response.json().catch(() => ({})) as { data?: unknown; models?: unknown };
      const source = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
      const models = [...new Set(source.flatMap((item) => {
        if (typeof item === "string") return [item];
        if (item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string") return [(item as Record<string, string>).id];
        return [];
      }))];
      return { models, status: response.status, error: response.ok ? (models.length ? null : "接口返回成功但没有可用模型") : `HTTP ${response.status}` };
    } catch (error) {
      return { models: [], status: null, error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  async test(id: string): Promise<{ ok: boolean; status: number | null; modelCount: number | null; error: string | null }> {
    const provider = await this.get(id);
    if (!provider) throw new Error("Provider 不存在");
    const base = provider.baseUrl.replace(/\/$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: "application/json" },
        signal: controller.signal
      });
      let modelCount: number | null = null;
      try {
        const body = await response.json() as { data?: unknown[] };
        modelCount = Array.isArray(body.data) ? body.data.length : null;
      } catch { /* Some gateways return an empty or non-JSON body. */ }
      return { ok: response.ok, status: response.status, modelCount, error: response.ok ? null : `HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, status: null, modelCount: null, error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runtime-only config; callers must never expose this object to the browser. */
  async readStored(): Promise<StoredModelProvider[]> {
    return (await this.read()).providers;
  }

  private async read(): Promise<StoreFile & { providers: StoredModelProvider[] }> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as StoreFile;
      return { providers: Array.isArray(parsed.providers) ? parsed.providers.filter(isStoredProvider) : [] };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return { providers: [] };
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

function normalizeInput(input: ModelProviderInput): Omit<StoredModelProvider, "id" | "apiKey" | "createdAt" | "updatedAt"> {
  const name = input.name.trim();
  const baseUrl = input.baseUrl.trim().replace(/\/$/, "");
  const models = [...new Set(input.models.map((model) => model.trim()).filter(Boolean))];
  if (!name || name.length > 80) throw new Error("Provider 名称不正确");
  if (!/^https?:\/\//i.test(baseUrl) || baseUrl.length > 500) throw new Error("API Base URL 必须是 http(s) 地址");
  if (models.length === 0 || models.length > 100) throw new Error("至少配置一个模型，最多 100 个");
  return { name, baseUrl, models, wireApi: input.wireApi === "chat_completions" ? "chat_completions" : "responses" } as Omit<StoredModelProvider, "id" | "apiKey" | "createdAt" | "updatedAt">;
}

function toSummary(provider: StoredModelProvider): ModelProviderSummary {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    models: provider.models,
    wireApi: provider.wireApi,
    apiKeyConfigured: Boolean(provider.apiKey),
    apiKeyMasked: maskKey(provider.apiKey),
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt
  };
}

function isStoredProvider(value: unknown): value is StoredModelProvider {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && typeof item.name === "string" && typeof item.baseUrl === "string"
    && typeof item.apiKey === "string" && Array.isArray(item.models) && item.models.every((model) => typeof model === "string");
}

function maskKey(value: string): string | null {
  if (!value) return null;
  if (value.length <= 8) return `${value.slice(0, 2)}•••${value.slice(-2)}`;
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "provider";
}
