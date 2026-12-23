import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const execFileAsync = promisify(execFile);

type CodexVersionOptions = {
  transport?: "local" | "ssh";
  sshAlias?: string;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: "config" | "password" | "private_key";
  sshPassword?: string;
  sshPrivateKey?: string;
  sshPath?: string;
  sshPassPath?: string;
  remoteCodexCliPath?: string;
};

export async function detectCodexVersion(codexCliPath: string, options: CodexVersionOptions = {}): Promise<string> {
  const transport = options.transport ?? "local";
  let command = codexCliPath;
  let args = ["--version"];
  let env: NodeJS.ProcessEnv | undefined;
  let credentialDir: string | null = null;
  try {
    if (transport === "ssh") {
      const target = options.sshAlias?.trim() || `${options.sshUser?.trim() ? `${options.sshUser.trim()}@` : ""}${options.sshHost?.trim() || ""}`;
      if (!target) throw new Error("SSH version detection requires sshAlias or sshHost");
      const authMethod = options.sshAuthMethod ?? (options.sshPrivateKey ? "private_key" : options.sshPassword ? "password" : "config");
      if (authMethod === "password" && !options.sshPassword) throw new Error("SSH password authentication requires sshPassword");
      if (authMethod === "private_key" && !options.sshPrivateKey) throw new Error("SSH key authentication requires sshPrivateKey");
      let identityFile: string | null = null;
      if (authMethod === "private_key") {
        credentialDir = await mkdtemp(join(tmpdir(), "codex-manage-ssh-version-"));
        identityFile = join(credentialDir, "identity");
        await writeFile(identityFile, options.sshPrivateKey!.endsWith("\n") ? options.sshPrivateKey! : `${options.sshPrivateKey!}\n`, { mode: 0o600 });
        await chmod(identityFile, 0o600);
      }
      const sshArgs = [
        "-T",
        ...(authMethod !== "password" ? ["-o", "BatchMode=yes"] : ["-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no"]),
        "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10",
        ...(options.sshPort ? ["-p", String(options.sshPort)] : []),
        ...(identityFile ? ["-i", identityFile] : []),
        target, options.remoteCodexCliPath?.trim() || "codex", "--version"
      ];
      command = authMethod === "password" ? options.sshPassPath?.trim() || "sshpass" : options.sshPath?.trim() || "ssh";
      args = authMethod === "password" ? ["-e", options.sshPath?.trim() || "ssh", ...sshArgs] : sshArgs;
      env = authMethod === "password" ? { ...process.env, SSHPASS: options.sshPassword } : undefined;
    }

    const isWindowsCmd = transport === "local" && process.platform === "win32" && codexCliPath.toLowerCase().endsWith(".cmd");
    const { stdout } = await execFileAsync(command, args, { timeout: 15000, shell: isWindowsCmd, windowsHide: true, env });
    return stdout.trim();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "ENOENT" && transport === "local") {
      throw new Error(`Codex CLI 未找到：${codexCliPath}。请安装 Codex CLI，或设置 CODEX_CLI_PATH 指向可执行文件`);
    }
    if (code === "ENOENT" && transport === "ssh") {
      throw new Error(`SSH 客户端或 sshpass 未找到：${command}。请安装 ssh${options.sshPassword ? " 和 sshpass" : ""}，或设置 CODEX_MANAGE_SSH_PATH`);
    }
    throw error;
  } finally {
    if (credentialDir) await rm(credentialDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
