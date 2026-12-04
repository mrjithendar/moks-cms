"""scripts/rollout-update.py (D-167). Run: python3 -m unittest discover -s scripts/tests -v"""
from __future__ import annotations

import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "rollout-update.py"
spec = importlib.util.spec_from_file_location("rollout_update", SCRIPT)
assert spec and spec.loader
ru = importlib.util.module_from_spec(spec)
sys.modules["rollout_update"] = ru
spec.loader.exec_module(ru)

WEB = "ghcr.io/mrjithendar/moks-cms"
CREWS = "ghcr.io/mrjithendar/moks-cms-runner"
NEW_WEB = f"{WEB}@sha256:{'a' * 64}"
OLD_WEB = f"sha256:{'0' * 64}"
NEW_CREWS = f"{CREWS}@sha256:{'c' * 64}"


def deployment(name: str, images: dict[str, str], init: dict[str, str] | None = None, **spec_extra) -> dict:
    return {
        "kind": "Deployment",
        "metadata": {"name": name},
        "spec": {
            "selector": {"matchLabels": {"app": name}},
            "template": {"spec": {
                "initContainers": [{"name": n, "image": i} for n, i in (init or {}).items()],
                "containers": [{"name": n, "image": i} for n, i in images.items()],
            }},
            **spec_extra,
        },
    }


def pod(image_ids: dict[str, str], deleting: bool = False) -> dict:
    meta = {"deletionTimestamp": "2026-12-04T13:00:00Z"} if deleting else {}
    return {"metadata": meta, "status": {"containerStatuses": [{"name": n, "imageID": i} for n, i in image_ids.items()]}}


def cluster() -> list[dict]:
    return [
        deployment("jithendar-com", {"web": f"{WEB}:latest"}, init={"practice-catalog": "ghcr.io/mrjithendar/practice-catalog:latest"}),
        deployment("jithendar-com-worker", {"web": f"{WEB}:latest"}),
        deployment("practice-executor-api", {"api": "ghcr.io/mrjithendar/practice-executor:4c62cba87a27"}),
        deployment("seo-agent", {"seo-agent": f"{CREWS}:latest"}),
    ]


class Kubectl:
    """A fake kubectl: answers from `items` and `pods`, records every call."""

    def __init__(self, items: list[dict], pods: dict[str, list[dict]] | None = None, *, list_fails: bool = False,
                 not_ready: set[str] | None = None, refuse: set[str] | None = None):
        self.items, self.pods, self.list_fails = items, pods or {}, list_fails
        self.not_ready, self.refuse = not_ready or set(), refuse or set()
        self.calls: list[list[str]] = []

    def __call__(self, args: list[str]) -> subprocess.CompletedProcess:
        self.calls.append(args)
        verb = args[2]
        if verb == "get" and args[3] == ru.RESOURCES:
            if self.list_fails:
                return subprocess.CompletedProcess(args, 1, "", "forbidden")
            return subprocess.CompletedProcess(args, 0, json.dumps({"items": self.items}), "")
        if verb == "get" and args[3] == "pods":
            app = args[5].split("=", 1)[1]
            if args[7] == "wide":
                return subprocess.CompletedProcess(args, 0, f"NAME  STATUS\n{app}-x  CrashLoopBackOff", "")
            return subprocess.CompletedProcess(args, 0, json.dumps({"items": self.pods.get(app, [])}), "")
        if verb == "set":
            ref = args[4]
            if ref in self.refuse:
                return subprocess.CompletedProcess(args, 1, "", "forbidden")
            return subprocess.CompletedProcess(args, 0, f"{ref} image updated", "")
        if verb == "rollout":
            ref = args[4]
            if ref in self.not_ready:
                return subprocess.CompletedProcess(args, 1, "", "timed out waiting for the condition")
            return subprocess.CompletedProcess(args, 0, f'deployment "{ref}" successfully rolled out', "")
        raise AssertionError(f"unexpected kubectl {args}")

    def verbs(self, verb: str) -> list[list[str]]:
        return [c for c in self.calls if c[2] == verb]


