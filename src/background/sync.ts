import {
  createEmptySolutionCatalog,
  hasCommittedAcceptedSource,
  mergeSolutionCatalogEntryWithResult,
  parseSolutionCatalogJson
} from "../shared/solutionCatalog";
import { mergeReadmeManagedBlock, renderManagedReadmeTable } from "../shared/readme";
import { buildGitTreeFiles } from "../shared/githubTree";
import { buildSolutionPath, sanitizeProgrammersFilename } from "../shared/paths";
import { getPlatformPolicy } from "../shared/platformPolicy";
import { mapProgrammersLanguage, mapSweaLanguage } from "../shared/language";
import { normalizeError, normalizeLeetCodeError } from "../shared/errorNormalize";
import type { NormalizedError, NormalizedErrorCode } from "../shared/errors";
import type {
  AcceptedSubmission,
  CodingPlatform,
  SyncBranch,
  IsoDateString,
  LeetCodeLanguage,
  ProblemMetadata,
  SyncRepository,
  RetryBundle,
  SyncDeduplicationKey,
  SyncHistoryEntry,
  SyncStatus
} from "../shared/types";
import type { SyncHistoryState } from "../shared/storageSchema";
import { CODING_PLATFORMS } from "../shared/types";
import type {
  AcceptedDetectedPayload,
  BackgroundToContentPopupMessage,
  RepositoryCleanupResult
} from "../shared/messages";
import { SYNC_HISTORY_UPDATED_TYPE } from "../shared/messages";
import {
  RETRY_BUNDLE_TTL_MS,
  type ExtensionStorage
} from "./storage";
import {
  buildGitHubCommitMessage,
  type BranchSnapshot,
  type CommitConflictRetryContext,
  type CommitGitDataInput,
  type CommitGitDataPayload,
  type CommitGitDataResult,
  type ReadBranchHeadInput,
  type ReadBranchSnapshotInput
} from "./client/github";
import type { LatestAcceptedSubmissionResult } from "./client/leetcode";
import {
  resolveProgrammersSource,
  resolveSweaSource,
  getInitialTitleSlug,
  getInitialProblemTitle,
  getInitialLanguage,
  explicitError,
  type ResolvedSource
} from "./sourceResolver";

const UNUSED_LEGACY_RETRY_BUNDLE_COMMIT_MESSAGE = "";

const REPOSITORY_CLEANUP_COMMIT_MESSAGE = "chore: README 표 형식을 정리한다";

export type SyncBroadcast = (
  message: BackgroundToContentPopupMessage,
  target?: SyncBroadcastTarget
) => Promise<void> | void;

export interface SyncBroadcastTarget {
  tabId?: number;
}

export interface SyncLeetCodeClient {
  fetchProblemMetadata(titleSlug: string): Promise<ProblemMetadata>;
  fetchLatestAcceptedSubmission(
    titleSlug: string
  ): Promise<LatestAcceptedSubmissionResult>;
}

export interface SyncGitHubClient {
  commitFiles(input: CommitGitDataInput): Promise<CommitGitDataResult>;
  /**
   * projection 파일을 다시 만들려면 기존 내용을 읽어야 한다. 읽기와 commit의 parent가 같은
   * branch 상태여야 다른 writer의 Catalog 항목과 README 수동 내용을 덮지 않으므로, 파일마다
   * branch를 읽지 않고 한 snapshot에서 읽는다. optional로 두면 읽기를 못 하는 client가
   * 주입됐을 때 "바꿀 게 없다"와 구분되지 않으므로 필수 method로 요구한다.
   */
  readBranchSnapshot(input: ReadBranchSnapshotInput): Promise<BranchSnapshot>;
  /** Catalog가 이미 반영을 보여줘 commit을 건너뛸 때 processed 기록에 남길 head를 읽는다. */
  readBranchHead(input: ReadBranchHeadInput): Promise<SyncBranch>;
}

export type GitHubClientFactory = () => SyncGitHubClient;

export type SyncClock = () => IsoDateString;
export type SyncIdFactory = (prefix: "record" | "retry") => string;

export interface SyncOrchestratorOptions {
  storage: ExtensionStorage;
  leetcode: SyncLeetCodeClient;
  githubClientFactory: GitHubClientFactory;
  broadcast?: SyncBroadcast;
  now?: SyncClock;
  createId?: SyncIdFactory;
}

export type AcceptedSyncOutcome =
  | {
      kind: "recorded";
      syncHistoryEntry: SyncHistoryEntry;
      syncHistory: SyncHistoryState;
    }
  | { kind: "duplicate_processed"; syncDeduplicationKey: SyncDeduplicationKey }
  | { kind: "duplicate_in_flight"; syncDeduplicationKey: SyncDeduplicationKey };

