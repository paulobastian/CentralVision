import { probeStream } from "./ffmpeg.js";
import { tcpProbe, withCredentials } from "./net.js";

function subnetHosts(ip: string, exclude: string): string[] {
  const parts = ip.split(".");
  if (parts.length !== 4) return [];
  const base = parts.slice(0, 3).join(".");
  const hosts: string[] = [];
  for (let i = 1; i <= 254; i++) {
    const host = `${base}.${i}`;
    if (host !== exclude) hosts.push(host);
  }
  return hosts;
}

export type RediscoverOptions = {
  host: string;
  rtspPort: number;
  streamUrl: string;
  username?: string | null;
  password?: string | null;
  transport: "tcp" | "udp" | "auto";
  /** Hosts already claimed by other registered cameras — never proposed as a match, even if they also answer. */
  exclude: Set<string>;
};

/**
 * Finds a camera's new IP after it stops answering on its stored address, by scanning the LAN for a device that
 * accepts the camera's own credentials on its own stream path. Replaces MAC/ARP-based lookup, which Android blocks
 * for unprivileged apps (both /proc/net/arp and netlink neighbour queries return "Permission denied" on Termux).
 *
 * This can misfire when two cameras of the same model share the same login (seen in practice with two identical
 * Yoosee units) — the `exclude` set only guards against re-assigning an IP already used by another known camera,
 * it cannot tell apart two *unregistered* identical devices.
 */
export async function findCameraByProbe(opts: RediscoverOptions): Promise<string | null> {
  const candidates = subnetHosts(opts.host, opts.host).filter((h) => !opts.exclude.has(h));

  const open: string[] = [];
  const BATCH = 40;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((h) => tcpProbe(h, opts.rtspPort, 500)));
    results.forEach((r, idx) => {
      if (r.ok) open.push(batch[idx]!);
    });
  }

  for (const host of open) {
    const url = new URL(opts.streamUrl);
    url.hostname = host;
    const probe = await probeStream(withCredentials(url.toString(), opts.username, opts.password), 6000, opts.transport);
    if (probe.ok) return host;
  }
  return null;
}
