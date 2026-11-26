import { randomUUID } from "node:crypto";
import dgram from "node:dgram";
import net from "node:net";
import { tcpProbe } from "../../lib/net.js";

export type DiscoveredDevice = {
  address: string;
  onvifPort: number | null;
  serviceUrls: string[];
  name: string | null;
  hardware: string | null;
  manufacturer: string | null;
  scopes: string[];
  via: ("multicast" | "unicast" | "rtsp-scan")[];
  rtspOpen?: boolean;
};

const WS_DISCOVERY_PORT = 3702;
const MULTICAST = "239.255.255.250";

export function probeMessage(messageId = randomUUID()) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
<e:Header><w:MessageID>uuid:${messageId}</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>
<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`;
}

const decodeScope = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

/** Extracts device data from a WS-Discovery ProbeMatch (namespace prefixes vary between vendors). */
export function parseProbeMatch(xml: string, fallbackAddress: string): DiscoveredDevice | null {
  if (!/ProbeMatch/i.test(xml)) return null;
  const xaddrs = /<(?:\w+:)?XAddrs>([^<]+)<\/(?:\w+:)?XAddrs>/i.exec(xml)?.[1]?.trim().split(/\s+/) ?? [];
  const scopes = /<(?:\w+:)?Scopes[^>]*>([^<]*)<\/(?:\w+:)?Scopes>/i.exec(xml)?.[1]?.trim().split(/\s+/).filter(Boolean) ?? [];
  const scopeValue = (key: string) => {
    const hit = scopes.find((s) => s.toLowerCase().includes(`/${key}/`));
    return hit ? decodeScope(hit.slice(hit.toLowerCase().lastIndexOf(`/${key}/`) + key.length + 2)) : null;
  };

  let address = fallbackAddress;
  let port: number | null = null;
  const urls: string[] = [];
  for (const x of xaddrs) {
    try {
      const u = new URL(x);
      urls.push(x);
      if (net.isIPv4(u.hostname) && (u.hostname === fallbackAddress || address === fallbackAddress)) {
        address = u.hostname;
        port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      }
    } catch {
      /* ignore malformed XAddrs */
    }
  }
  return {
    address,
    onvifPort: port,
    serviceUrls: urls,
    name: scopeValue("name"),
    hardware: scopeValue("hardware"),
    manufacturer: scopeValue("mfr") ?? scopeValue("manufacturer"),
    scopes,
    via: [],
  };
}

export function expandSubnet(cidr: string, maxHosts = 1024): string[] {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!m || !net.isIPv4(m[1]!)) throw new Error("Sub-rede inválida. Use o formato 192.168.1.0/24");
  const bits = Number(m[2]);
  if (bits < 16 || bits > 32) throw new Error("A máscara deve estar entre /16 e /32");
  const base = m[1]!.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
  const size = 2 ** (32 - bits);
  if (size > maxHosts + 2) throw new Error(`Sub-rede grande demais (máximo de ${maxHosts} endereços por varredura)`);
  const network = (base & (0xffffffff << (32 - bits))) >>> 0;
  const hosts: string[] = [];
  const first = bits >= 31 ? 0 : 1;
  const last = bits >= 31 ? size : size - 1;
  for (let i = first; i < last; i++) {
    const ip = (network + i) >>> 0;
    hosts.push([ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join("."));
  }
  return hosts;
}

export async function discover(options: { subnet?: string; timeoutMs?: number; scanRtsp?: boolean; targetPort?: number }): Promise<DiscoveredDevice[]> {
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 4000, 1000), 15_000);
  const targetPort = options.targetPort ?? WS_DISCOVERY_PORT;
  const hosts = options.subnet ? expandSubnet(options.subnet) : [];
  const found = new Map<string, DiscoveredDevice>();

  const merge = (device: DiscoveredDevice, via: DiscoveredDevice["via"][number]) => {
    const existing = found.get(device.address);
    if (existing) {
      if (!existing.via.includes(via)) existing.via.push(via);
      existing.onvifPort ??= device.onvifPort;
      existing.name ??= device.name;
      existing.hardware ??= device.hardware;
      existing.manufacturer ??= device.manufacturer;
    } else {
      found.set(device.address, { ...device, via: [via] });
    }
  };

  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const unicastTargets = new Set(hosts);
    socket.on("message", (buf, rinfo) => {
      const device = parseProbeMatch(buf.toString("utf8"), rinfo.address);
      if (device) merge(device, unicastTargets.has(rinfo.address) ? "unicast" : "multicast");
    });
    socket.on("error", () => undefined);
    socket.bind(0, () => {
      const message = Buffer.from(probeMessage());
      if (targetPort === WS_DISCOVERY_PORT) {
        try {
          socket.setMulticastTTL(2);
          socket.send(message, WS_DISCOVERY_PORT, MULTICAST);
        } catch {
          /* multicast unavailable (bridge network) */
        }
      }
      // Unicast probes, paced to avoid flooding cheap cameras and switches.
      let i = 0;
      const pump = () => {
        for (let n = 0; n < 32 && i < hosts.length; n++, i++) socket.send(message, targetPort, hosts[i]!, () => undefined);
        if (i < hosts.length) setTimeout(pump, 20);
      };
      pump();
      setTimeout(() => {
        socket.close();
        resolve();
      }, timeoutMs);
    });
  });

  if (options.scanRtsp && hosts.length) {
    const queue = [...hosts];
    const workers = Array.from({ length: 64 }, async () => {
      for (let ip = queue.shift(); ip; ip = queue.shift()) {
        const r = await tcpProbe(ip, 554, 600);
        if (!r.ok) continue;
        const existing = found.get(ip);
        if (existing) existing.rtspOpen = true;
        else merge({ address: ip, onvifPort: null, serviceUrls: [], name: null, hardware: null, manufacturer: null, scopes: [], via: [], rtspOpen: true }, "rtsp-scan");
      }
    });
    await Promise.all(workers);
  }

  return [...found.values()].sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }));
}
