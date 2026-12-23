import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelProviderStore } from "./ModelProviderStore";

describe("ModelProviderStore", () => {
  it("persists provider metadata with a masked key and exposes configured models", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-manage-provider-test-"));
    const file = join(directory, "providers.json");
    const store = new ModelProviderStore(file);

    const provider = await store.upsert({
      name: "第三方网关",
      baseUrl: "https://example.test/v1",
      models: ["model-a", "model-a", "model-b"],
      apiKey: "sk-test-123456789",
      wireApi: "responses"
    });

    expect(provider.apiKeyMasked).toBe("sk-t••••6789");
    expect(provider.models).toEqual(["model-a", "model-b"]);
    expect((await store.getModelOptions()).map((model) => ({ model: model.model, providerId: model.providerId })))
      .toEqual([{ model: "model-a", providerId: provider.id }, { model: "model-b", providerId: provider.id }]);
    expect(JSON.stringify(await store.list())).not.toContain("sk-test");
    expect(JSON.stringify(JSON.parse(await readFile(file, "utf8")))).toContain("sk-test-123456789");
    expect((await stat(file)).mode & 0o077).toBe(0);
  });

  it("keeps an existing key when an edit submits an empty key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-manage-provider-test-"));
    const store = new ModelProviderStore(join(directory, "providers.json"));
    const first = await store.upsert({ name: "Gateway", baseUrl: "https://example.test/v1", models: ["a"], apiKey: "secret-key" });
    await store.upsert({ id: first.id, name: "Gateway 2", baseUrl: "https://example.test/v2", models: ["b"], apiKey: "" });
    expect((await store.get(first.id))?.apiKey).toBe("secret-key");
    expect((await store.get(first.id))?.name).toBe("Gateway 2");
  });
});


afterEach(() => { vi.restoreAllMocks(); });

describe("ModelProviderStore discovery", () => {
  it("discovers models from a provider models endpoint without exposing the key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-manage-provider-discovery-"));
    const store = new ModelProviderStore(join(directory, "providers.json"));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a" }, { id: "model-b" }] }), { status: 200 }));
    const result = await store.discover({ baseUrl: "https://example.test/v1", apiKey: "secret" });
    expect(result).toEqual({ models: ["model-b", "model-a"], status: 200, error: null });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://example.test/v1/models");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).toEqual({ Accept: "application/json", Authorization: "Bearer secret" });
  });
});
