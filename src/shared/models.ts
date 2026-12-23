export type UserRole = "owner" | "child";

export type UserIdentity = {
  id: string;
  role: UserRole;
  displayName: string;
  localEmail: string | null;
  active: boolean;
  ownerUserId: string | null;
};

export type UserSession = {
  authenticated: boolean;
  defaultPassword: boolean;
  user?: UserIdentity;
};

export type LoginAccount = Pick<UserIdentity, "id" | "role" | "displayName" | "localEmail">;

export type LoginAccountsResponse = {
  accounts: LoginAccount[];
};

export type Collaborator = UserIdentity & {
  grants: string[];
  createdAt: string;
};

export type CollaboratorsResponse = {
  collaborators: Collaborator[];
};

export type CreateCollaboratorResponse = {
  collaborator: Collaborator;
  initialPassword: string;
};

export type HostTransport = "local" | "ssh";
export type SshAuthMethod = "config" | "password" | "private_key";

export type HostConnectionSnapshot = {
  state: "idle" | "scheduled" | "reconnecting" | "ready" | "exhausted";
  attempt: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
};

export type SshConfigEntry = {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: string | null;
};

export type HostSummary = {
  id: string;
  name: string;
  transport: HostTransport;
  sshAlias: string | null;
  sshHost?: string | null;
  sshPort?: number | null;
  sshUser?: string | null;
  sshAuthMethod?: SshAuthMethod | null;
  codexCliPath: string;
  codexCliVersion: string | null;
  codexVersionError: string | null;
  appServer: AppServerSnapshot;
  connection?: HostConnectionSnapshot;
};

export type AppServerSnapshot = {
  status: "idle" | "starting" | "ready" | "failed" | "exited";
  pid: number | null;
  transport?: HostTransport;
  target?: string | null;
  lastError: string | null;
  initialized: boolean;
  lastConnectedAt?: string | null;
  lastDisconnectedAt?: string | null;
  lastSuccessfulRequestAt?: string | null;
  lastRequestLatencyMs?: number | null;
  lastRequestMethod?: string | null;
  requestCount?: number;
  failedRequestCount?: number;
};

export type RuntimeReloadSnapshot = {
  generation: number;
  reloadedAt: string | null;
  trigger: "manual" | "config_watcher" | null;
  reason: string | null;
  lastError: string | null;
};

export type PublicConfig = {
  activityEnabled?: boolean;
  pushPublicKey?: string;
  appVersion: string;
  host: string;
  port: number;
  codexCliPath: string;
  sessionsDir: string;
  defaultPassword: boolean;
  codexCliVersion: string | null;
  codexVersionError: string | null;
  appServer: AppServerSnapshot | null;
  runtimeReload: RuntimeReloadSnapshot | null;
  hosts?: HostSummary[];
  defaultHostId?: string;
};

export type HealthStatus = {
  ok: boolean;
  checkedAt: string;
  latencyMs?: number | null;
  error?: string | null;
  codexCli: {
    available: boolean;
    version: string | null;
    error: string | null;
  };
  appServer: AppServerSnapshot | null;
  connection?: HostConnectionSnapshot | null;
};

export type RuntimeReloadResponse = {
  runtime: {
    generation: number;
    reloadedAt: string;
    trigger: "manual" | "config_watcher";
    reason: string | null;
    codexCliVersion: string | null;
    appServer: AppServerSnapshot;
  };
};

export type SessionStatus = "history" | "starting" | "running" | "waiting_input" | "waiting_user" | "waiting_approval" | "exited" | "failed";

export type SessionSummary = {
  id: string;
  sessionId: string;
  title: string;
  defaultTitle: string;
  remarkTitle: string | null;
  summary: string;
  workspace: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  cliVersion: string | null;
  source: string | null;
  hostId?: string;
};

export type SessionBranchMode = "compact_new_topic" | "full_fork";

export type SessionBranchResponse = {
  session: SessionSummary;
  runtime: RuntimeSnapshot;
  mode: SessionBranchMode;
};

export type SessionHistoryContinuationResponse = {
  session: SessionSummary;
  runtime: RuntimeSnapshot;
  sourceSessionId: string;
  inputError: string | null;
  metadataError: string | null;
};

export type CreateSessionResponse = {
  threadId: string;
  runtime: RuntimeSnapshot;
  session: SessionSummary;
};

export type SessionsResponse = {
  nextCursor?: string | null;
  sessions: SessionSummary[];
};

export type TaskStatus = "idle" | "starting" | "running" | "waiting_input" | "waiting_user" | "waiting_approval" | "completed" | "failed";

export type TaskSummary = {
  id: string;
  name: string;
  pinned: boolean;
  sessionIds: string[];
  sessionCount: number;
  recentSessionId: string | null;
  recentSessionTitle: string | null;
  status: TaskStatus;
  activeSessionId: string | null;
  lastError: string | null;
  lastRunAt: string | null;
  completedAt: string | null;
  updatedAt: string;
};

