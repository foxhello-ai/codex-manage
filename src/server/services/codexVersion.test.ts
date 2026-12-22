import { describe, expect, it, vi } from "vitest";
import { detectCodexVersion } from "./codexVersion";

vi.mock("node:child_process", () => ({
  execFile: vi.fn()
}));

import { execFile } from "node:child_process";

const mockedExecFile = vi.mocked(execFile);

describe("detectCodexVersion", () => {
  it("uses the configured SSH alias for remote version detection", async () => {
    mockedExecFile.mockImplementation(((_command: string, _args: string[], _options: unknown, callback: Function) => {
      callback(null, { stdout: "codex-cli 0.149.0\n", stderr: "" });
      return undefined as never;
    }) as never);

    await expect(detectCodexVersion("codex", {
      transport: "ssh",
      sshAlias: "devbox",
      sshPath: "/usr/bin/ssh",
      remoteCodexCliPath: "/opt/codex/bin/codex"
    })).resolves.toBe("codex-cli 0.149.0");

    const [command, args, options] = mockedExecFile.mock.calls[0];
    expect(command).toBe("/usr/bin/ssh");
    expect(args).toEqual(["-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", "devbox", "/opt/codex/bin/codex", "--version"]);
    expect(options).toMatchObject({ timeout: 15000 });
  });
});
