import type { NormalizedError, NormalizedErrorCode } from "./errors";
import { t, type I18nKey, type UiLocale } from "./i18n";
import type { ToastAction } from "./messages";
import type { CodingPlatform, SyncHistoryEntry, SyncStatus } from "./types";
import type {
  ConnectionStatus,
  ConnectionStatusCode,
  PublicSettingsState
} from "./storageSchema";

export type Tone = "neutral" | "success" | "warning" | "error";
export type SemanticStateTone =
  | "neutral"
  | "success"
  | "warning"
  | "failed"
  | "progress"
  | "disabled";

export interface ConnectionStatusView {
  label: string;
  detail: string | null;
  tone: Tone;
}

export interface SetupStatusView {
  label: string;
  detail: string;
  tone: Tone;
}

export interface FailureDetailView {
  summary: string;
  detailLines: string[];
}

export interface ToastActionView {
  action: ToastAction;
  label: string;
  syncHistoryEntryId: string | null;
  retryBundleId: string | null;
  primary: boolean;
}

export interface ToastViewModel {
  title: string;
  detail: string | null;
  tone: Tone;
  actions: ToastActionView[];
  autoDismissMs: number | null;
}

export interface ToastModelInput {
  status: SyncStatus;
  syncHistoryEntry: SyncHistoryEntry | null;
  error: NormalizedError | null;
  canRetry?: boolean;
}

export function getConnectionStatusView(
  locale: UiLocale,
  status: ConnectionStatus | ConnectionStatusCode,
  error: NormalizedError | null = null
): ConnectionStatusView {
  const statusCode = typeof status === "string" ? status : status.code;
  const statusError = error ?? (typeof status === "string" ? null : status.error);
  const detail = statusError === null ? null : getLocalizedErrorMessage(locale, statusError);

  switch (statusCode) {
    case "not_tested":
      return view(t(locale, "status.notTested"), detail, "neutral");
    case "testing":
      return view(t(locale, "status.testing"), detail, "neutral");
    case "connected":
      return view(t(locale, "status.connected"), detail, "success");
    case "branch_created":
      return view(t(locale, "status.branchCreated"), detail, "success");
    case "no_accessible_repositories":
      return view(
        t(locale, "status.noOwnedRepositories"),
        detail ?? t(locale, "detail.noOwnedRepositories"),
        "warning"
      );
    case "repository_not_found":
      return view(t(locale, "status.repositoryNotFound"), detail, "error");
    case "branch_not_found":
      return view(t(locale, "status.branchNotFound"), detail, "error");
    case "branch_create_failed":
      return view(t(locale, "status.branchCreateFailed"), detail, "error");
    case "auth_failed":
      return view(t(locale, "status.authFailed"), detail, "error");
    case "login_required":
      return view(t(locale, "status.githubConnectionRequired"), detail, "warning");
    case "authorizing":
      return view(t(locale, "status.authorizing"), detail, "neutral");
    case "installation_required":
      return view(t(locale, "status.installationRequired"), detail, "warning");
    case "device_flow_expired":
      return view(t(locale, "status.deviceFlowExpired"), detail, "warning");
    case "device_flow_denied":
      return view(t(locale, "status.deviceFlowDenied"), detail, "error");
    case "token_refresh_failed":
      return view(t(locale, "status.tokenRefreshFailed"), detail, "error");
    case "token_expired":
      return view(t(locale, "status.tokenExpired"), detail, "error");
    case "rate_limited":
      return view(t(locale, "status.rateLimited"), detail, "warning");
    case "network_failed":
      return view(t(locale, "status.networkFailed"), detail, "warning");
  }
}

