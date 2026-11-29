"""CI secret gate의 판정 규칙 테스트."""

import unittest
from pathlib import Path

import policy


class SecretPaths(unittest.TestCase):
    def test_env_files_are_rejected_except_the_example(self):
        self.assertIsNotNone(policy.secret_path_reason(".env"))
        self.assertIsNotNone(policy.secret_path_reason(".env.local"))
        self.assertIsNotNone(policy.secret_path_reason("e2e/.env"))
        self.assertIsNone(policy.secret_path_reason(".env.example"))

    def test_source_files_are_allowed(self):
        self.assertIsNone(policy.secret_path_reason("src/shared/catalog.ts"))
        self.assertIsNone(policy.secret_path_reason("dist/main.js"))

    def test_leading_dot_slash_is_normalized(self):
        self.assertIsNotNone(policy.secret_path_reason("./.env"))


class Secrets(unittest.TestCase):
    def test_github_tokens_are_detected(self):
        text = "+const token = 'ghp_" + "a" * 36 + "'"
        self.assertTrue(policy.scan_secrets(text))

    def test_bearer_header_is_detected(self):
        self.assertTrue(policy.scan_secrets("Authorization: Bearer " + "a" * 32))

    def test_prose_about_bearer_headers_is_not_a_secret(self):
        # 이 오탐이 실제로 이 저장소의 설계 문서를 막았다.
        self.assertEqual(policy.scan_secrets("secret scan: `Authorization: Bearer` 패턴을 본다"), [])
        self.assertEqual(policy.scan_secrets("send an Authorization: Bearer header"), [])

    def test_token_prefixes_mentioned_in_prose_are_not_secrets(self):
        self.assertEqual(policy.scan_secrets("prefixes: ghp_, github_pat_, gho_, ghu_, ghs_"), [])

    def test_ordinary_code_is_clean(self):
        self.assertEqual(policy.scan_secrets("const label = 'github token';"), [])

    def test_policy_source_does_not_trip_its_own_patterns(self):
        source = Path(policy.__file__).read_text()
        self.assertEqual(policy.scan_secrets(source), [])


if __name__ == "__main__":
    unittest.main()