export type TaskDetail = TaskSummary & {
  sessions: SessionSummary[];
};

export type TasksResponse = {
  tasks: TaskSummary[];
};

export type TaskDetailResponse = {
  task: TaskDetail;
};

export type CreateTaskResponse = {
  task: TaskSummary;
};

export type CreateTaskSessionResponse = CreateSessionResponse & {
  task: TaskSummary;
  contextPrompt: string;
};

export type SessionMetadataResponse = {
  session: SessionSummary;
};

export type ModelOption = {
  id: string;
  model: string;
  displayName: string;
  description: string | null;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: string[];
  defaultReasoningEffort: string | null;
  upgradeModel: string | null;
  upgradeCopy: string | null;
  providerId?: string | null;
  providerName?: string | null;
};

export type ModelProviderSummary = {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  wireApi: "responses" | "chat_completions";
  apiKeyConfigured: boolean;
  apiKeyMasked: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ModelProviderDiscoveryResponse = {
  models: string[];
  status: number | null;
  error: string | null;
};

export type ModelProviderInput = {
  name: string;
  baseUrl: string;
  models: string[];
  wireApi?: "responses" | "chat_completions";
  apiKey?: string;
};

export type ModelCatalogResponse = {
  models: ModelOption[];
  loadedAt: string;
  stale: boolean;
  lastError: string | null;
};

export type ModelSelectionMode = "follow_session" | "override";

export type PersistedModelSelection = {
  mode: ModelSelectionMode;
  preferredModel: string | null;
  preferredModelProvider?: string | null;
  preferredReasoningEffort: string | null;
  updatedAt: string | null;
};

export type SessionModelState = PersistedModelSelection & {
  actualModel: string | null;
  actualModelProvider: string | null;
  actualReasoningEffort: string | null;
  actualModelSupported: boolean | null;
  applied: boolean;
  confirmationPending: boolean;
  lastError: string | null;
};

export type ModelChangeStatus = "idle" | "pending" | "confirming" | "applied" | "failed";

export type UpdateModelSelectionInput =
  | {
      mode: "follow_session";
      model?: null;
      modelProvider?: null;
      reasoningEffort?: null;
    }
  | {
      mode: "override";
      model: string;
      modelProvider?: string | null;
      reasoningEffort?: string | null;
    };

export type ModelOverrideInput = {
  model: string;
  modelProvider?: string | null;
  reasoningEffort?: string | null;
};

export type ValidatedModelSelection = {
  model: string;
  modelProvider?: string | null;
  reasoningEffort: string | null;
  option: ModelOption;
};

export type ResolvedModelOverride = {
  mode: ModelSelectionMode;
  model: string | null;
  modelProvider?: string | null;
  reasoningEffort: string | null;
};

export type ModelErrorCode =
  | "QUESTION_REPLY_CONFLICT"
  | "DESKTOP_QUESTION_UNAVAILABLE"
  | "DESKTOP_QUESTION_STALE"
  | "INPUT_REQUEST_CONFLICT"
  | "DESKTOP_QUEUE_UNAVAILABLE"
  | "DESKTOP_QUEUE_TEXT_ONLY"
  | "MODEL_LIST_UNAVAILABLE"
  | "MODEL_NOT_SUPPORTED"
  | "MODEL_EFFORT_NOT_SUPPORTED"
  | "MODEL_SWITCH_NOT_ALLOWED"
  | "MODEL_SWITCH_FAILED"
  | "MODEL_SWITCH_MISMATCH"
  | "MODEL_PREFERENCE_PERSIST_FAILED"
  | "MODEL_PROVIDER_UNAVAILABLE"
  | "MODEL_REQUEST_TIMEOUT"
  | "RUNTIME_RELOAD_BLOCKED"
  | "SESSION_ACTIVE_WRITER";


export type SessionDetailResponse = {
  session: SessionDetail;
};

export type SessionDetail = SessionSummary & {
  path: string | null;
  modelProvider: string | null;
  historyMode: string | null;
  modelState: SessionModelState;
  turns: SessionTurn[];
  historyPage?: { nextCursor: string | null; version: string | null; unchanged: boolean };
};


export type ResponseParserField = {
  tag: string;
  label: string;
  render?: "text" | "badge" | "datetime" | "multiline";
  required?: boolean;
};

export type ResponseParserConfig = {
  id: string;
  name: string;
  enabled: boolean;
  format: "xml";
  rootTag: string;
  title?: string | null;
  fields: ResponseParserField[];
  builtin?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type SessionTurn = {
  id: string;
  status: string;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  items: SessionTurnItem[];
};

export type SessionTurnItem =
  | { id: string; type: "user_message"; text: string; clientId?: string | null }
  | { id: string; type: "agent_message"; text: string; phase: string | null; delivery?: string | null; questions?: Array<{ title: string; options: string[] }> }
  | { id: string; type: "file_change"; status: string | null; changes: SessionFileChange[] }
  | { id: string; type: "context_compaction" }
  | { id: string; type: "unknown"; rawType: string | null };

export type SessionFileChange = {
  path: string;
  kind: string | null;
  diff: string | null;
};


export type SessionCommandsResponse = {
  commands: SessionCommand[];
  diagnostics: SessionCommandDiagnostics;
};

export type SessionCommandDiagnostics = {
  scannedFiles: number;
  parsedLines: number;
  parseErrors: number;
  matchedSessionFile: boolean;
};

export type SessionCommand = {
  id: string;
  callId: string;
  turnId: string | null;
  timestamp: string | null;
  status: "completed" | "running";
  cmd: string;
  workdir: string;
  sandboxPermissions: string | null;
  justification: string | null;
  prefixRule: string[] | null;
  tty: boolean | null;
  yieldTimeMs: number | null;
  maxOutputTokens: number | null;
  output: string | null;
  outputLength: number;
};

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

export type RuntimeStatus = SessionStatus;

export type SessionPermissionMode = "default" | "full_access";

export type QueuedDelivery = {
  requestId: string;
  threadId: string;
  text: string;
  queueId: string | null;
  turnId: string | null;
  itemId: string | null;
  status: "submitting" | "queued" | "observed" | "completed" | "failed" | "unknown";
  createdAt: string;
  error: string | null;
};

export type RuntimeSnapshot = {
  threadId: string;
  executionSource?: "manage" | "external_queue";
  leaseStatus?: "owned" | "releasing" | "released" | "blocked" | "unknown";
  leaseReason?: string | null;
  deliveries?: QueuedDelivery[];
  status: RuntimeStatus;
  permissionMode: SessionPermissionMode;
  activeTurnId: string | null;
  startedAt: string;
  updatedAt: string;
  lastError: string | null;
  pendingApprovalCount: number;
  eventSeq: number;
  model: string | null;
  modelProvider: string | null;
  reasoningEffort: string | null;
  modelSelection: SessionModelState;
  modelChangeStatus: ModelChangeStatus;
  modelChangeError: string | null;
};

export type RuntimeResponse = {
  runtime: RuntimeSnapshot;
  approvals?: ApprovalSummary[];
};

export type InputResponse = {
  runtime: RuntimeSnapshot;
};

export type ModelSelectionResponse = {
  selection: SessionModelState;
  runtime: RuntimeSnapshot;
  applied: boolean;
  confirmationPending: boolean;
};

export type WebSessionEvent = {
  seq: number;
  threadId: string;
  type:
    | "snapshot"
    | "session_status"
    | "turn_started"
    | "turn_completed"
    | "agent_message_delta"
    | "command_started"
    | "command_output_delta"
    | "command_completed"
    | "approval_requested"
    | "approval_resolved"
    | "model_change_started"
    | "model_change_completed"
    | "model_change_failed"
    | "error"
    | "warning"
    | "raw";
  payload: Record<string, unknown>;
  createdAt: string;
};

export type ApprovalKind =
  | "command_execution"
  | "file_change"
  | "permissions"
  | "tool_user_input"
  | "mcp_elicitation"
  | "legacy_exec"
  | "legacy_apply_patch";

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "approved_for_session"
  | "declined"
  | "cancelled"
  | "resolved"
  | "failed";

export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export type ApprovalSummary = {
  id: string;
  requestId: number | string;
  threadId: string;
  turnId: string | null;
  itemId: string | null;
  kind: ApprovalKind;
  status: ApprovalStatus;
  title: string;
  command: string | null;
  cwd: string | null;
  reason: string | null;
  questions: ApprovalQuestion[];
  interactionMode?: "form" | "url" | "unsupported";
  interactionUrl?: string;
  raw: Record<string, unknown>;
  createdAt: string;
  resolvedAt: string | null;
};

export type ApprovalQuestion = {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: ApprovalQuestionOption[] | null;
  required?: boolean;
  inputType?: "string" | "number" | "integer" | "boolean" | "multiselect";
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  defaultValue?: string[];
};

export type ApprovalQuestionOption = {
  label: string;
  description: string;
  value?: string;
};

export type ApprovalResponse = {
  approval: ApprovalSummary;
  runtime: RuntimeSnapshot | null;
};

export type ActivityStatus = "starting" | "running" | "waiting_approval" | "waiting_user" | "completed" | "failed";
export type BackgroundRun = {
  hostId: string;
  sessionId: string;
  status: ActivityStatus;
  title: string;
  updatedAt: string;
};
export type ActivityNotice = {
  id: string;
  hostId: string;
  sessionId?: string;
  kind: "completed" | "approval" | "failed" | "disconnected";
  createdAt: string;
};
export type ActivityFeed = { runs: BackgroundRun[]; notices: ActivityNotice[] };
