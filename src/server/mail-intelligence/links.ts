import type { Finding } from "./validate";

export async function checkDestinations(links: string[], hosts: string[] = [], request = fetch): Promise<Finding[]> {
  const allowed = new Set(hosts.map((host) => host.toLowerCase().trim()).filter(Boolean));
  const findings: Finding[] = [];
  const verified = links.slice(0, 12);
  if (links.length > verified.length) findings.push({ code: "link-limit", severity: "warning", message: "The live link check is limited to 12 destinations." });
  return findings.concat(await Promise.all(verified.map(async (value): Promise<Finding> => {
    const url = new URL(value);
    const label = `${url.hostname}${url.pathname}`.slice(0, 150);
    // Avoid contacting user-supplied hosts or following redirects. Hosts are trusted operator config.
    if (url.protocol !== "https:" || url.port || !allowed.has(url.hostname) || /\b(?:unsubscrib|opt-out)/i.test(url.pathname)) {
      return { code: "link-unverified", severity: "info", message: `Check ${label} manually. Its destination was outside live check scope.` };
    }
    try {
      const response = await request(url, { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(4500) });
      if (response.status === 404 || response.status === 410) {
        return { code: "link-broken", severity: "error", message: `Replace ${label}. It returned HTTP ${response.status}.` };
      }
      return response.ok
        ? { code: "link-ok", severity: "info", message: `${label} responded successfully.` }
        : { code: "link-unverified", severity: "warning", message: `Open ${label} in a browser to verify it (HTTP ${response.status}).` };
    } catch {
      return { code: "link-unverified", severity: "warning", message: `Open ${label} in a browser. The live check timed out or could not connect.` };
    }
  })));
}