class Helpers(unittest.TestCase):
    def test_repository(self):
        self.assertEqual(ru.repository(f"{WEB}:latest"), WEB)
        self.assertEqual(ru.repository(NEW_WEB), WEB)
        self.assertEqual(ru.repository(f"{WEB}:pr-1@sha256:{'a' * 64}"), WEB)
        self.assertEqual(ru.repository("registry:5000/x/y"), "registry:5000/x/y")

    def test_digest(self):
        self.assertEqual(ru.digest(NEW_WEB), f"sha256:{'a' * 64}")
        self.assertEqual(ru.digest(f"docker-pullable://{NEW_WEB}"), f"sha256:{'a' * 64}")
        self.assertEqual(ru.digest(f"{WEB}:latest"), "")

    def test_pods_run(self):
        wanted = {"web": NEW_WEB}
        self.assertTrue(ru.pods_run([pod({"web": NEW_WEB}), pod({"web": f"{WEB}@{OLD_WEB}"}, deleting=True)], wanted))
        self.assertFalse(ru.pods_run([pod({"web": NEW_WEB}), pod({"web": f"{WEB}@{OLD_WEB}"})], wanted))
        self.assertFalse(ru.pods_run([], wanted), "no pods: nothing proves the image is there")
        self.assertFalse(ru.pods_run([pod({"other": NEW_WEB})], wanted))


class UpdateAll(unittest.TestCase):
    def run_update(self, k: Kubectl, images: list[str]) -> tuple[ru.Result, list[str]]:
        said: list[str] = []
        return ru.update_all("jithendar", images, "5m", run=k, say=said.append), said

    def test_web_release_sets_the_web_app_only_and_web_first(self):
        k = Kubectl(cluster(), pods={
            "jithendar-com": [pod({"web": f"{WEB}@{OLD_WEB}"})],
            "jithendar-com-worker": [pod({"web": f"{WEB}@{OLD_WEB}"})],
            "seo-agent": [pod({"seo-agent": NEW_CREWS})],  # already pulled the runner's :latest
        })
        result, said = self.run_update(k, [NEW_WEB, NEW_CREWS])
        self.assertTrue(result.ok)
        self.assertEqual([c[4:] for c in k.verbs("set")], [
            ["deployment/jithendar-com", f"web={NEW_WEB}"],
            ["deployment/jithendar-com-worker", f"web={NEW_WEB}"],
        ])
        self.assertNotIn("rollout restart", " ".join(" ".join(c) for c in k.calls))
        self.assertEqual(result.updated, ["deployment/jithendar-com", "deployment/jithendar-com-worker"])
        self.assertEqual(result.current, ["deployment/seo-agent"])
        self.assertEqual(result.other, ["deployment/practice-executor-api"])
        # The web app's rollouts are waited for before the agent's group is looked at.
        last_web_wait = max(i for i, c in enumerate(k.calls) if c[2] == "rollout")
        agent_pods = next(i for i, c in enumerate(k.calls) if c[2] == "get" and c[3] == "pods" and c[5] == "app=seo-agent")
        self.assertLess(last_web_wait, agent_pods)
        self.assertIn("already runs", "\n".join(said))

    def test_both_images_change(self):
        k = Kubectl(cluster(), pods={"seo-agent": [pod({"seo-agent": f"{CREWS}@{OLD_WEB}"})]})
        result, _ = self.run_update(k, [NEW_WEB, NEW_CREWS])
        self.assertTrue(result.ok)
        self.assertEqual([c[4] for c in k.verbs("set")],
                         ["deployment/jithendar-com", "deployment/jithendar-com-worker", "deployment/seo-agent"])
        self.assertEqual(k.verbs("set")[-1][5], f"seo-agent={NEW_CREWS}")

    def test_init_container_running_the_image_is_set_too(self):
        items = [deployment("web", {"web": f"{WEB}:latest"}, init={"migrate": f"{WEB}:latest"})]
        k = Kubectl(items)
        result, _ = self.run_update(k, [NEW_WEB])
        self.assertTrue(result.ok)
        self.assertEqual(k.verbs("set")[0][4:], ["deployment/web", f"migrate={NEW_WEB}", f"web={NEW_WEB}"])

    def test_rerun_with_the_image_already_set_only_waits(self):
        items = [deployment("jithendar-com", {"web": NEW_WEB})]
        k = Kubectl(items)
        result, _ = self.run_update(k, [NEW_WEB])
        self.assertTrue(result.ok)
        self.assertEqual(k.verbs("set"), [])
        self.assertEqual([c[4] for c in k.verbs("rollout")], ["deployment/jithendar-com"])
        self.assertEqual(result.updated, ["deployment/jithendar-com"])

    def test_web_not_ready_holds_the_agent(self):
        k = Kubectl(cluster(), not_ready={"deployment/jithendar-com"})
        result, said = self.run_update(k, [NEW_WEB, NEW_CREWS])
        self.assertFalse(result.ok)
        self.assertEqual(result.failed, ["deployment/jithendar-com"])
        self.assertEqual(result.held, ["deployment/seo-agent"])
        self.assertNotIn("deployment/seo-agent", [c[4] for c in k.verbs("set")])
        text = "\n".join(said)
        self.assertIn("rollout undo deployment/jithendar-com", text)
        self.assertIn("CrashLoopBackOff", text)
        self.assertIn("Not updated, an earlier group was not ready: deployment/seo-agent", result.markdown())

    def test_refused_change_fails(self):
        k = Kubectl(cluster(), refuse={"deployment/jithendar-com-worker"})
        result, said = self.run_update(k, [NEW_WEB])
        self.assertFalse(result.ok)
        self.assertEqual(result.failed, ["deployment/jithendar-com-worker"])
        self.assertEqual(result.updated, ["deployment/jithendar-com"])
        self.assertTrue(any(s.startswith("::error::deployment/jithendar-com-worker could not be set") for s in said))

    def test_unpinned_image_is_refused_before_kubectl(self):
        k = Kubectl(cluster())
        result, said = self.run_update(k, [f"{WEB}:latest"])
        self.assertFalse(result.ok)
        self.assertEqual(k.calls, [])
        self.assertTrue(said[0].startswith("::error::Every --image must name a digest"))

    def test_list_fails(self):
        result, said = self.run_update(Kubectl([], list_fails=True), [NEW_WEB])
        self.assertFalse(result.ok)
        self.assertEqual(result.unreadable, "forbidden")
        self.assertIn("Could not list the workloads: forbidden", result.markdown())

    def test_paused_and_on_delete_are_left_with_a_warning(self):
        sts = deployment("cache", {"c": f"{WEB}:latest"}, updateStrategy={"type": "OnDelete"})
        sts["kind"] = "StatefulSet"
        items = [deployment("jithendar-com", {"web": f"{WEB}:latest"}, paused=True), sts]
        k = Kubectl(items)
        result, said = self.run_update(k, [NEW_WEB])
        self.assertTrue(result.ok)
        self.assertEqual(k.verbs("set"), [])
        self.assertEqual(len(result.skipped), 2)
        self.assertEqual(sum(s.startswith("::warning::") for s in said), 2)

    def test_nothing_runs_the_images(self):
        k = Kubectl([deployment("practice-executor-api", {"api": "ghcr.io/mrjithendar/practice-executor:1"})])
        result, _ = self.run_update(k, [NEW_WEB])
        self.assertTrue(result.ok)
        self.assertEqual(k.verbs("set"), [])
        self.assertEqual(result.other, ["deployment/practice-executor-api"])

    def test_summary(self):
        k = Kubectl(cluster(), pods={"seo-agent": [pod({"seo-agent": NEW_CREWS})]})
        result, _ = self.run_update(k, [NEW_WEB, NEW_CREWS])
        text = result.markdown()
        self.assertIn("### Rolling update in namespace jithendar", text)
        self.assertIn(f"- Image: `{NEW_WEB}`", text)
        self.assertIn("- Updated and ready: deployment/jithendar-com deployment/jithendar-com-worker", text)
        self.assertIn("- Already on that image, not touched: deployment/seo-agent", text)
        self.assertIn("- Run none of these images, not touched: deployment/practice-executor-api", text)


