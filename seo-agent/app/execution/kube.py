"""The few Kubernetes API calls the execution manager makes, with its pod's ServiceAccount token (no client library).

Its Role allows, in the runs namespace only: jobs create, get, list, delete; pods get, list. Nothing else is called."""

from __future__ import annotations

import os
import ssl
from pathlib import Path
from typing import Any

import httpx

SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount"


class KubeError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status  # 0: the API server was not reached
        self.message = message

    @property
    def transient(self) -> bool:
        """Worth another try later: unreachable, busy, failing, or a quota that frees up."""
        return self.status in (0, 408, 429) or self.status >= 500 or "exceeded quota" in self.message


class Kube:
    def __init__(self, client: httpx.AsyncClient, token_file: str | None = None):
        self.client = client
        self.token_file = token_file

    @classmethod
    def in_cluster(cls, directory: str = SERVICE_ACCOUNT_DIR) -> Kube:
        host, port = os.environ.get("KUBERNETES_SERVICE_HOST", ""), os.environ.get("KUBERNETES_SERVICE_PORT", "443")
        token, ca = os.path.join(directory, "token"), os.path.join(directory, "ca.crt")
        if not host or not os.path.isfile(token) or not os.path.isfile(ca):
            raise KubeError(0, "not running in Kubernetes with a ServiceAccount token (automountServiceAccountToken)")
        base = f"https://[{host}]:{port}" if ":" in host else f"https://{host}:{port}"
        return cls(httpx.AsyncClient(base_url=base, verify=ssl.create_default_context(cafile=ca), timeout=15.0, trust_env=False), token)

    def _authorization(self) -> dict[str, str]:
        if not self.token_file:
            return {}
        # Read every time (a few hundred bytes from memory): the projected token is replaced while the pod runs.
        return {"Authorization": f"Bearer {Path(self.token_file).read_text(encoding='utf-8').strip()}"}

    async def close(self) -> None:
        await self.client.aclose()

    async def _request(self, method: str, path: str, **kw: Any) -> dict[str, Any]:
        headers = {"Accept": "application/json", **self._authorization()}
        try:
            r = await self.client.request(method, path, headers=headers, **kw)
        except httpx.HTTPError as e:
            raise KubeError(0, f"Kubernetes API not reached: {type(e).__name__}") from e
        if r.status_code >= 300:
            try:
                message = str(r.json().get("message") or "")
            except ValueError:
                message = ""
            raise KubeError(r.status_code, message[:500] or f"HTTP {r.status_code}")
        return r.json() if r.content else {}

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        await self._request("POST", f"/apis/batch/v1/namespaces/{namespace}/jobs", json=job)

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        out = await self._request("GET", f"/apis/batch/v1/namespaces/{namespace}/jobs", params={"labelSelector": selector})
        return list(out.get("items") or [])

    async def delete_job(self, namespace: str, name: str) -> None:
        """The Job and its pod. A Job already gone is fine."""
        try:
            await self._request("DELETE", f"/apis/batch/v1/namespaces/{namespace}/jobs/{name}", params={"propagationPolicy": "Background"})
        except KubeError as e:
            if e.status != 404:
                raise

    async def get_pod(self, namespace: str, name: str) -> dict[str, Any] | None:
        """One pod, or None when it does not exist (404)."""
        try:
            return await self._request("GET", f"/api/v1/namespaces/{namespace}/pods/{name}")
        except KubeError as e:
            if e.status == 404:
                return None
            raise

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        out = await self._request("GET", f"/api/v1/namespaces/{namespace}/pods", params={"labelSelector": selector})
        return list(out.get("items") or [])
