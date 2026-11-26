import dgram from "node:dgram";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { discover, expandSubnet, parseProbeMatch } from "../src/modules/onvif/discovery.js";
import { isNewer } from "../src/modules/system/metrics.js";
import { offlineDuration, reportToCsv } from "../src/modules/system/reports.js";

const probeMatch = (ip: string) => `<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:wsdd="http://schemas.xmlsoap.org/ws/2005/04/discovery">
<SOAP-ENV:Body><wsdd:ProbeMatches><wsdd:ProbeMatch>
<wsdd:Types>dn:NetworkVideoTransmitter</wsdd:Types>
<wsdd:Scopes>onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/name/Yoosee%20Camera onvif://www.onvif.org/hardware/IPC-J1 onvif://www.onvif.org/mfr/Gwell</wsdd:Scopes>
<wsdd:XAddrs>http://${ip}:5000/onvif/device_service</wsdd:XAddrs>
</wsdd:ProbeMatch></wsdd:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>`;

describe("WS-Discovery parsing", () => {
  it("extracts address, port and scopes", () => {
    const d = parseProbeMatch(probeMatch("192.168.1.20"), "192.168.1.20");
    expect(d).toMatchObject({ address: "192.168.1.20", onvifPort: 5000, name: "Yoosee Camera", hardware: "IPC-J1", manufacturer: "Gwell" });
  });

  it("ignores unrelated datagrams", () => {
    expect(parseProbeMatch("<Envelope><Hello/></Envelope>", "10.0.0.1")).toBeNull();
  });
});

describe("subnet expansion", () => {
  it("lists usable hosts", () => {
    const hosts = expandSubnet("192.168.10.0/24");
    expect(hosts).toHaveLength(254);
    expect(hosts[0]).toBe("192.168.10.1");
    expect(hosts.at(-1)).toBe("192.168.10.254");
  });

  it("normalizes a host address to its network", () => {
    // 10.0.0.77/30 → network 10.0.0.76, broadcast 10.0.0.79
    expect(expandSubnet("10.0.0.77/30")).toEqual(["10.0.0.77", "10.0.0.78"]);
  });

  it("rejects huge or invalid ranges", () => {
    expect(() => expandSubnet("10.0.0.0/8")).toThrow();
    expect(() => expandSubnet("999.1.1.1/24")).toThrow();
    expect(() => expandSubnet("abc")).toThrow();
  });
});

describe("unicast discovery", () => {
  it("finds a device that answers WS-Discovery probes", async () => {
    const responder = dgram.createSocket("udp4");
    responder.on("message", (msg, rinfo) => {
      if (msg.toString().includes("Probe")) responder.send(probeMatch("127.0.0.1"), rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => responder.bind(0, "127.0.0.1", r));
    const port = (responder.address() as AddressInfo).port;
    try {
      const devices = await discover({ subnet: "127.0.0.1/32", timeoutMs: 1000, targetPort: port });
      expect(devices).toHaveLength(1);
      expect(devices[0]).toMatchObject({ address: "127.0.0.1", onvifPort: 5000, manufacturer: "Gwell", via: ["unicast"] });
    } finally {
      responder.close();
    }
  });
});

describe("availability", () => {
  const h = 3_600_000;
  it("sums offline intervals inside the period", () => {
    const seq = [
      { type: "camera_offline", at: 2 * h },
      { type: "camera_online", at: 3 * h },
      { type: "camera_offline", at: 10 * h },
    ];
    expect(offlineDuration(seq, 0, 12 * h, false)).toBe(3 * h);
  });

  it("accounts for cameras already offline when the period starts", () => {
    expect(offlineDuration([{ type: "camera_online", at: 1 * h }], 0, 5 * h, true)).toBe(1 * h);
  });
});

describe("CSV export", () => {
  it("neutralizes spreadsheet formulas and escapes separators", () => {
    const csv = reportToCsv({
      from: new Date(),
      to: new Date(),
      periodHours: 24,
      eventsByDay: [],
      eventsByType: [],
      cameras: [{ cameraId: "1", name: '=HYPERLINK("http://x");Portão', availabilityPercent: 99.5, offlineMinutes: 7, disconnections: 1, motionEvents: 3, recordedHours: 23.9, recordedBytes: 1024 ** 3 }],
    });
    const line = csv.split("\r\n")[1]!;
    expect(line.startsWith(`"'=HYPERLINK`)).toBe(true);
    expect(line).toContain("99,5");
  });
});

describe("update check", () => {
  it("compares semantic versions", () => {
    expect(isNewer("1.2.0", "1.1.9")).toBe(true);
    expect(isNewer("v1.10.0", "1.9.9")).toBe(true);
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isNewer("0.9.0", "1.0.0")).toBe(false);
  });
});