export type RetrySyncOutcome =
  | {
      kind: "recorded";
      syncHistoryEntry: SyncHistoryEntry;
      syncHistory: SyncHistoryState;
    }
  | {
      kind: "missing_retry_bundle";
      syncHistoryEntry: SyncHistoryEntry;
      syncHistory: SyncHistoryState;
    }
  | { kind: "duplicate_processed"; syncDeduplicationKey: SyncDeduplicationKey }
  | { kind: "duplicate_in_flight"; syncDeduplicationKey: SyncDeduplicationKey };

export interface SyncOrchestrator {
  handleAcceptedDetected(
    payload: AcceptedDetectedPayload,
    target?: SyncBroadcastTarget
  ): Promise<AcceptedSyncOutcome>;
  handleRetry(
    retryBundleId: string,
    target?: SyncBroadcastTarget
  ): Promise<RetrySyncOutcome>;
  cleanupRepository(
    syncRepository: SyncRepository,
    syncBranch: SyncBranch
  ): Promise<RepositoryCleanupResult>;
}

interface PreparedCommit {
  syncDeduplicationKey: SyncDeduplicationKey;
  problem: ProblemMetadata;
  submission: AcceptedSubmission;
  syncRepository: SyncRepository;
  syncBranch: SyncBranch;
  solutionPath: string;
  solutionReadmePath: string;
  solutionCatalogPath: string;
}

/**
 * `commitSha`가 `null`이면 이 Accepted가 Sync Branch에 이미 있어 commit하지 않았다는
 * 뜻이다(ADR 0042). 그때 `branch.sha`는 그 사실을 확인한 branch head다.
 */
type SyncCommitResult = Pick<
  CommitGitDataResult,
  "repository" | "branch" | "commitSha" | "commitUrl" | "fileUrls"
>;

interface CommitPayloadBuildInput {
  problem: ProblemMetadata;
  submission: AcceptedSubmission;
  syncDeduplicationKey: SyncDeduplicationKey;
  solutionPath: string;
  solutionReadmePath: string;
  solutionCatalogPath: string;
  existingSolutionCatalogText: string | null;
  existingReadmeText: string | null;
  syncedAt: IsoDateString;
}

interface RecordInput {
  status: SyncStatus;
  codingPlatform?: SyncDeduplicationKey["codingPlatform"];
  titleSlug: string;
  problemTitle?: string | null;
  problemFrontendId?: string | null;
  language?: string;
  supportedLanguage?: SyncDeduplicationKey["language"] | null;
  syncDeduplicationKey?: SyncDeduplicationKey | null;
  syncRepository?: SyncRepository | null;
  syncBranchName?: string | null;
  solutionPath?: string | null;
  commitSha?: string | null;
  commitUrl?: string | null;
  fileUrl?: string | null;
  error?: NormalizedError | null;
  retryBundleId?: string | null;
  timestamp?: IsoDateString;
}

