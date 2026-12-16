"""scripts/release-guard.py (D-362). Run: python3 -m unittest discover -s scripts/tests -v"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "release-guard.py"
spec = importlib.util.spec_from_file_location("release_guard", SCRIPT)
assert spec and spec.loader
rg = importlib.util.module_from_spec(spec)
sys.modules["release_guard"] = rg
spec.loader.exec_module(rg)

A, B, C = "a" * 40, "b" * 40, "c" * 40


def history(*chain: str):
    """A linear history: each commit's ancestors are the ones before it."""

    def is_ancestor(older: str, newer: str) -> bool | None:
        if older not in chain or newer not in chain:
            return None
        return chain.index(older) <= chain.index(newer)

    return is_ancestor


class Newest(unittest.TestCase):
    def test_tip_releases(self):
        ok, reason = rg.decide_newest(A, A)
        self.assertTrue(ok)
        self.assertIn("newest", reason)

    def test_older_merge_releases_nothing(self):
        ok, reason = rg.decide_newest(A, B)
        self.assertFalse(ok)
        self.assertIn(B[:7], reason)

    def test_unreadable_tip_releases_own_commit(self):
        self.assertTrue(rg.decide_newest(A, "")[0])
        self.assertTrue(rg.decide_newest(A, "not-a-sha")[0])


class Publish(unittest.TestCase):
    def test_forward_moves(self):
        ok, reason = rg.decide_publish(B, A, history(A, B))
        self.assertTrue(ok)
        self.assertIn("forward", reason)

    def test_same_commit_moves(self):
        self.assertTrue(rg.decide_publish(A, A, history(A))[0])

    def test_older_release_never_replaces_newer_latest(self):
        ok, reason = rg.decide_publish(A, C, history(A, B, C))
        self.assertFalse(ok)
        self.assertIn("newer", reason)

    def test_other_line_of_history_is_refused(self):
        def diverged(older: str, newer: str) -> bool | None:
            return older == newer

        ok, reason = rg.decide_publish(A, B, diverged)
        self.assertFalse(ok)
        self.assertIn("not an ancestor", reason)

    def test_unknown_live_commit_moves(self):
        self.assertTrue(rg.decide_publish(B, "", history(A, B))[0])
        self.assertTrue(rg.decide_publish(B, C, history(A, B))[0])  # C is not in this clone


class Cli(unittest.TestCase):
    def run_main(self, argv, is_ancestor=None):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = rg.main(argv, is_ancestor or history(A, B, C))
        return code, out.getvalue().splitlines()

    def test_outputs_are_github_output_lines(self):
        code, lines = self.run_main(["publish", "--release", A, "--live", C])
        self.assertEqual(code, 0)
        self.assertEqual(lines[0], "publish=false")
        self.assertTrue(lines[1].startswith("reason="))
        code, lines = self.run_main(["newest", "--release", C, "--tip", C.upper()])
        self.assertEqual((code, lines[0]), (0, "newest=true"))

    def test_bad_release_is_a_usage_error(self):
        self.assertEqual(self.run_main(["newest", "--release", "abc", "--tip", A])[0], 2)


class RealGit(unittest.TestCase):
    """git_is_ancestor against a throwaway repository: two commits on main, one on a side branch."""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

        def git(*args: str) -> str:
            return subprocess.run(["git", *args], cwd=cls.dir.name, env=env, check=True, capture_output=True,
                                  text=True).stdout.strip()

        git("init", "-q", "-b", "main")
        git("commit", "-q", "--allow-empty", "-m", "one")
        cls.one = git("rev-parse", "HEAD")
        git("commit", "-q", "--allow-empty", "-m", "two")
        cls.two = git("rev-parse", "HEAD")
        git("checkout", "-q", "-b", "side", cls.one)
        git("commit", "-q", "--allow-empty", "-m", "side")
        cls.side = git("rev-parse", "HEAD")
        cls.cwd = os.getcwd()
        os.chdir(cls.dir.name)

    @classmethod
    def tearDownClass(cls):
        os.chdir(cls.cwd)
        cls.dir.cleanup()

    def test_order(self):
        self.assertTrue(rg.git_is_ancestor(self.one, self.two))
        self.assertFalse(rg.git_is_ancestor(self.two, self.one))
        self.assertIsNone(rg.git_is_ancestor("d" * 40, self.two))

    def test_decisions(self):
        self.assertTrue(rg.decide_publish(self.two, self.one, rg.git_is_ancestor)[0])
        self.assertFalse(rg.decide_publish(self.one, self.two, rg.git_is_ancestor)[0])
        ok, reason = rg.decide_publish(self.side, self.two, rg.git_is_ancestor)
        self.assertFalse(ok)
        self.assertIn("not an ancestor", reason)


if __name__ == "__main__":
    unittest.main()