export function getSetupStatusView(
  locale: UiLocale,
  settings: PublicSettingsState | null
): SetupStatusView {
  if (settings === null) {
    return {
      label: t(locale, "status.loadingSettings"),
      detail: t(locale, "detail.loadingSettings"),
      tone: "neutral"
    };
  }

  if (!settings.isGithubConnected) {
    return {
      label: t(locale, "status.githubConnectionRequired"),
      detail: t(locale, "detail.githubConnectionRequired"),
      tone: "warning"
    };
  }

  if (settings.syncRepository === null) {
    return {
      label: t(locale, "status.repositoryRequired"),
      detail: t(locale, "detail.repositoryRequired"),
      tone: "warning"
    };
  }

  if (settings.syncBranch === null) {
    return {
      label: t(locale, "status.branchRequired"),
      detail: t(locale, "detail.branchRequired"),
      tone: "warning"
    };
  }

  const target = `${settings.syncRepository.fullName} / ${settings.syncBranch.name}`;

  if (!settings.autoSyncEnabled) {
    return {
      label: t(locale, "status.autoSyncOff"),
      detail: t(locale, "detail.autoSyncOffConfigured", { target }),
      tone: "warning"
    };
  }

  switch (settings.connectionStatus.code) {
    case "connected":
    case "branch_created":
      return {
        label: t(locale, "status.readyToSync"),
        detail: target,
        tone: "success"
      };
    case "not_tested":
      return {
        label: t(locale, "status.connectionNotTested"),
        detail: t(locale, "detail.connectionNotTested", { target }),
        tone: "neutral"
      };
    case "testing":
      return {
        label: t(locale, "status.testing"),
        detail: target,
        tone: "neutral"
      };
    case "no_accessible_repositories":
    case "repository_not_found":
    case "branch_not_found":
    case "branch_create_failed":
    case "auth_failed":
    case "login_required":
    case "authorizing":
    case "installation_required":
    case "device_flow_expired":
    case "device_flow_denied":
    case "token_refresh_failed":
    case "token_expired":
    case "rate_limited":
    case "network_failed": {
      const connection = getConnectionStatusView(locale, settings.connectionStatus);

      return {
        label: connection.label,
        detail: connection.detail ?? t(locale, "detail.connectionCheckSaved"),
        tone: connection.tone
      };
    }
  }
}

export function getFailureDetailView(
  locale: UiLocale,
  syncHistoryEntry: SyncHistoryEntry
): FailureDetailView | null {
  if (syncHistoryEntry.error === null) {
    return null;
  }

  const detailLines = [
    t(locale, "failure.code", {
      code: syncHistoryEntry.error.code
    })
  ];

  if (
    syncHistoryEntry.error.debugMessage !== null &&
    syncHistoryEntry.error.debugMessage.length > 0
  ) {
    detailLines.push(
      t(locale, "failure.detail", {
        detail: syncHistoryEntry.error.debugMessage
      })
    );
  }

  if (isExtractFailedCode(syncHistoryEntry.error.code)) {
    detailLines.push(t(locale, "detail.noCommitDataRetryUnavailable"));
  } else if (
    syncHistoryEntry.retryBundleId === null &&
    syncHistoryEntry.status === "failed"
  ) {
    detailLines.push(t(locale, "detail.retryBundleUnavailable"));
  }

  return {
    summary: getLocalizedErrorMessage(locale, syncHistoryEntry.error),
    detailLines
  };
}

export function getSyncStatusLabel(locale: UiLocale, status: SyncStatus): string {
  switch (status) {
    case "setup_required":
      return t(locale, "status.setupRequired");
    case "auto_sync_disabled":
      return t(locale, "status.autoSyncOff");
    case "syncing":
      return t(locale, "status.syncing");
    case "synced":
      return t(locale, "status.synced");
    case "unsupported_language":
      return t(locale, "status.unsupportedLanguage");
    case "failed":
      return t(locale, "status.failed");
    case "retrying":
      return t(locale, "status.retrying");
  }
}

export function getSyncStatusTone(status: SyncStatus): Tone {
  switch (status) {
    case "synced":
      return "success";
    case "setup_required":
    case "auto_sync_disabled":
    case "unsupported_language":
      return "warning";
    case "failed":
      return "error";
    case "syncing":
    case "retrying":
      return "neutral";
  }
}

export function getSyncStatusSemanticTone(
  status: SyncStatus
): SemanticStateTone {
  switch (status) {
    case "synced":
      return "success";
    case "setup_required":
    case "auto_sync_disabled":
    case "unsupported_language":
      return "warning";
    case "failed":
      return "failed";
    case "syncing":
    case "retrying":
      return "progress";
  }
}

