import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type CodexVersionOptions = {
  transport?: "local" | "ssh";
  sshAlias?: string;
  sshPath?: string;
  remoteCodexCliPath?: string;
};

export async function detectCodexVersion(codexCliPath: string, options: CodexVersionOptions = {}): Promise<string> {
  const transport = options.transport ?? "local";
  const command = transport === "ssh" ? options.sshPath?.trim() || "ssh" : codexCliPath;
  const args = transport === "ssh"
    ? ["-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", options.sshAlias?.trim() || "", options.remoteCodexCliPath?.trim() || "codex", "--version"]
    : ["--version"];
  if (transport === "ssh" && !options.sshAlias?.trim()) {
    throw new Error("SSH version detection requires sshAlias");
  }

  const isWindowsCmd = transport === "local" && process.platform === "win32" && codexCliPath.toLowerCase().endsWith(".cmd");
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 15000,
      shell: isWindowsCmd,
      windowsHide: true
    });

    return stdout.trim();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "ENOENT" && transport === "local") {
      throw new Error(`Codex CLI 未找到：${codexCliPath}。请安装 Codex CLI，或设置 CODEX_CLI_PATH 指向可执行文件`);
    }
    if (code === "ENOENT" && transport === "ssh") {
      throw new Error(`SSH 客户端未找到：${command}。请安装 ssh，或设置 CODEX_MANAGE_SSH_PATH`);
    }
    throw error;
  }
}
