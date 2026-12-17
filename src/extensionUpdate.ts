const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[A-Za-z0-9.-]+)?$/;

export function isNewerStableVersion(candidate: string, installed: string): boolean {
  const next = stableVersion.exec(candidate);
  const current = stableVersion.exec(installed);
  if (!next || !current) return false;
  for (const index of [1, 2, 3]) {
    const difference = BigInt(next[index]!) - BigInt(current[index]!);
    if (difference) return difference > 0;
  }
  return false;
}

export async function extensionUpdateAvailable(app: string, id: string, installed: string, signal: AbortSignal): Promise<boolean> {
  const [publisher, name] = id.split(".");
  const codium = /vscodium/i.test(app);
  if (!codium && !/^Visual Studio Code(?: - Insiders)?$/i.test(app)) return false;
  const response = codium
    ? await fetch(`https://open-vsx.org/api/${encodeURIComponent(publisher!)}/${encodeURIComponent(name!)}/latest`, { signal })
    : await fetch("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
      method: "POST", signal,
      headers: { Accept: "application/json;api-version=7.1-preview.1", "Content-Type": "application/json" },
      body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: id }], pageSize: 1 }],
        flags: 1 | 16 | 64 })
    });
  if (codium && response.status === 404) return false;
  if (!response.ok) throw new Error(`Extension gallery returned HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (codium) {
    if (!body || typeof body !== "object" || !("version" in body) || typeof body.version !== "string") {
      throw new Error("Open VSX did not return an extension version.");
    }
    return isNewerStableVersion(body.version, installed);
  }
  if (!body || typeof body !== "object" || !("results" in body) || !Array.isArray(body.results) ||
      !Array.isArray(body.results[0]?.extensions)) throw new Error("Marketplace did not return an extension list.");
  const [extension] = body.results[0].extensions;
  if (!extension) return false;
  if (!Array.isArray(extension.versions)) throw new Error("Marketplace did not return extension versions.");
  return extension.versions.some((entry: unknown) =>
    !!entry && typeof entry === "object" && "version" in entry && typeof entry.version === "string" &&
    "properties" in entry && Array.isArray(entry.properties) &&
    !entry.properties.some(property => property?.key === "Microsoft.VisualStudio.Code.PreRelease" && property.value === "true") &&
    isNewerStableVersion(entry.version, installed));
}