export function createToastViewModel(
  locale: UiLocale,
  input: ToastModelInput
): ToastViewModel {
  switch (input.status) {
    case "setup_required":
      return {
        title: t(locale, "status.githubConnectionRequired"),
        detail: t(locale, "detail.toastSetupRequired"),
        tone: "warning",
        actions: [
          toastAction("open_options", t(locale, "action.openOptions"), null, null, true)
        ],
        autoDismissMs: null
      };
    case "auto_sync_disabled":
      return {
        title: t(locale, "toast.autoSyncOffTitle"),
        detail: t(locale, "detail.toastAutoSyncOff"),
        tone: "warning",
        actions: [
          toastAction("open_options", t(locale, "action.openOptions"), null, null, true)
        ],
        autoDismissMs: 7000
      };
    case "syncing":
      return {
        title: t(locale, "toast.syncingTitle"),
        detail: describeSyncHistoryEntry(locale, input.syncHistoryEntry),
        tone: "neutral",
        actions: [],
        autoDismissMs: null
      };
    case "retrying":
      return {
        title: t(locale, "toast.retryingTitle"),
        detail: describeSyncHistoryEntry(locale, input.syncHistoryEntry),
        tone: "neutral",
        actions: [],
        autoDismissMs: null
      };
    case "synced":
      return {
        title: t(locale, "toast.syncedTitle"),
        detail: describeSyncHistoryEntry(locale, input.syncHistoryEntry),
        tone: "success",
        actions: successActions(locale, input.syncHistoryEntry),
        autoDismissMs: 5000
      };
    case "unsupported_language":
      return {
        title: t(locale, "status.unsupportedLanguage"),
        detail: unsupportedDetail(locale, input.syncHistoryEntry),
        tone: "warning",
        actions: [],
        autoDismissMs: 8000
      };
    case "failed":
      return {
        title: t(locale, "toast.failedTitle"),
        detail: failureDetail(
          locale,
          input.error ?? input.syncHistoryEntry?.error ?? null
        ),
        tone: "error",
        actions: failureActions(locale, input),
        autoDismissMs: null
      };
  }
}

export function getPlatformLabel(codingPlatform: CodingPlatform): string {
  if (codingPlatform === "programmers") {
    return "Programmers";
  }

  return codingPlatform === "swea" ? "SWEA" : "LeetCode";
}

export function getSyncHistoryEntryLanguageLabel(
  locale: UiLocale,
  syncHistoryEntry: Pick<SyncHistoryEntry, "language" | "supportedLanguage">
): string {
  if (syncHistoryEntry.supportedLanguage === "python3") {
    return "Python3";
  }

  if (syncHistoryEntry.supportedLanguage === "swift") {
    return "Swift";
  }

  return syncHistoryEntry.language.trim().length > 0
    ? syncHistoryEntry.language
    : t(locale, "label.unknownLanguage");
}

export function getUnsupportedLanguageReason(locale: UiLocale): string {
  return t(locale, "detail.unsupportedNoCommit");
}

function successActions(
  locale: UiLocale,
  syncHistoryEntry: SyncHistoryEntry | null
): ToastActionView[] {
  const actions: ToastActionView[] = [];

  if (
    syncHistoryEntry?.commitUrl !== null &&
    syncHistoryEntry?.commitUrl !== undefined
  ) {
    actions.push(
      toastAction(
        "open_commit",
        t(locale, "action.commit"),
        syncHistoryEntry.id,
        null,
        true
      )
    );
  }

  if (syncHistoryEntry?.fileUrl !== null && syncHistoryEntry?.fileUrl !== undefined) {
    actions.push(
      toastAction(
        "open_file",
        t(locale, "action.file"),
        syncHistoryEntry.id,
        null,
        false
      )
    );
  }

  actions.push(
    toastAction(
      "dismiss",
      t(locale, "action.dismiss"),
      null,
      null,
      actions.length === 0
    )
  );

  return actions;
}

function failureActions(
  locale: UiLocale,
  input: ToastModelInput
): ToastActionView[] {
  const error = input.error ?? input.syncHistoryEntry?.error ?? null;

  if (error !== null && isExtractFailedCode(error.code)) {
    return [];
  }

  const canRetry =
    input.canRetry !== false &&
    typeof input.syncHistoryEntry?.retryBundleId === "string";

  if (canRetry) {
    return [
      toastAction(
        "retry",
        t(locale, "action.retry"),
        input.syncHistoryEntry?.id ?? null,
        input.syncHistoryEntry?.retryBundleId ?? null,
        true
      ),
      toastAction("open_options", t(locale, "action.openOptions"), null, null, false)
    ];
  }

  return [toastAction("open_options", t(locale, "action.openOptions"), null, null, true)];
}