export function createSyncOrchestrator(
  options: SyncOrchestratorOptions
): SyncOrchestrator {
  const broadcast = options.broadcast ?? noopBroadcast;
  const now = options.now ?? (() => new Date().toISOString());
  const createId = options.createId ?? defaultCreateId;

  async function handleAcceptedDetected(
    payload: AcceptedDetectedPayload,
    target?: SyncBroadcastTarget
  ): Promise<AcceptedSyncOutcome> {
    const settings = await options.storage.getSettings();
    const githubAuth = await options.storage.getGitHubAuth();
    const initialTimestamp = now();
    const initialTitleSlug = getInitialTitleSlug(payload);
    await options.storage.pruneRetryBundles(initialTimestamp);
    await options.storage.pruneSyncDeduplicationKeyLocks(initialTimestamp);
    await options.storage.pruneProcessedSyncDeduplicationKeys(initialTimestamp);

    if (!hasRequiredSetup(settings, githubAuth !== null)) {
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "setup_required",
        codingPlatform: payload.codingPlatform,
        titleSlug: initialTitleSlug,
        problemTitle: getInitialProblemTitle(payload),
        language: getInitialLanguage(payload),
        error: explicitError("setup_required", "GitHub connection required."),
        timestamp: initialTimestamp
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    }

    if (!settings.autoSyncEnabled) {
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "auto_sync_disabled",
        codingPlatform: payload.codingPlatform,
        titleSlug: initialTitleSlug,
        problemTitle: getInitialProblemTitle(payload),
        language: getInitialLanguage(payload),
        syncRepository: settings.syncRepository,
        syncBranchName: settings.syncBranch.name,
        error: explicitError("auto_sync_disabled", "Auto Sync is off."),
        timestamp: initialTimestamp
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    }

    let source: ResolvedSource;

    try {
      source = await resolveAcceptedSource(payload);
    } catch (error) {
      const normalized =
        payload.codingPlatform === "leetcode"
          ? normalizeLeetCodeError(error)
          : normalizeError(error);
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "failed",
        codingPlatform: payload.codingPlatform,
        titleSlug: initialTitleSlug,
        problemTitle: getInitialProblemTitle(payload),
        language: getInitialLanguage(payload),
        syncRepository: settings.syncRepository,
        syncBranchName: settings.syncBranch.name,
        error: normalized,
        timestamp: now()
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    }

    if (source.kind === "extract_failed") {
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "failed",
        codingPlatform: payload.codingPlatform,
        titleSlug: source.titleSlug,
        problemTitle: source.problemTitle,
        problemFrontendId: source.problemFrontendId,
        language: source.language,
        syncRepository: settings.syncRepository,
        syncBranchName: settings.syncBranch.name,
        error: source.error,
        timestamp: now()
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    }

    if (source.kind === "unsupported_language") {
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "unsupported_language",
        codingPlatform: payload.codingPlatform,
        titleSlug: source.problem.titleSlug,
        problemTitle: source.problem.title,
        problemFrontendId: source.problem.frontendId,
        language: source.submission.language,
        syncRepository: settings.syncRepository,
        syncBranchName: settings.syncBranch.name,
        error: explicitError(
          "unsupported_language",
          `Unsupported ${payload.codingPlatform} language: ${source.submission.language}`
        ),
        timestamp: now()
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    }

    const prepared = prepareCommit(
      source.problem,
      source.submission,
      source.syncDeduplicationKey,
      settings.syncRepository,
      settings.syncBranch
    );

    if (await options.storage.hasProcessedSyncDeduplicationKey(prepared.syncDeduplicationKey)) {
      return {
        kind: "duplicate_processed",
        syncDeduplicationKey: prepared.syncDeduplicationKey
      };
    }

    const locked = await options.storage.acquireSyncDeduplicationKeyLock(
      prepared.syncDeduplicationKey,
      now()
    );

    if (!locked) {
      return {
        kind: "duplicate_in_flight",
        syncDeduplicationKey: prepared.syncDeduplicationKey
      };
    }

    try {
      if (await options.storage.hasProcessedSyncDeduplicationKey(prepared.syncDeduplicationKey)) {
        return {
          kind: "duplicate_processed",
          syncDeduplicationKey: prepared.syncDeduplicationKey
        };
      }

      await broadcastStatus(
        makeSyncHistoryEntry({
          status: "syncing",
          codingPlatform: prepared.syncDeduplicationKey.codingPlatform,
          titleSlug: prepared.problem.titleSlug,
          problemTitle: prepared.problem.title,
          problemFrontendId: prepared.problem.frontendId,
          language: prepared.submission.language,
          supportedLanguage: prepared.syncDeduplicationKey.language,
          syncDeduplicationKey: prepared.syncDeduplicationKey,
          syncRepository: prepared.syncRepository,
          syncBranchName: prepared.syncBranch.name,
          solutionPath: prepared.solutionPath,
          timestamp: now()
        }),
        null,
        target
      );

      const github = options.githubClientFactory();
      let payload: CommitGitDataPayload | null;
      let base: BranchSnapshot;

      try {
        base = await readPreparedSnapshot(github, prepared);
        payload = await buildCommitPayloadFromSnapshot(base, prepared, now());
      } catch (error) {
        const normalized = normalizeError(error);
        const syncHistoryEntry = makeSyncHistoryEntry({
          status: "failed",
          codingPlatform: prepared.syncDeduplicationKey.codingPlatform,
          titleSlug: prepared.problem.titleSlug,
          problemTitle: prepared.problem.title,
          problemFrontendId: prepared.problem.frontendId,
          language: prepared.submission.language,
          supportedLanguage: prepared.syncDeduplicationKey.language,
          syncDeduplicationKey: prepared.syncDeduplicationKey,
          syncRepository: prepared.syncRepository,
          syncBranchName: prepared.syncBranch.name,
          solutionPath: prepared.solutionPath,
          error: normalized,
          timestamp: now()
        });

        return recordAndBroadcast(syncHistoryEntry, target);
      }

      const result = await commitPreparedPayload(github, prepared, payload, now(), base);
      const syncedAt = now();
      await options.storage.markSyncDeduplicationKeyProcessed(
        prepared.syncDeduplicationKey,
        {
          commitSha: processedCommitSha(result),
          solutionPath: prepared.solutionPath
        },
        syncedAt
      );
      // 이전 실패나 응답 유실로 남은 같은 key의 Retry Bundle은 더 이상 필요 없다.
      await options.storage.removeRetryBundlesBySyncDeduplicationKey(
        prepared.syncDeduplicationKey
      );

      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "synced",
        codingPlatform: prepared.syncDeduplicationKey.codingPlatform,
        titleSlug: prepared.problem.titleSlug,
        problemTitle: prepared.problem.title,
        problemFrontendId: prepared.problem.frontendId,
        language: prepared.submission.language,
        supportedLanguage: prepared.syncDeduplicationKey.language,
        syncDeduplicationKey: prepared.syncDeduplicationKey,
        syncRepository: result.repository,
        syncBranchName: result.branch.name,
        solutionPath: prepared.solutionPath,
        commitSha: result.commitSha,
        commitUrl: result.commitUrl,
        fileUrl: result.fileUrls[prepared.solutionPath] ?? null,
        timestamp: syncedAt
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    } catch (error) {
      const normalized = normalizeError(error);
      const retryBundle = makeRetryBundle(prepared, normalized, now());
      await options.storage.saveRetryBundle(retryBundle, retryBundle.createdAt);

      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "failed",
        codingPlatform: prepared.syncDeduplicationKey.codingPlatform,
        titleSlug: prepared.problem.titleSlug,
        problemTitle: prepared.problem.title,
        problemFrontendId: prepared.problem.frontendId,
        language: prepared.submission.language,
        supportedLanguage: prepared.syncDeduplicationKey.language,
        syncDeduplicationKey: prepared.syncDeduplicationKey,
        syncRepository: prepared.syncRepository,
        syncBranchName: prepared.syncBranch.name,
        solutionPath: prepared.solutionPath,
        error: normalized,
        retryBundleId: retryBundle.id,
        timestamp: retryBundle.createdAt
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    } finally {
      await options.storage.releaseSyncDeduplicationKeyLock(prepared.syncDeduplicationKey);
    }
  }

  async function resolveAcceptedSource(
    payload: AcceptedDetectedPayload
  ): Promise<ResolvedSource> {
    if (payload.codingPlatform === "leetcode") {
      return resolveLeetCodeSource(payload.titleSlug);
    }

    if (payload.codingPlatform === "swea") {
      return resolveSweaSource(payload);
    }

    return resolveProgrammersSource(payload);
  }

  async function resolveLeetCodeSource(titleSlug: string): Promise<ResolvedSource> {
    const [problem, accepted] = await Promise.all([
      options.leetcode.fetchProblemMetadata(titleSlug),
      options.leetcode.fetchLatestAcceptedSubmission(titleSlug)
    ]);

    if (!accepted.syncable) {
      return {
        kind: "unsupported_language",
        problem,
        submission: accepted.submission
      };
    }

    return {
      kind: "syncable",
      problem,
      submission: accepted.submission,
      syncDeduplicationKey: accepted.syncDeduplicationKey
    };
  }

  async function handleRetry(
    retryBundleId: string,
    target?: SyncBroadcastTarget
  ): Promise<RetrySyncOutcome> {
    const timestamp = now();
    await options.storage.pruneRetryBundles(timestamp);
    await options.storage.pruneSyncDeduplicationKeyLocks(timestamp);
    await options.storage.pruneProcessedSyncDeduplicationKeys(timestamp);

    const retryBundle = await options.storage.getRetryBundle(retryBundleId);

    if (retryBundle === null) {
      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "failed",
        titleSlug: "",
        error: explicitError("github_commit_failed", "Retry Bundle is missing or expired."),
        timestamp
      });
      const syncHistory = await appendAndBroadcast(syncHistoryEntry, target);

      return {
        kind: "missing_retry_bundle",
        syncHistoryEntry,
        syncHistory
      };
    }

    if (
      await options.storage.hasProcessedSyncDeduplicationKey(
        retryBundle.syncDeduplicationKey
      )
    ) {
      await options.storage.removeRetryBundlesBySyncDeduplicationKey(
        retryBundle.syncDeduplicationKey
      );

      return {
        kind: "duplicate_processed",
        syncDeduplicationKey: retryBundle.syncDeduplicationKey
      };
    }

    const locked = await options.storage.acquireSyncDeduplicationKeyLock(
      retryBundle.syncDeduplicationKey,
      now()
    );

    if (!locked) {
      return {
        kind: "duplicate_in_flight",
        syncDeduplicationKey: retryBundle.syncDeduplicationKey
      };
    }

    try {
      // 확인과 lock 사이에 같은 key의 처리가 끝나고 lock이 풀렸을 수 있다.
      if (
        await options.storage.hasProcessedSyncDeduplicationKey(
          retryBundle.syncDeduplicationKey
        )
      ) {
        await options.storage.removeRetryBundlesBySyncDeduplicationKey(
        retryBundle.syncDeduplicationKey
      );

        return {
          kind: "duplicate_processed",
          syncDeduplicationKey: retryBundle.syncDeduplicationKey
        };
      }

      const githubAuth = await options.storage.getGitHubAuth();

      if (githubAuth === null) {
        throw explicitError("github_login_required", "GitHub login is required.");
      }

      await broadcastStatus(
        makeSyncHistoryEntry({
          status: "retrying",
          codingPlatform: retryBundle.codingPlatform,
          titleSlug: retryBundle.problem.titleSlug,
          problemTitle: retryBundle.problem.title,
          problemFrontendId: retryBundle.problem.frontendId,
          language: retryBundle.submission.language,
          supportedLanguage: retryBundle.syncDeduplicationKey.language,
          syncDeduplicationKey: retryBundle.syncDeduplicationKey,
          syncRepository: retryBundle.syncRepository,
          syncBranchName: retryBundle.syncBranch.name,
          solutionPath: retryBundle.solutionPath,
          retryBundleId: retryBundle.id,
          timestamp: now()
        }),
        null,
        target
      );

      const github = options.githubClientFactory();
      const result = await commitPrepared(
        github,
        retryBundleToPreparedCommit(retryBundle),
        now()
      );
      const syncedAt = now();

      await options.storage.markSyncDeduplicationKeyProcessed(
        retryBundle.syncDeduplicationKey,
        {
          commitSha: processedCommitSha(result),
          solutionPath: retryBundle.solutionPath
        },
        syncedAt
      );
      await options.storage.removeRetryBundlesBySyncDeduplicationKey(
        retryBundle.syncDeduplicationKey
      );

      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "synced",
        codingPlatform: retryBundle.codingPlatform,
        titleSlug: retryBundle.problem.titleSlug,
        problemTitle: retryBundle.problem.title,
        problemFrontendId: retryBundle.problem.frontendId,
        language: retryBundle.submission.language,
        supportedLanguage: retryBundle.syncDeduplicationKey.language,
        syncDeduplicationKey: retryBundle.syncDeduplicationKey,
        syncRepository: result.repository,
        syncBranchName: result.branch.name,
        solutionPath: retryBundle.solutionPath,
        commitSha: result.commitSha,
        commitUrl: result.commitUrl,
        fileUrl: result.fileUrls[retryBundle.solutionPath] ?? null,
        timestamp: syncedAt
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    } catch (error) {
      const normalized = normalizeError(error);
      const failedRetryBundle: RetryBundle = {
        ...retryBundle,
        attempts: retryBundle.attempts + 1,
        lastError: normalized
      };
      await options.storage.saveRetryBundle(failedRetryBundle, now());

      const syncHistoryEntry = makeSyncHistoryEntry({
        status: "failed",
        codingPlatform: retryBundle.codingPlatform,
        titleSlug: retryBundle.problem.titleSlug,
        problemTitle: retryBundle.problem.title,
        problemFrontendId: retryBundle.problem.frontendId,
        language: retryBundle.submission.language,
        supportedLanguage: retryBundle.syncDeduplicationKey.language,
        syncDeduplicationKey: retryBundle.syncDeduplicationKey,
        syncRepository: retryBundle.syncRepository,
        syncBranchName: retryBundle.syncBranch.name,
        solutionPath: retryBundle.solutionPath,
        error: normalized,
        retryBundleId: retryBundle.id,
        timestamp: now()
      });

      return recordAndBroadcast(syncHistoryEntry, target);
    } finally {
      await options.storage.releaseSyncDeduplicationKeyLock(
        retryBundle.syncDeduplicationKey
      );
    }
  }

  async function cleanupRepository(
    syncRepository: SyncRepository,
    syncBranch: SyncBranch
  ): Promise<RepositoryCleanupResult> {
    const github = options.githubClientFactory();
    // 파일을 읽은 branch 상태를 commit의 parent로 쓴다. 그 사이 head가 움직이면 conflict로
    // 끝나고 아래에서 새 snapshot으로 다시 계산한다.
    const buildFiles = async () => {
      const base = await github.readBranchSnapshot({
        owner: syncRepository.owner,
        name: syncRepository.name,
        repository: syncRepository,
        branchName: syncBranch.name
      });
      const files = await buildRepositoryCleanupFiles(base.readTextFile, CODING_PLATFORMS);

      return { base, files };
    };

    const { base, files } = await buildFiles();
    if (files.length === 0) {
      return { kind: "no_changes" };
    }

    try {
      return await commitRepositoryCleanup(github, syncRepository, syncBranch, files, base);
    } catch (error) {
      if (normalizeError(error).code !== "github_conflict_failed") {
        throw error;
      }
    }

    // 다른 commit이 먼저 branch에 올라갔다. 최신 상태로 다시 계산한다. 그 사이
    // 같은 정리가 이미 반영됐다면 파일 변경이 없는 commit을 만들지 않는다.
    const retry = await buildFiles();
    if (retry.files.length === 0) {
      return { kind: "no_changes" };
    }

    return commitRepositoryCleanup(
      github,
      syncRepository,
      syncBranch,
      retry.files,
      retry.base
    );
  }

  async function commitPrepared(
    github: SyncGitHubClient,
    prepared: PreparedCommit,
    syncedAt: IsoDateString
  ): Promise<SyncCommitResult> {
    const base = await readPreparedSnapshot(github, prepared);
    const payload = await buildCommitPayloadFromSnapshot(base, prepared, syncedAt);

    return commitPreparedPayload(github, prepared, payload, syncedAt, base);
  }

  /** `payload`가 `null`이면 이미 반영된 Accepted라 commit 대신 branch head만 읽는다. */
  async function commitPreparedPayload(
    github: SyncGitHubClient,
    prepared: PreparedCommit,
    payload: CommitGitDataPayload | null,
    syncedAt: IsoDateString,
    base: BranchSnapshot
  ): Promise<SyncCommitResult> {
    if (payload === null) {
      const branch = await github.readBranchHead({
        owner: prepared.syncRepository.owner,
        name: prepared.syncRepository.name,
        branchName: prepared.syncBranch.name
      });

      return {
        repository: prepared.syncRepository,
        branch,
        commitSha: null,
        commitUrl: null,
        fileUrls: {}
      };
    }

    return github.commitFiles({
      owner: prepared.syncRepository.owner,
      name: prepared.syncRepository.name,
      repository: prepared.syncRepository,
      branchName: prepared.syncBranch.name,
      base,
      files: payload.files,
      message: payload.message,
      onConflict: async (context) =>
        buildCommitPayloadFromConflict(context, prepared, syncedAt)
    });
  }

  async function readPreparedSnapshot(
    github: SyncGitHubClient,
    prepared: PreparedCommit
  ): Promise<BranchSnapshot> {
    return github.readBranchSnapshot({
      owner: prepared.syncRepository.owner,
      name: prepared.syncRepository.name,
      repository: prepared.syncRepository,
      branchName: prepared.syncBranch.name
    });
  }

  async function buildCommitPayloadFromSnapshot(
    snapshot: BranchSnapshot,
    prepared: PreparedCommit,
    syncedAt: IsoDateString
  ): Promise<CommitGitDataPayload | null> {
    const [existingSolutionCatalogText, existingReadmeText] = await Promise.all([
      snapshot.readTextFile(prepared.solutionCatalogPath),
      snapshot.readTextFile(prepared.solutionReadmePath)
    ]);

    return buildCommitPayload({
      problem: prepared.problem,
      submission: prepared.submission,
      syncDeduplicationKey: prepared.syncDeduplicationKey,
      solutionPath: prepared.solutionPath,
      solutionReadmePath: prepared.solutionReadmePath,
      solutionCatalogPath: prepared.solutionCatalogPath,
      existingSolutionCatalogText,
      existingReadmeText,
      syncedAt
    });
  }

  async function buildCommitPayloadFromConflict(
    context: CommitConflictRetryContext,
    prepared: PreparedCommit,
    syncedAt: IsoDateString
  ): Promise<CommitGitDataPayload | null> {
    const [existingSolutionCatalogText, existingReadmeText] = await Promise.all([
      context.readTextFile(prepared.solutionCatalogPath),
      context.readTextFile(prepared.solutionReadmePath)
    ]);

    return buildCommitPayload({
      problem: prepared.problem,
      submission: prepared.submission,
      syncDeduplicationKey: prepared.syncDeduplicationKey,
      solutionPath: prepared.solutionPath,
      solutionReadmePath: prepared.solutionReadmePath,
      solutionCatalogPath: prepared.solutionCatalogPath,
      existingSolutionCatalogText,
      existingReadmeText,
      syncedAt
    });
  }

  async function recordAndBroadcast(
    syncHistoryEntry: SyncHistoryEntry,
    target?: SyncBroadcastTarget
  ): Promise<AcceptedSyncOutcome & RetrySyncOutcome> {
    const syncHistory = await appendAndBroadcast(syncHistoryEntry, target);

    return {
      kind: "recorded",
      syncHistoryEntry,
      syncHistory
    };
  }

  async function appendAndBroadcast(
    syncHistoryEntry: SyncHistoryEntry,
    target?: SyncBroadcastTarget
  ): Promise<SyncHistoryState> {
    const syncHistory = await options.storage.appendSyncHistoryEntry(syncHistoryEntry);
    await broadcastStatus(syncHistoryEntry, syncHistoryEntry.error, target);
    await broadcast(
      {
        type: SYNC_HISTORY_UPDATED_TYPE,
        payload: {
          syncHistory
        }
      },
      target
    );

    return syncHistory;
  }

  async function broadcastStatus(
    syncHistoryEntry: SyncHistoryEntry,
    error: NormalizedError | null,
    target?: SyncBroadcastTarget
  ): Promise<void> {
    await broadcast(
      {
        type: "sync:status",
        payload: {
          status: syncHistoryEntry.status,
          syncHistoryEntry,
          error
        }
      },
      target
    );
  }

  function makeSyncHistoryEntry(input: RecordInput): SyncHistoryEntry {
    const timestamp = input.timestamp ?? now();

    return {
      id: createId("record"),
      codingPlatform: input.codingPlatform ?? "leetcode",
      status: input.status,
      titleSlug: input.titleSlug,
      problemTitle: input.problemTitle ?? null,
      problemFrontendId: input.problemFrontendId ?? null,
      language: input.language ?? "",
      supportedLanguage: input.supportedLanguage ?? null,
      syncDeduplicationKey: input.syncDeduplicationKey ?? null,
      syncRepository: input.syncRepository ?? null,
      syncBranchName: input.syncBranchName ?? null,
      solutionPath: input.solutionPath ?? null,
      commitSha: input.commitSha ?? null,
      commitUrl: input.commitUrl ?? null,
      fileUrl: input.fileUrl ?? null,
      error: input.error ?? null,
      retryBundleId: input.retryBundleId ?? null,
      createdAt: timestamp,
      updatedAt: timestamp
    };
  }

  function makeRetryBundle(
    prepared: PreparedCommit,
    error: NormalizedError,
    createdAt: IsoDateString
  ): RetryBundle {
    return {
      id: createId("retry"),
      codingPlatform: prepared.syncDeduplicationKey.codingPlatform,
      syncDeduplicationKey: prepared.syncDeduplicationKey,
      syncRepository: prepared.syncRepository,
      syncBranch: prepared.syncBranch,
      problem: prepared.problem,
      submission: prepared.submission,
      solutionPath: prepared.solutionPath,
      solutionReadmePath: prepared.solutionReadmePath,
      solutionCatalogPath: prepared.solutionCatalogPath,
      commitMessage: UNUSED_LEGACY_RETRY_BUNDLE_COMMIT_MESSAGE,
      attempts: 0,
      createdAt,
      expiresAt: addMs(createdAt, RETRY_BUNDLE_TTL_MS),
      lastError: error
    };
  }

  return {
    handleAcceptedDetected,
    handleRetry,
    cleanupRepository
  };
}

