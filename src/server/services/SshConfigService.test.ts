import { describe, expect, it } from "vitest";
import { parseSshConfig } from "./SshConfigService";

describe("SshConfigService", () => {
  it("extracts concrete aliases and safe connection metadata while ignoring wildcard hosts", () => {
    expect(parseSshConfig(`
      Host *
        ServerAliveInterval 30
      Host prod-server backup
        HostName 10.0.0.8
        User ubuntu
        Port 2222
      Host *.internal
        User ignored
      Host prod-server
        User deploy
    `)).toEqual([
      { alias: "backup", hostName: "10.0.0.8", user: "ubuntu", port: "2222" },
      { alias: "prod-server", hostName: "10.0.0.8", user: "deploy", port: "2222" }
    ]);
  });
});
