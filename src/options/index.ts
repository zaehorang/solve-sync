import {
  APP_NAME,
  DEFAULT_SETTINGS_STATE,
  getConnectionStatusView as getSharedConnectionStatusView,
  isUiLanguagePreference,
  normalizeError,
  resolveUiLocale,
  t,
  toErrorInlineMessage,
  type ConnectionStatus,
  type ConnectionStatusCode,
  type I18nKey,
  type IsoDateString,
  type NormalizedError,
  type RuntimeMessage,
  type PublicSettingsState,
  type RepositoryCleanupResult,
  type SyncBranch,
  type SyncRepository,
  type Tone,
  type UiLanguagePreference,
  type UiLocale
} from "../shared";
import {
  normalizeOptionsExtensionStateError,
  getOptionsAuthErrorMessage,
  getRepositoryFilterState,
  getDefaultBranchSelection,
  getSetupFlowStepStates,
  validateSettingsDraft,
  canCleanupRepository,
  getRepositoryCleanupMessage,
  mapConnectionErrorCode,
  getDeviceFlowRenderState,
  getRepositoryListRenderState,
  type SetupFlowStepId,
  type SetupFlowStepState,
  type SettingsValidationResult,
  type PublicPendingGitHubAuth,
  type InlineMessage,
  type OptionsRuntimeState,
  EMPTY_MESSAGE
} from "./viewModels";


interface RepositoryListResult {
  repositories: SyncRepository[];
  page: number;
  perPage: number;
  totalCount: number;
  hasMore: boolean;
}

interface ConnectionTestResult {
  repository: SyncRepository;
  branch: SyncBranch;
  baseCommitSha: string;
  baseTreeSha: string;
}

interface RuntimeSuccessResponse<T> {
  ok: true;
  data: T;
}

interface RuntimeFailureResponse {
  ok: false;
  error: NormalizedError;
}

type RuntimeResponse<T> = RuntimeSuccessResponse<T> | RuntimeFailureResponse;

type GitHubAuthPollResult =
  | { status: "pending"; pending: PublicPendingGitHubAuth }
  | {
      status: "connected";
      account: NonNullable<PublicSettingsState["githubAccount"]>;
    };


interface OptionsElements {
  form: HTMLFormElement;
  status: HTMLParagraphElement;
  setupSteps: Record<SetupFlowStepId, SetupStepElements>;
  authAccount: HTMLParagraphElement;
  authStartButton: HTMLButtonElement;
  authDisconnectButton: HTMLButtonElement;
  authStatus: HTMLParagraphElement;
  deviceFlow: HTMLDivElement;
  userCode: HTMLElement;
  openVerificationButton: HTMLButtonElement;
  installAppButton: HTMLButtonElement;
  loadRepositoriesButton: HTMLButtonElement;
  repositorySearchInput: HTMLInputElement;
  repositoryListStatus: HTMLDivElement;
  repositorySelect: HTMLSelectElement;
  repositoryStatus: HTMLParagraphElement;
  branchSelect: HTMLSelectElement;
  branchStatus: HTMLParagraphElement;
  createBranchInput: HTMLInputElement;
  createBranchButton: HTMLButtonElement;
  createBranchStatus: HTMLParagraphElement;
  autoSyncCheckbox: HTMLInputElement;
  languageButtons: HTMLButtonElement[];
  testConnectionButton: HTMLButtonElement;
  connectionStatusBox: HTMLDivElement;
  cleanupRepositoryButton: HTMLButtonElement;
  cleanupStatus: HTMLParagraphElement;
  saveButton: HTMLButtonElement;
  saveStatus: HTMLParagraphElement;
}

interface SetupStepElements {
  container: HTMLElement;
  stateLabel: HTMLElement;
}


const SETUP_FLOW_STEP_IDS: SetupFlowStepId[] = [
  "auth",
  "repository",
  "branch",
  "connection"
];

const SETUP_STEP_STATE_LABEL_KEYS: Record<SetupFlowStepState, I18nKey> = {
  active: "options.setup.state.active",
  complete: "options.setup.state.complete",
  disabled: "options.setup.state.disabled"
};

const REPOSITORY_LIST_READY_SIZE = 6;

const DEFAULT_CONNECTION_STATUS: ConnectionStatus = {
  code: "not_tested",
  checkedAt: null,
  error: null
};

function localizedMessage(
  i18nKey: I18nKey,
  tone: Tone,
  i18nParams: Record<string, string | number> = {}
): InlineMessage {
  return {
    text: "",
    tone,
    i18nKey,
    i18nParams
  };
}

function localizedExtensionStateUnavailableMessage(): InlineMessage {
  return localizedMessage("options.message.extensionStateUnavailable", "error");
}