class Cli(unittest.TestCase):
    """main() through a fake kubectl binary (KUBECTL), as CI runs it."""

    def test_main_writes_the_summary_and_exits_1_when_not_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "kubectl"
            items = json.dumps({"items": [deployment("jithendar-com", {"web": f"{WEB}:latest"})]})
            fake.write_text(
                f"#!{sys.executable}\n"
                "import sys\n"
                "a = sys.argv[1:]\n"
                f"if a[2] == 'get' and a[3] != 'pods': print({items!r}); sys.exit(0)\n"
                "if a[2] == 'get': print('{\"items\": []}' if a[-1] == 'json' else 'pods'); sys.exit(0)\n"
                "if a[2] == 'set': print(a[4], 'image updated'); sys.exit(0)\n"
                "print('timed out', file=sys.stderr); sys.exit(1)\n"
            )
            fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
            summary = Path(tmp) / "summary.md"
            out = subprocess.run(
                [sys.executable, str(SCRIPT), "--namespace", "jithendar", "--image", NEW_WEB, "--timeout", "1s",
                 "--summary", str(summary)],
                capture_output=True, text=True, env={**os.environ, "KUBECTL": str(fake)}, check=False)
            self.assertEqual(out.returncode, 1, out.stdout + out.stderr)
            self.assertIn("deployment/jithendar-com image updated", out.stdout)
            self.assertIn("**Not ready or not updated**: deployment/jithendar-com", summary.read_text())


if __name__ == "__main__":
    unittest.main()