function failureDetail(locale: UiLocale, error: NormalizedError | null): string {
  return error === null
    ? t(locale, "detail.toastFailureFallback")
    : getLocalizedErrorMessage(locale, error);
}

/** locale별 문구가 있는 normalized error code.
 *
 * `userMessage`는 영어 한 벌이다. 여기 있는 code는 표시할 때 i18n key로 고른다
 * (docs/UI_GUIDE.md Language / Localization). 없는 code는 `userMessage`를 그대로 쓴다. */
const LOCALIZED_ERROR_MESSAGE_KEYS = {
  runtime_sender_rejected: "error.runtimeSenderRejected"
} as const satisfies Partial<Record<NormalizedErrorCode, I18nKey>>;

export function getErrorMessageI18nKey(code: NormalizedErrorCode): I18nKey | null {
  return code in LOCALIZED_ERROR_MESSAGE_KEYS
    ? LOCALIZED_ERROR_MESSAGE_KEYS[code as keyof typeof LOCALIZED_ERROR_MESSAGE_KEYS]
    : null;
}

/** 오류를 Options·Popup의 inline message로 바꾼다.
 *
 * locale별 문구가 있는 code는 i18n key를 담아 그릴 때 locale로 고르게 한다. */
export function toErrorInlineMessage(error: NormalizedError): {
  text: string;
  tone: Tone;
  i18nKey?: I18nKey;
} {
  const i18nKey = getErrorMessageI18nKey(error.code);

  return i18nKey === null
    ? { text: error.userMessage, tone: "error" }
    : { text: error.userMessage, tone: "error", i18nKey };
}

export function getLocalizedErrorMessage(locale: UiLocale, error: NormalizedError): string {
  const key = getErrorMessageI18nKey(error.code);

  return key === null ? error.userMessage : t(locale, key);
}

function unsupportedDetail(
  locale: UiLocale,
  syncHistoryEntry: SyncHistoryEntry | null
): string {
  if (
    syncHistoryEntry?.language !== undefined &&
    syncHistoryEntry.language.trim().length > 0
  ) {
    return t(locale, "detail.unsupportedLanguageNamed", {
      language: syncHistoryEntry.language
    });
  }

  return t(locale, "detail.unsupportedLanguageDefault");
}

function describeSyncHistoryEntry(
  locale: UiLocale,
  syncHistoryEntry: SyncHistoryEntry | null
): string | null {
  if (syncHistoryEntry === null) {
    return null;
  }

  const title = getToastEntryTitle(syncHistoryEntry);
  const language = getSyncHistoryEntryLanguageLabel(locale, syncHistoryEntry);

  if (title.length === 0 && language.length === 0) {
    return null;
  }

  if (language.length === 0) {
    return title;
  }

  return t(locale, "detail.syncInLanguage", { title, language });
}

function getToastEntryTitle(syncHistoryEntry: SyncHistoryEntry): string {
  const title = syncHistoryEntry.problemTitle?.trim() ?? "";
  const titleSlug = syncHistoryEntry.titleSlug.trim();
  const frontendId = syncHistoryEntry.problemFrontendId?.trim() ?? "";

  if (title.length > 0) {
    return title;
  }

  if (titleSlug.length > 0) {
    return titleSlug;
  }

  if (frontendId.length > 0) {
    return `${getPlatformLabel(syncHistoryEntry.codingPlatform)} ${frontendId}`;
  }

  return getPlatformLabel(syncHistoryEntry.codingPlatform);
}

function toastAction(
  action: ToastAction,
  label: string,
  syncHistoryEntryId: string | null,
  retryBundleId: string | null,
  primary: boolean
): ToastActionView {
  return {
    action,
    label,
    syncHistoryEntryId,
    retryBundleId,
    primary
  };
}

/** DOM에서 source를 읽지 못해 commit 데이터 자체가 없는 실패인지.
 *
 * Retry Bundle이 만들어지지 않으므로 retry action을 제공할 수 없다. 플랫폼마다
 * 코드가 다르지만 UI에서의 의미는 같다. */
export function isExtractFailedCode(code: NormalizedErrorCode): boolean {
  return code === "programmers_extract_failed" || code === "swea_extract_failed";
}

function view(
  label: string,
  detail: string | null,
  tone: Tone
): ConnectionStatusView {
  return {
    label,
    detail,
    tone
  };
}