function createInitialState(): OptionsRuntimeState {
  return {
    isGithubConnected: false,
    githubAccount: null,
    pendingAuth: null,
    authorizing: false,
    authPollTimer: null,
    repositories: [],
    repositoryQuery: "",
    syncRepository: null,
    branches: [],
    syncBranch: null,
    autoSyncEnabled: false,
    uiLanguage: DEFAULT_SETTINGS_STATE.uiLanguage,
    locale: getOptionsLocale(DEFAULT_SETTINGS_STATE.uiLanguage),
    connectionStatus: DEFAULT_CONNECTION_STATUS,
    loadingSettings: true,
    loadingRepositories: false,
    loadingBranches: false,
    creatingBranch: false,
    testingConnection: false,
    savingSettings: false,
    cleanupRunning: false,
    cleanupResult: null,
    cleanupError: null,
    authMessage: EMPTY_MESSAGE,
    repositoryMessage: EMPTY_MESSAGE,
    branchMessage: EMPTY_MESSAGE,
    createBranchMessage: EMPTY_MESSAGE,
    saveMessage: EMPTY_MESSAGE
  };
}

async function initOptionsPage(): Promise<void> {
  const elements = collectElements();
  const state = createInitialState();

  elements.status.dataset.app = APP_NAME;
  bindEvents(elements, state);
  render(elements, state);

  try {
    const settings = await readSettings();
    applySettingsToState(state, settings);
    state.loadingSettings = false;
    state.saveMessage = EMPTY_MESSAGE;
    render(elements, state);

    const pendingResponse = await sendRuntimeMessage<PublicPendingGitHubAuth | null>({
      type: "github:auth:read"
    });
    if (pendingResponse.ok && pendingResponse.data !== null) {
      state.pendingAuth = pendingResponse.data;
      scheduleAuthPoll(elements, state);
    }

    if (settings.isGithubConnected && settings.syncRepository !== null) {
      void loadBranches(elements, state, settings.syncRepository);
    }
  } catch (error) {
    state.loadingSettings = false;
    state.saveMessage = localizedExtensionStateUnavailableMessage();
    render(elements, state);
  }
}

function bindEvents(elements: OptionsElements, state: OptionsRuntimeState): void {
  elements.authStartButton.addEventListener("click", () => {
    void startGitHubAuth(elements, state);
  });

  elements.authDisconnectButton.addEventListener("click", () => {
    void disconnectGitHub(elements, state);
  });

  elements.openVerificationButton.addEventListener("click", () => {
    void verifyPendingGitHubAuth(elements, state);
  });

  elements.installAppButton.addEventListener("click", () => {
    void openGitHubAppInstallation(elements, state);
  });

  elements.repositorySearchInput.addEventListener("input", () => {
    state.repositoryQuery = elements.repositorySearchInput.value;
    render(elements, state);
  });

  elements.loadRepositoriesButton.addEventListener("click", () => {
    void loadRepositories(elements, state);
  });

  elements.repositorySelect.addEventListener("change", () => {
    const selected = state.repositories.find(
      (repository) => repository.fullName === elements.repositorySelect.value
    );
    state.syncRepository = selected ?? null;
    state.branches = [];
    state.syncBranch = null;
    state.branchMessage = EMPTY_MESSAGE;
    state.createBranchMessage = EMPTY_MESSAGE;
    render(elements, state);

    if (selected !== undefined) {
      void loadBranches(elements, state, selected);
    }
  });

  elements.branchSelect.addEventListener("change", () => {
    const selected = state.branches.find(
      (branch) => branch.name === elements.branchSelect.value
    );
    state.syncBranch = selected ?? null;
    state.branchMessage = EMPTY_MESSAGE;
    render(elements, state);
  });

  elements.createBranchInput.addEventListener("input", () => {
    state.createBranchMessage = EMPTY_MESSAGE;
    render(elements, state);
  });

  elements.createBranchButton.addEventListener("click", () => {
    void createBranch(elements, state);
  });

  elements.autoSyncCheckbox.addEventListener("change", () => {
    state.autoSyncEnabled = elements.autoSyncCheckbox.checked;
    render(elements, state);
  });

  for (const languageButton of elements.languageButtons) {
    languageButton.addEventListener("click", () => {
      const preference = languageButton.dataset.languageOption;

      if (!isUiLanguagePreference(preference)) {
        return;
      }

      setUiLanguage(state, preference);
      render(elements, state);
    });
  }

  elements.testConnectionButton.addEventListener("click", () => {
    void testConnection(elements, state);
  });

  elements.cleanupRepositoryButton.addEventListener("click", () => {
    void cleanupRepository(elements, state);
  });

  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSettingsFromForm(elements, state);
  });
}

async function cleanupRepository(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  if (
    !canCleanupRepository(state) ||
    state.syncRepository === null ||
    state.syncBranch === null
  ) {
    return;
  }

  const repository = state.syncRepository;
  const branch = state.syncBranch;
  state.cleanupRunning = true;
  state.cleanupResult = null;
  state.cleanupError = null;
  render(elements, state);

  try {
    const response = await sendRuntimeMessage<RepositoryCleanupResult>({
      type: "repository:cleanup",
      payload: { repository, branch }
    });

    if (!response.ok) {
      throw response.error;
    }

    state.cleanupResult = response.data;
  } catch (error) {
    state.cleanupError = normalizeError(error);
  } finally {
    state.cleanupRunning = false;
    render(elements, state);
  }
}