async function commitRepositoryCleanup(
  github: SyncGitHubClient,
  syncRepository: SyncRepository,
  syncBranch: SyncBranch,
  files: Array<{ path: string; content: string }>,
  base: BranchSnapshot
): Promise<RepositoryCleanupResult> {
  const result = await github.commitFiles({
    base,
    owner: syncRepository.owner,
    name: syncRepository.name,
    repository: syncRepository,
    branchName: syncBranch.name,
    files,
    message: REPOSITORY_CLEANUP_COMMIT_MESSAGE
  });

  // onConflict를 넘기지 않았으므로 commit이 없는 결과는 오지 않는다.
  if (result.commitSha === null || result.commitUrl === null) {
    return { kind: "no_changes" };
  }

  return {
    kind: "committed",
    commitSha: result.commitSha,
    commitUrl: result.commitUrl,
    paths: files.map((file) => file.path)
  };
}

async function buildRepositoryCleanupFiles(
  readTextFile: (path: string) => Promise<string | null>,
  codingPlatforms: readonly CodingPlatform[]
): Promise<Array<{ path: string; content: string }>> {
  const files = await Promise.all(
    codingPlatforms.map(async (codingPlatform) => {
      const policy = getPlatformPolicy(codingPlatform);
      const [catalogText, existingReadme] = await Promise.all([
        readTextFile(policy.solutionCatalogPath),
        readTextFile(policy.solutionReadmePath)
      ]);

      if (catalogText === null || catalogText.trim().length === 0) {
        return null;
      }

      const catalog = parseSolutionCatalogJson(catalogText);
      const nextReadme = mergeReadmeManagedBlock(
        existingReadme,
        renderManagedReadmeTable(catalog, codingPlatform),
        codingPlatform
      );

      return nextReadme === existingReadme
        ? null
        : { path: policy.solutionReadmePath, content: nextReadme };
    })
  );

  return files.filter((file): file is { path: string; content: string } => file !== null);
}

