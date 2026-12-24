import type { HostTransport, RuntimeSnapshot, SessionTurn } from "../shared/models";
import { stripAmbientBrowserContext } from "../shared/messageText";

type SendShortcutInput = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  repeat: boolean;
};

export type RetryContext = {
  messageId: string;
  turnId: string | null;
  text: string;
  clientRequestId?: string;
  attachmentPaths?: string[];
};

export type RetryMessageCandidate = {
  id: string;
  role: "user" | "agent";
  turnId: string | null;
  text: string;
};

export function isTaskSendShortcut(event: SendShortcutInput): boolean {
  return event.key === "Enter" && !event.repeat && (event.ctrlKey || event.metaKey);
}

/**
 * The external queue uses the local ChatGPT desktop settings only when the
 * queue command is running against the local desktop runtime. SSH hosts have
 * their own Codex process and must receive the host-local settings instead.
 * Missing host metadata is treated as local for backwards compatibility with
 * older config responses.
 */
export function shouldUseDesktopSettings(
  executionSource: RuntimeSnapshot["executionSource"],
  hostTransport?: HostTransport
): boolean {
  return executionSource === "external_queue" && hostTransport !== "ssh";
}

export function isFinalAnswerPhase(phase: string | null | undefined): boolean {
  const normalized = phase?.trim().toLowerCase();
  return normalized === "final_answer" || normalized === "final";
}

export function isCommentaryPhase(phase: string | null | undefined): boolean {
  return phase?.trim().toLowerCase() === "commentary";
}

/** A newly started thread has no history until its first user message. */
export function isUnmaterializedThreadHistoryError(message: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes("not materialized yet")
    && normalized.includes("includeturns is unavailable before first user message");
}

/**
 * Returns the user message that belongs to one exact runtime turn.  A terminal
 * error must never borrow a message from another attempt simply because it was
 * the most recent user message on screen.
 */
export function findRetryContextForTurn(
  turnId: string | null,
  liveMessages: readonly RetryMessageCandidate[],
  turns: readonly SessionTurn[]
): RetryContext | null {
  if (!turnId) return null;

  const liveMessage = [...liveMessages]
    .reverse()
    .map((message) => ({ ...message, text: stripAmbientBrowserContext(message.text) }))
    .find((message) => message.role === "user" && message.turnId === turnId && message.text.trim().length > 0);
  if (liveMessage) return { messageId: liveMessage.id, turnId, text: liveMessage.text };

  const turn = turns.find((item) => item.id === turnId);
  if (!turn) return null;
  const historyMessage = [...turn.items]
    .reverse()
    .map((item) => item.type === "user_message" ? { ...item, text: stripAmbientBrowserContext(item.text) } : item)
    .find((item) => item.type === "user_message" && item.text.trim().length > 0);
  return historyMessage && historyMessage.type === "user_message"
    ? { messageId: historyMessage.id, turnId: turn.id, text: historyMessage.text }
    : null;
}

/** Restore the newest failed attempt after a detail-page refresh. */
export function findRetryContextFromFailedTurns(turns: readonly SessionTurn[]): RetryContext | null {
  for (const turn of [...turns].reverse()) {
    if (turn.status !== "failed" && !turn.error) continue;
    const context = findRetryContextForTurn(turn.id, [], turns);
    if (context) return context;
  }
  return null;
}
