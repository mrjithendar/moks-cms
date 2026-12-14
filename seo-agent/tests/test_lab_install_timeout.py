"""D-273: SEO_LAB_INSTALL_TIMEOUT_SECONDS gives installs their own time, apart from the pod start time (D-254)."""

from typing import Any

from app.config import load_settings
from app.execution.lab import LabManager


def _mgr(**kw: Any) -> LabManager:
    return LabManager(None, namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=50, start_timeout_s=180, **kw)  # type: ignore[arg-type]


def test_the_setting_is_read_and_unset_means_the_start_time() -> None:
    assert load_settings({}).lab_install_timeout_s == 0
    assert load_settings({"SEO_LAB_INSTALL_TIMEOUT_SECONDS": "300"}).lab_install_timeout_s == 300


def test_installs_get_their_own_time_only_with_a_tool_cache() -> None:
    assert _mgr(tool_cache_url="http://cache").install_timeout_s == 180  # unset: the start time, as before
    assert _mgr(tool_cache_url="http://cache", install_timeout_s=300).install_timeout_s == 300
    assert _mgr(install_timeout_s=300).install_timeout_s == 0  # no tool cache, no installs


def test_the_longest_run_counts_the_install_time() -> None:
    a = _mgr(tool_cache_url="http://cache").longest_run_s
    b = _mgr(tool_cache_url="http://cache", install_timeout_s=300).longest_run_s
    assert b - a == 120