function hasRequiredSetup(settings: {
  syncRepository: SyncRepository | null;
  syncBranch: SyncBranch | null;
}, isGithubConnected: boolean): settings is {
  syncRepository: SyncRepository;
  syncBranch: SyncBranch;
} {
  return (
    isGithubConnected &&
    settings.syncRepository !== null &&
    settings.syncBranch !== null
  );
}

function prepareCommit(
  problem: ProblemMetadata,
  submission: AcceptedSubmission,
  syncDeduplicationKey: SyncDeduplicationKey,
  syncRepository: SyncRepository,
  syncBranch: SyncBranch
): PreparedCommit {
  const solutionPath = buildSolutionPath(syncDeduplicationKey.codingPlatform, problem, syncDeduplicationKey.language);
  const policy = getPlatformPolicy(syncDeduplicationKey.codingPlatform);

  return {
    syncDeduplicationKey,
    problem,
    submission,
    syncRepository,
    syncBranch,
    solutionPath,
    solutionReadmePath: policy.solutionReadmePath,
    solutionCatalogPath: policy.solutionCatalogPath
  };
}

function retryBundleToPreparedCommit(retryBundle: RetryBundle): PreparedCommit {
  return {
    syncDeduplicationKey: retryBundle.syncDeduplicationKey,
    problem: retryBundle.problem,
    submission: retryBundle.submission,
    syncRepository: retryBundle.syncRepository,
    syncBranch: retryBundle.syncBranch,
    solutionPath: retryBundle.solutionPath,
    solutionReadmePath: retryBundle.solutionReadmePath,
    solutionCatalogPath: retryBundle.solutionCatalogPath
  };
}