async function startGitHubAuth(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  state.authorizing = true;
  state.authMessage = localizedMessage("options.auth.starting", "neutral");
  clearAuthPoll(state);
  render(elements, state);

  try {
    const response = await sendRuntimeMessage<PublicPendingGitHubAuth>({
      type: "github:auth:start"
    });

    if (!response.ok) {
      throw response.error;
    }

    state.pendingAuth = response.data;
    state.authMessage = localizedMessage("options.auth.waiting", "neutral");
    scheduleAuthPoll(elements, state);
  } catch (error) {
    const normalized = normalizeError(error);
    state.authorizing = false;
    state.authMessage = {
      text: getOptionsAuthErrorMessage(normalized, state.locale),
      tone: "error"
    };
  } finally {
    render(elements, state);
  }
}

async function verifyPendingGitHubAuth(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  if (state.pendingAuth === null) {
    return;
  }

  const copied = await openGitHubVerification(state.pendingAuth);
  state.authMessage = localizedMessage(
    copied ? "options.auth.codeCopied" : "options.auth.codeCopyFailed",
    copied ? "success" : "warning"
  );
  render(elements, state);
}

export async function openGitHubVerification(
  pendingAuth: PublicPendingGitHubAuth,
  clipboard: Pick<Clipboard, "writeText"> | undefined = navigator.clipboard,
  openWindow: (url: string, target: string, features: string) => unknown = (
    url,
    target,
    features
  ) => window.open(url, target, features)
): Promise<boolean> {
  let copied = true;

  try {
    if (clipboard === undefined) {
      throw new Error("Clipboard API is unavailable.");
    }

    await clipboard.writeText(pendingAuth.userCode);
  } catch {
    copied = false;
  }

  openWindow(pendingAuth.verificationUri, "_blank", "noopener");
  return copied;
}

function scheduleAuthPoll(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  clearAuthPoll(state);

  if (state.pendingAuth === null) {
    return;
  }

  state.authorizing = true;
  state.authPollTimer = setTimeout(() => {
    void pollGitHubAuth(elements, state);
  }, state.pendingAuth.intervalSeconds * 1000);
}

async function pollGitHubAuth(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  state.authPollTimer = null;

  try {
    const response = await sendRuntimeMessage<GitHubAuthPollResult>({
      type: "github:auth:poll"
    });

    if (!response.ok) {
      throw response.error;
    }

    if (response.data.status === "pending") {
      state.pendingAuth = response.data.pending;
      state.authMessage = localizedMessage("options.auth.waiting", "neutral");
      scheduleAuthPoll(elements, state);
      return;
    }

    state.pendingAuth = null;
    state.authorizing = false;
    state.isGithubConnected = true;
    state.githubAccount = response.data.account;
    state.authMessage = localizedMessage("options.auth.connected", "success", {
      login: response.data.account.login
    });
    await loadRepositories(elements, state);
  } catch (error) {
    const normalized = normalizeError(error);
    state.pendingAuth = null;
    state.authorizing = false;
    state.authMessage = {
      text: getOptionsAuthErrorMessage(normalized, state.locale),
      tone: "error"
    };
  } finally {
    render(elements, state);
  }
}

async function disconnectGitHub(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  clearAuthPoll(state);
  const response = await sendRuntimeMessage<null>({
    type: "github:auth:disconnect"
  });

  if (!response.ok) {
    state.authMessage = {
      text: getOptionsAuthErrorMessage(response.error, state.locale),
      tone: "error"
    };
    render(elements, state);
    return;
  }

  state.isGithubConnected = false;
  state.githubAccount = null;
  state.pendingAuth = null;
  state.authorizing = false;
  state.repositories = [];
  state.branches = [];
  state.authMessage = localizedMessage("options.auth.disconnected", "neutral");
  render(elements, state);
}

async function openGitHubAppInstallation(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  const response = await sendRuntimeMessage<null>({
    type: "github:installation:open"
  });

  if (!response.ok) {
    state.authMessage = {
      text: getOptionsAuthErrorMessage(response.error, state.locale),
      tone: "error"
    };
    render(elements, state);
  }
}

function clearAuthPoll(state: OptionsRuntimeState): void {
  if (state.authPollTimer !== null) {
    clearTimeout(state.authPollTimer);
    state.authPollTimer = null;
  }
}

