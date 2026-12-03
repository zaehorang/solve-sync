import { describe, expect, it } from "vitest";

import type { NormalizedError } from "../shared/errors";
import {
  getConnectionStatusView,
  getOptionsAuthErrorMessage,
  getRepositoryCleanupMessage,
  validateSettingsDraft
} from "./viewModels";

const SENDER_REJECTED: NormalizedError = {
  code: "runtime_sender_rejected",
  userMessage: "This extension request came from a page that is not allowed to send it.",
  debugMessage: null,
  retryable: false
};

describe("options runtime_sender_rejected copy", () => {
  it("shows the Korean message for auth and cleanup failures", () => {
    expect(getOptionsAuthErrorMessage(SENDER_REJECTED, "ko")).toBe(
      "이 요청은 보낼 수 없는 화면에서 와서 확장 프로그램이 거부했습니다."
    );
    expect(getRepositoryCleanupMessage(null, SENDER_REJECTED, "ko").text).not.toContain(
      "This extension request"
    );
    expect(getRepositoryCleanupMessage(null, SENDER_REJECTED, "ko").text).toContain(
      "거부했습니다"
    );
  });
});

describe("options index owner repository copy", () => {
  it("asks users to choose a Sync Repository from owned repositories", () => {
    const validation = validateSettingsDraft({
      isGithubConnected: true,
      syncRepository: null,
      syncBranch: null
    });

    expect(validation.errors.repository).toBe(
      "Choose a Sync Repository from the owned repository list."
    );
  });

  it("labels empty repository state as no owned repositories", () => {
    expect(getConnectionStatusView("no_accessible_repositories")).toMatchObject({
      label: "No owned repositories",
      detail: "Install the solve-sync GitHub App for at least one repository you own.",
      tone: "warning"
    });
  });

  it("can render owner repository copy in Korean", () => {
    const validation = validateSettingsDraft(
      {
        isGithubConnected: true,
        syncRepository: null,
        syncBranch: null
      },
      "ko"
    );

    expect(validation.errors.repository).toBe(
      "본인 저장소 목록에서 Sync Repository를 선택하세요."
    );
  });
});