/**
 * Sync Branch의 Catalog가 이미 이 Accepted를 갖고 있으면 `null`을 돌려준다. 같은 Accepted를
 * 두 번 commit하지 않기 위해서다(ADR 0042). 처음 읽은 Catalog와 ref conflict 뒤 다시 읽은
 * Catalog 모두 이 함수를 거친다.
 */
function buildCommitPayload(input: CommitPayloadBuildInput): CommitGitDataPayload | null {
  const baseSolutionCatalog =
    input.existingSolutionCatalogText === null ||
    input.existingSolutionCatalogText.trim().length === 0
      ? createEmptySolutionCatalog()
      : parseSolutionCatalogJson(input.existingSolutionCatalogText);
  const acceptedSource = {
    ...input.problem,
    acceptedSourceId: input.syncDeduplicationKey.acceptedSourceId,
    language: input.syncDeduplicationKey.language
  };

  if (hasCommittedAcceptedSource(baseSolutionCatalog, acceptedSource)) {
    return null;
  }

  const mergeResult = mergeSolutionCatalogEntryWithResult(
    baseSolutionCatalog,
    acceptedSource,
    input.solutionPath,
    input.syncedAt,
    toLocalDateString(input.submission.acceptedAt)
  );
  const nextSolutionCatalog = mergeResult.catalog;
  const readmeTable = renderManagedReadmeTable(
    nextSolutionCatalog,
    input.syncDeduplicationKey.codingPlatform
  );
  const readmeContent = mergeReadmeManagedBlock(
    input.existingReadmeText,
    readmeTable,
    input.syncDeduplicationKey.codingPlatform
  );

  return {
    files: buildGitTreeFiles({
      solutionPath: input.solutionPath,
      solutionContent: input.submission.code,
      solutionReadmePath: input.solutionReadmePath,
      readmeContent,
      solutionCatalogPath: input.solutionCatalogPath,
      solutionCatalog: nextSolutionCatalog
    }),
    message: buildGitHubCommitMessage({
      codingPlatform: input.syncDeduplicationKey.codingPlatform,
      frontendId: input.problem.frontendId,
      title: input.problem.title,
      language: input.syncDeduplicationKey.language,
      solutionRevisionNumber: mergeResult.solutionRevisionNumber
    })
  };
}


/**
 * processed 기록은 commit sha를 요구한다. commit을 건너뛰었으면 이 Accepted를 담고 있다고
 * 확인한 branch head를 남긴다. 그 Accepted를 처음 쓴 commit은 아니지만 그것을 포함하는
 * commit이고, 이 값을 읽는 곳은 없다.
 */
function processedCommitSha(result: SyncCommitResult): string {
  return result.commitSha ?? result.branch.sha;
}

function addMs(value: IsoDateString, ms: number): IsoDateString {
  const timestamp = Date.parse(value);
  const base = Number.isFinite(timestamp) ? timestamp : Date.now();

  return new Date(base + ms).toISOString();
}

function toLocalDateString(value: IsoDateString): IsoDateString {
  const date = new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function defaultCreateId(prefix: "record" | "retry"): string {
  const random = Math.random().toString(36).slice(2, 10);

  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

function noopBroadcast(): void {}
