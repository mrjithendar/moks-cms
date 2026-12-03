/**
 * Fetch one of the personal-data export routes (POST, JSON body) and save the answer as a file in the browser. Returns
 * the error to show, or null once the download started. Browser only.
 */
export async function downloadJson(url: string, body?: unknown): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  } catch {
    return "The download could not start. Check your connection and try again.";
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    return data?.error ?? "The download failed. Please try again later.";
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "personal-data.json";
  const href = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
  return null;
}

