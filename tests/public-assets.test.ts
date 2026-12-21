import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "vite";
import { afterEach, expect, it } from "vitest";

const fixtures: string[] = [];
function publicFixture() {
  const root = mkdtempSync(join(tmpdir(), "manage-public-"));
  fixtures.push(root);
  cpSync("public", root, { recursive: true });
  return root;
}
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("keeps dev and preview off runtime tunnels and disables automatic public copying", async () => {
  const config = await resolveConfig({}, "build");
  for (const server of [config.server, config.preview]) {
    expect(server).toMatchObject({ host: "127.0.0.1", port: 14317, strictPort: true });
    expect(Array.isArray(server.allowedHosts) && server.allowedHosts.every(host => host === "127.0.0.1")).toBe(true);
  }
  expect(config.build.copyPublicDir).toBe(false);
});

it.each(["serve", "build"] as const)("rejects unexpected public files before %s", async command => {
  const publicDir = publicFixture();
  writeFileSync(join(publicDir, "branding/base/unreviewed.html"), "inert fixture");
  await expect(resolveConfig({ publicDir }, command)).rejects.toThrow("Unexpected public asset");
});

it("rejects a symlink even under an approved asset name", async () => {
  const publicDir = publicFixture();
  rmSync(join(publicDir, "sw.js"));
  symlinkSync("branding/base/site.webmanifest", join(publicDir, "sw.js"));
  await expect(resolveConfig({ publicDir }, "build")).rejects.toThrow("Unexpected public asset");
});

it("requires the service worker at validation time", async () => {
  const publicDir = publicFixture();
  rmSync(join(publicDir, "sw.js"));
  await expect(resolveConfig({ publicDir }, "build")).rejects.toThrow("Missing public asset: sw.js");
});