async function loadRepositories(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  state.repositoryQuery = elements.repositorySearchInput.value;
  state.authMessage = EMPTY_MESSAGE;
  state.repositoryMessage = EMPTY_MESSAGE;
  state.saveMessage = EMPTY_MESSAGE;

  if (!state.isGithubConnected) {
    state.authMessage = localizedMessage(
      "options.message.githubLoginRequiredBeforeLoad",
      "error"
    );
    render(elements, state);
    return;
  }

  state.loadingRepositories = true;
  render(elements, state);

  try {
    const response = await sendRuntimeMessage<RepositoryListResult>({
      type: "github:repositories:list",
      payload: {
        query:
          state.repositoryQuery.trim().length === 0 ? null : state.repositoryQuery,
        page: 1,
        perPage: 100
      }
    });

    if (!response.ok) {
      throw response.error;
    }

    state.repositories = response.data.repositories;

    if (
      state.syncRepository !== null &&
      !state.repositories.some(
        (repository) => repository.fullName === state.syncRepository?.fullName
      )
    ) {
      state.syncRepository = null;
      state.branches = [];
      state.syncBranch = null;
    }

    if (response.data.totalCount === 0) {
      state.connectionStatus = createConnectionStatus("installation_required");
      state.repositoryMessage = localizedMessage(
        "options.message.noInstalledRepositories",
        "warning"
      );
      await saveSettings({
        uiLanguage: state.uiLanguage,
        connectionStatus: state.connectionStatus
      });
    } else if (response.data.hasMore) {
      state.repositoryMessage = localizedMessage(
        "options.message.repositoriesLoadedPartial",
        "neutral",
        {
          shown: response.data.repositories.length,
          total: response.data.totalCount
        }
      );
    } else {
      state.repositoryMessage = localizedMessage(
        "options.message.repositoriesLoaded",
        "success",
        {
          count: response.data.repositories.length
        }
      );
    }
  } catch (error) {
    const normalized = normalizeError(error);
    state.connectionStatus = createConnectionStatus(
      mapConnectionErrorCode(normalized.code),
      normalized
    );
    state.repositoryMessage = toErrorInlineMessage(normalized);
    await saveSettings({
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } finally {
    state.loadingRepositories = false;
    render(elements, state);
  }
}

async function loadBranches(
  elements: OptionsElements,
  state: OptionsRuntimeState,
  repository: SyncRepository
): Promise<void> {
  state.loadingBranches = true;
  state.branchMessage = localizedMessage("options.message.loadingBranches", "neutral");
  render(elements, state);

  try {
    const response = await sendRuntimeMessage<SyncBranch[]>({
      type: "github:branches:list",
      payload: {
        repository
      }
    });

    if (!response.ok) {
      throw response.error;
    }

    state.branches = response.data;
    const branchName = getDefaultBranchSelection(
      repository,
      state.branches,
      state.syncBranch?.name ?? null
    );
    state.syncBranch =
      branchName === null
        ? null
        : state.branches.find((branch) => branch.name === branchName) ?? null;

    if (state.branches.length === 0) {
      state.branchMessage = localizedMessage("options.message.noBranches", "warning");
    } else if (state.syncBranch?.name === repository.defaultBranch) {
      state.branchMessage = localizedMessage(
        "options.message.defaultBranchSelected",
        "success",
        {
          branch: repository.defaultBranch
        }
      );
    } else {
      state.branchMessage = localizedMessage(
        "options.message.branchesLoaded",
        "success",
        {
          count: state.branches.length
        }
      );
    }
  } catch (error) {
    const normalized = normalizeError(error);
    state.connectionStatus = createConnectionStatus(
      mapConnectionErrorCode(normalized.code),
      normalized
    );
    state.branchMessage = toErrorInlineMessage(normalized);
    await saveSettings({
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } finally {
    state.loadingBranches = false;
    render(elements, state);
  }
}

async function createBranch(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  const branchName = elements.createBranchInput.value.trim();

  if (state.syncRepository === null) {
    state.createBranchMessage = localizedMessage(
      "options.message.chooseRepositoryBeforeBranch",
      "error"
    );
    render(elements, state);
    return;
  }

  if (branchName.length === 0) {
    state.createBranchMessage = localizedMessage(
      "options.message.enterBranchName",
      "error"
    );
    render(elements, state);
    return;
  }

  if (state.branches.some((branch) => branch.name === branchName)) {
    state.createBranchMessage = localizedMessage(
      "options.message.branchAlreadyExists",
      "warning"
    );
    render(elements, state);
    return;
  }

  state.creatingBranch = true;
  state.createBranchMessage = localizedMessage("action.creating", "neutral");
  render(elements, state);

  try {
    const response = await sendRuntimeMessage<SyncBranch>({
      type: "github:branch:create",
      payload: {
        repository: state.syncRepository,
        branchName
      }
    });

    if (!response.ok) {
      throw response.error;
    }

    state.branches = mergeBranches(state.branches, [response.data]);
    state.syncBranch = response.data;
    state.connectionStatus = createConnectionStatus("branch_created");
    state.createBranchMessage = localizedMessage(
      "options.message.branchCreated",
      "success",
      {
        branch: response.data.name
      }
    );
    elements.createBranchInput.value = "";

    await saveSettings({
      syncRepository: state.syncRepository,
      syncBranch: state.syncBranch,
      autoSyncEnabled: state.autoSyncEnabled,
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } catch (error) {
    const normalized = normalizeError(error);
    state.connectionStatus = createConnectionStatus(
      mapConnectionErrorCode(normalized.code),
      normalized
    );
    state.createBranchMessage = toErrorInlineMessage(normalized);
    await saveSettings({
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } finally {
    state.creatingBranch = false;
    render(elements, state);
  }
}

async function testConnection(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  state.autoSyncEnabled = elements.autoSyncCheckbox.checked;

  const validation = validateSettingsDraft({
    isGithubConnected: state.isGithubConnected,
    syncRepository: state.syncRepository,
    syncBranch: state.syncBranch
  }, state.locale);
  applyValidationMessages(state, validation);

  if (!validation.isValid) {
    render(elements, state);
    return;
  }

  state.testingConnection = true;
  state.connectionStatus = createConnectionStatus("testing");
  state.saveMessage = EMPTY_MESSAGE;
  render(elements, state);

  try {
    await saveSettings({
      syncRepository: state.syncRepository,
      syncBranch: state.syncBranch,
      autoSyncEnabled: state.autoSyncEnabled,
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });

    const response = await sendRuntimeMessage<ConnectionTestResult>({
      type: "github:connection:test",
      payload: {
        repository: state.syncRepository as SyncRepository,
        branchName: (state.syncBranch as SyncBranch).name
      }
    });

    if (!response.ok) {
      throw response.error;
    }

    state.syncRepository = response.data.repository;
    state.syncBranch = response.data.branch;
    state.repositories = mergeRepositories(state.repositories, [response.data.repository]);
    state.branches = mergeBranches(state.branches, [response.data.branch]);
    state.connectionStatus = createConnectionStatus("connected");

    await saveSettings({
      syncRepository: state.syncRepository,
      syncBranch: state.syncBranch,
      autoSyncEnabled: state.autoSyncEnabled,
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } catch (error) {
    const normalized = normalizeError(error);
    state.connectionStatus = createConnectionStatus(
      mapConnectionErrorCode(normalized.code),
      normalized
    );
    await saveSettings({
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
  } finally {
    state.testingConnection = false;
    render(elements, state);
  }
}

async function saveSettingsFromForm(
  elements: OptionsElements,
  state: OptionsRuntimeState
): Promise<void> {
  state.autoSyncEnabled = elements.autoSyncCheckbox.checked;

  const validation = validateSettingsDraft({
    isGithubConnected: state.isGithubConnected,
    syncRepository: state.syncRepository,
    syncBranch: state.syncBranch
  }, state.locale);
  applyValidationMessages(state, validation);

  if (!validation.isValid) {
    state.saveMessage = localizedMessage(
      "options.message.completeRequiredSettings",
      "error"
    );
    render(elements, state);
    return;
  }

  state.savingSettings = true;
  state.saveMessage = localizedMessage("options.message.savingSettings", "neutral");
  render(elements, state);

  try {
    await saveSettings({
      syncRepository: state.syncRepository,
      syncBranch: state.syncBranch,
      autoSyncEnabled: state.autoSyncEnabled,
      uiLanguage: state.uiLanguage,
      connectionStatus: state.connectionStatus
    });
    state.saveMessage = localizedMessage("options.message.settingsSaved", "success");
  } catch (error) {
    const normalized = normalizeError(error);
    state.saveMessage =
      normalized.code === "extension_state_unavailable"
        ? localizedExtensionStateUnavailableMessage()
        : toErrorInlineMessage(normalized);
  } finally {
    state.savingSettings = false;
    render(elements, state);
  }
}

function applySettingsToState(
  state: OptionsRuntimeState,
  settings: PublicSettingsState
): void {
  state.isGithubConnected = settings.isGithubConnected;
  state.githubAccount = settings.githubAccount;
  state.syncRepository = settings.syncRepository;
  state.syncBranch = settings.syncBranch;
  state.repositories =
    settings.syncRepository === null ? [] : [settings.syncRepository];
  state.branches = settings.syncBranch === null ? [] : [settings.syncBranch];
  state.autoSyncEnabled = settings.autoSyncEnabled;
  setUiLanguage(state, settings.uiLanguage);
  state.connectionStatus = settings.connectionStatus;
}

function applyValidationMessages(
  state: OptionsRuntimeState,
  validation: SettingsValidationResult
): void {
  state.authMessage =
    validation.errors.githubAuth === undefined
      ? EMPTY_MESSAGE
      : localizedMessage("validation.githubLoginRequired", "error");
  state.repositoryMessage =
    validation.errors.repository === undefined
      ? state.repositoryMessage
      : localizedMessage("validation.repositoryRequired", "error");
  state.branchMessage =
    validation.errors.branch === undefined
      ? state.branchMessage
      : localizedMessage("validation.branchRequired", "error");
}

function render(elements: OptionsElements, state: OptionsRuntimeState): void {
  state.locale = getOptionsLocale(state.uiLanguage);
  document.documentElement.lang = state.locale;
  renderStaticText(state.locale);

  elements.status.textContent = state.loadingSettings
    ? t(state.locale, "options.status.loadingSettings")
    : t(state.locale, "options.status.storedProfile");

  renderSetupFlow(elements.setupSteps, state);

  renderAuthControls(elements, state);

  elements.repositorySearchInput.value = state.repositoryQuery;
  elements.loadRepositoriesButton.disabled = state.loadingRepositories;
  elements.loadRepositoriesButton.textContent = state.loadingRepositories
    ? t(state.locale, "action.loading")
    : t(state.locale, "action.loadRepositories");
  renderRepositorySelect(elements, state);
  renderInlineMessage(elements.repositoryStatus, state.repositoryMessage, state.locale);

  renderBranchSelect(elements, state);
  renderInlineMessage(elements.branchStatus, state.branchMessage, state.locale);

  renderCreateBranchControls(elements, state);
  renderInlineMessage(elements.createBranchStatus, state.createBranchMessage, state.locale);

  elements.autoSyncCheckbox.checked = state.autoSyncEnabled;
  renderLanguageControls(elements, state);

  elements.testConnectionButton.disabled =
    state.testingConnection || state.syncRepository === null || state.syncBranch === null;
  elements.testConnectionButton.textContent = state.testingConnection
    ? t(state.locale, "status.testing")
    : t(state.locale, "action.testConnection");
  renderConnectionStatus(elements.connectionStatusBox, state.connectionStatus, state.locale);

  elements.cleanupRepositoryButton.disabled = !canCleanupRepository(state);
  elements.cleanupRepositoryButton.textContent = t(
    state.locale,
    "action.cleanupRepository"
  );
  renderInlineMessage(
    elements.cleanupStatus,
    state.cleanupRunning
      ? localizedMessage("options.cleanup.running", "neutral")
      : getRepositoryCleanupMessage(
          state.cleanupResult,
          state.cleanupError,
          state.locale
        ),
    state.locale
  );

  elements.saveButton.disabled = state.savingSettings;
  elements.saveButton.textContent = state.savingSettings
    ? t(state.locale, "action.saving")
    : t(state.locale, "action.save");
  renderInlineMessage(elements.saveStatus, state.saveMessage, state.locale);
}

function renderStaticText(locale: UiLocale): void {
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = element.dataset.i18n;

    if (key !== undefined) {
      element.textContent = t(locale, key as I18nKey);
    }
  }

  for (const element of document.querySelectorAll<HTMLInputElement>(
    "[data-i18n-placeholder]"
  )) {
    const key = element.dataset.i18nPlaceholder;

    if (key !== undefined) {
      element.placeholder = t(locale, key as I18nKey);
    }
  }
}

function renderAuthControls(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  const deviceFlow = getDeviceFlowRenderState(state.pendingAuth);

  elements.authAccount.textContent =
    state.githubAccount === null
      ? t(state.locale, "options.auth.signedOut")
      : t(state.locale, "options.auth.signedInAs", {
          login: state.githubAccount.login
        });
  elements.authStartButton.hidden = state.isGithubConnected;
  elements.authStartButton.disabled = state.authorizing;
  elements.authStartButton.textContent = state.authorizing
    ? t(state.locale, "options.auth.waitingAction")
    : t(state.locale, "action.signInGitHub");
  elements.authDisconnectButton.hidden = !state.isGithubConnected;
  elements.authDisconnectButton.textContent = t(
    state.locale,
    "action.disconnectGitHub"
  );
  elements.deviceFlow.hidden = deviceFlow.hidden;
  elements.userCode.textContent = deviceFlow.userCode;
  elements.openVerificationButton.textContent = t(
    state.locale,
    "action.copyCodeAndOpenGitHub"
  );
  elements.installAppButton.hidden = !state.isGithubConnected;
  elements.installAppButton.textContent = t(
    state.locale,
    "action.installGitHubApp"
  );
  renderInlineMessage(elements.authStatus, state.authMessage, state.locale);
}

function renderLanguageControls(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  for (const button of elements.languageButtons) {
    const isSelected = button.dataset.languageOption === state.uiLanguage;
    button.classList.toggle("selected", isSelected);
    button.setAttribute("aria-pressed", String(isSelected));
  }
}

function renderSetupFlow(
  setupSteps: Record<SetupFlowStepId, SetupStepElements>,
  state: OptionsRuntimeState
): void {
  const stepStates = getSetupFlowStepStates({
    isGithubConnected: state.isGithubConnected,
    syncRepository: state.syncRepository,
    syncBranch: state.syncBranch,
    connectionStatus: state.connectionStatus
  });

  for (const stepId of SETUP_FLOW_STEP_IDS) {
    const step = setupSteps[stepId];
    const stepState = stepStates[stepId];

    step.container.dataset.stepState = stepState;
    if (stepState === "active") {
      step.container.setAttribute("aria-current", "step");
    } else {
      step.container.removeAttribute("aria-current");
    }
    step.stateLabel.textContent = t(
      state.locale,
      SETUP_STEP_STATE_LABEL_KEYS[stepState]
    );
  }
}

function renderRepositorySelect(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  const filterState = getRepositoryFilterState(
    state.repositories,
    state.repositoryQuery
  );
  const listState = getRepositoryListRenderState(state, filterState);

  elements.repositorySelect.dataset.listState = listState;
  elements.repositorySelect.size = REPOSITORY_LIST_READY_SIZE;
  elements.repositorySelect.disabled = listState !== "ready";
  elements.repositorySelect.hidden = listState !== "ready";
  elements.repositoryListStatus.dataset.listState = listState;
  renderRepositoryListStatus(elements.repositoryListStatus, listState, state.locale);

  if (listState === "ready") {
    elements.repositorySelect.replaceChildren(
      ...filterState.visibleRepositories.map((repository) => {
        const option = document.createElement("option");
        option.value = repository.fullName;
        option.textContent = repository.private
          ? `${repository.fullName} (${t(state.locale, "options.suffix.private")})`
          : repository.fullName;
        return option;
      })
    );

    if (state.syncRepository === null) {
      elements.repositorySelect.selectedIndex = -1;
    } else {
      elements.repositorySelect.value = state.syncRepository.fullName;

      if (elements.repositorySelect.value !== state.syncRepository.fullName) {
        elements.repositorySelect.selectedIndex = -1;
      }
    }
  } else {
    elements.repositorySelect.replaceChildren();
    elements.repositorySelect.selectedIndex = -1;
  }

  const isSearchNoMatchMessage =
    state.repositoryMessage.i18nKey ===
    "options.message.noRepositorySearchMatches";

  if (
    listState === "no-matches" &&
    state.repositoryMessage.tone !== "error"
  ) {
    state.repositoryMessage = localizedMessage(
      "options.message.noRepositorySearchMatches",
      "warning"
    );
  } else if (isSearchNoMatchMessage && listState !== "no-matches") {
    state.repositoryMessage = EMPTY_MESSAGE;
  }
}

function getRepositoryListStatusKey(
  state: "ready" | "loading" | "empty" | "no-matches"
): I18nKey {
  switch (state) {
    case "ready":
      return "options.field.repositoryList";
    case "loading":
      return "options.repositoryList.loading";
    case "no-matches":
      return "options.repositoryList.noMatches";
    case "empty":
      return "options.repositoryList.empty";
  }
}

function renderRepositoryListStatus(
  element: HTMLDivElement,
  state: "ready" | "loading" | "empty" | "no-matches",
  locale: UiLocale
): void {
  element.hidden = state === "ready";
  element.textContent =
    state === "no-matches"
      ? `${t(locale, getRepositoryListStatusKey(state))} ${t(
          locale,
          "options.message.noRepositorySearchMatches"
        )}`
      : t(locale, getRepositoryListStatusKey(state));
}

function renderBranchSelect(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  elements.branchSelect.disabled =
    state.syncRepository === null || state.loadingBranches || state.branches.length === 0;

  elements.branchSelect.replaceChildren(
    ...state.branches.map((branch) => {
      const option = document.createElement("option");
      option.value = branch.name;
      option.textContent = branch.protected
        ? `${branch.name} (${t(state.locale, "options.suffix.protected")})`
        : branch.name;
      return option;
    })
  );

  if (state.syncBranch === null) {
    elements.branchSelect.selectedIndex = -1;
  } else {
    elements.branchSelect.value = state.syncBranch.name;
  }
}

function renderCreateBranchControls(
  elements: OptionsElements,
  state: OptionsRuntimeState
): void {
  const branchName = elements.createBranchInput.value.trim();
  const branchAlreadyExists = state.branches.some((branch) => branch.name === branchName);
  const canCreate =
    state.syncRepository !== null &&
    !state.loadingBranches &&
    !state.creatingBranch &&
    state.branches.length > 0 &&
    branchName.length > 0 &&
    !branchAlreadyExists;

  elements.createBranchInput.disabled =
    state.syncRepository === null || state.loadingBranches || state.creatingBranch;
  elements.createBranchButton.disabled = !canCreate;
  elements.createBranchButton.textContent = state.creatingBranch
    ? t(state.locale, "action.creating")
    : t(state.locale, "action.createBranch");

  if (
    branchName.length > 0 &&
    branchAlreadyExists &&
    state.createBranchMessage.text.length === 0
  ) {
    state.createBranchMessage = localizedMessage(
      "options.message.branchAlreadyExists",
      "warning"
    );
  }
}

function renderConnectionStatus(
  element: HTMLDivElement,
  status: ConnectionStatus,
  locale: UiLocale
): void {
  const view = getSharedConnectionStatusView(locale, status);
  element.className = `status-box ${view.tone}`;
  element.textContent = view.detail === null ? view.label : `${view.label}. ${view.detail}`;
}

function getOptionsLocale(preference: UiLanguagePreference): UiLocale {
  return resolveUiLocale(preference, getBrowserLanguage());
}

function setUiLanguage(
  state: OptionsRuntimeState,
  preference: UiLanguagePreference
): void {
  state.uiLanguage = preference;
  state.locale = getOptionsLocale(preference);
}

function getBrowserLanguage(): string | null {
  return typeof navigator === "undefined" ? null : navigator.language;
}

function renderInlineMessage(
  element: HTMLParagraphElement,
  message: InlineMessage,
  locale: UiLocale
): void {
  const baseClass = element.id === "save-status" ? "status-text" : "field-message";
  element.className = `${baseClass} ${message.tone === "neutral" ? "" : message.tone}`.trim();
  element.textContent =
    message.i18nKey === undefined
      ? message.text
      : t(locale, message.i18nKey, message.i18nParams ?? {});
}

function collectElements(): OptionsElements {
  return {
    form: requireElement("options-form", HTMLFormElement),
    status: requireElement("options-status", HTMLParagraphElement),
    setupSteps: collectSetupSteps(),
    authAccount: requireElement("github-auth-account", HTMLParagraphElement),
    authStartButton: requireElement("github-auth-start", HTMLButtonElement),
    authDisconnectButton: requireElement(
      "github-auth-disconnect",
      HTMLButtonElement
    ),
    authStatus: requireElement("github-auth-status", HTMLParagraphElement),
    deviceFlow: requireElement("github-device-flow", HTMLDivElement),
    userCode: requireElement("github-user-code", HTMLElement),
    openVerificationButton: requireElement(
      "github-open-verification",
      HTMLButtonElement
    ),
    installAppButton: requireElement("github-install-app", HTMLButtonElement),
    loadRepositoriesButton: requireElement("load-repositories", HTMLButtonElement),
    repositorySearchInput: requireElement("repository-search", HTMLInputElement),
    repositoryListStatus: requireElement("repository-list-status", HTMLDivElement),
    repositorySelect: requireElement("repository-select", HTMLSelectElement),
    repositoryStatus: requireElement("repository-status", HTMLParagraphElement),
    branchSelect: requireElement("branch-select", HTMLSelectElement),
    branchStatus: requireElement("branch-status", HTMLParagraphElement),
    createBranchInput: requireElement("create-branch-name", HTMLInputElement),
    createBranchButton: requireElement("create-branch", HTMLButtonElement),
    createBranchStatus: requireElement("create-branch-status", HTMLParagraphElement),
    autoSyncCheckbox: requireElement("auto-sync-enabled", HTMLInputElement),
    languageButtons: collectLanguageButtons(),
    testConnectionButton: requireElement("test-connection", HTMLButtonElement),
    connectionStatusBox: requireElement("connection-status", HTMLDivElement),
    cleanupRepositoryButton: requireElement(
      "cleanup-repository",
      HTMLButtonElement
    ),
    cleanupStatus: requireElement("cleanup-status", HTMLParagraphElement),
    saveButton: requireElement("save-settings", HTMLButtonElement),
    saveStatus: requireElement("save-status", HTMLParagraphElement)
  };
}

function collectSetupSteps(): Record<SetupFlowStepId, SetupStepElements> {
  return Object.fromEntries(
    SETUP_FLOW_STEP_IDS.map((stepId) => {
      const container = document.querySelector<HTMLElement>(
        `[data-setup-step="${stepId}"]`
      );

      if (container === null) {
        throw new Error(`Missing options setup step: ${stepId}`);
      }

      const stateLabel = container.querySelector<HTMLElement>(
        "[data-setup-step-state-label]"
      );

      if (stateLabel === null) {
        throw new Error(`Missing options setup step state label: ${stepId}`);
      }

      return [
        stepId,
        {
          container,
          stateLabel
        }
      ];
    })
  ) as Record<SetupFlowStepId, SetupStepElements>;
}

function collectLanguageButtons(): HTMLButtonElement[] {
  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-language-option]")
  ];

  if (buttons.length === 0) {
    throw new Error("Missing options element: language selector");
  }

  return buttons;
}

function requireElement<T extends HTMLElement>(
  id: string,
  constructor: { new (...args: never[]): T }
): T {
  const element = document.getElementById(id);

  if (!(element instanceof constructor)) {
    throw new Error(`Missing options element: ${id}`);
  }

  return element;
}

export async function readSettings(): Promise<PublicSettingsState> {
  const response = await sendRuntimeMessage<PublicSettingsState>({
    type: "settings:read"
  });

  if (!response.ok) {
    throw response.error;
  }

  return response.data;
}

export async function saveSettings(
  update: Partial<
    Pick<
      PublicSettingsState,
      | "syncRepository"
      | "syncBranch"
      | "autoSyncEnabled"
      | "uiLanguage"
      | "connectionStatus"
    >
  >
): Promise<PublicSettingsState> {
  const response = await sendRuntimeMessage<PublicSettingsState>({
    type: "settings:write",
    payload: {
      update
    }
  });

  if (!response.ok) {
    throw response.error;
  }

  return response.data;
}

function sendRuntimeMessage<T>(message: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response: RuntimeResponse<T> | undefined) => {
      const lastError = chrome.runtime.lastError;

      if (lastError !== undefined) {
        resolve({
          ok: false,
          error: normalizeOptionsExtensionStateError(lastError.message)
        });
        return;
      }

      if (response === undefined) {
        resolve({
          ok: false,
          error: normalizeOptionsExtensionStateError(
            "Background service worker did not respond."
          )
        });
        return;
      }

      resolve(response);
    });
  });
}

function createConnectionStatus(
  code: ConnectionStatusCode,
  error: NormalizedError | null = null,
  checkedAt: IsoDateString | null = new Date().toISOString()
): ConnectionStatus {
  return {
    code,
    checkedAt,
    error
  };
}

function mergeRepositories(
  repositories: SyncRepository[],
  additional: SyncRepository[]
): SyncRepository[] {
  const byFullName = new Map<string, SyncRepository>();

  for (const repository of [...repositories, ...additional]) {
    byFullName.set(repository.fullName, repository);
  }

  return [...byFullName.values()].sort((left, right) =>
    left.fullName.localeCompare(right.fullName)
  );
}

function mergeBranches(branches: SyncBranch[], additional: SyncBranch[]): SyncBranch[] {
  const byName = new Map<string, SyncBranch>();

  for (const branch of [...branches, ...additional]) {
    byName.set(branch.name, branch);
  }

  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

if (typeof document !== "undefined") {
  void initOptionsPage();
}
