import { z } from "zod";
import { isValidHost } from "../../lib/net.js";
import { hasDriver } from "../drivers/registry.js";

const port = z.coerce.number().int("Porta inválida").min(1, "Porta inválida").max(65535, "Porta inválida");

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === "" ? null : v));

export const streamUrl = z
  .string()
  .trim()
  .max(1024)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === "rtsp:" || u.protocol === "rtsps:") && isValidHost(u.hostname.replace(/^\[|\]$/g, ""));
    } catch {
      return false;
    }
  }, "Informe uma URL RTSP válida, por exemplo rtsp://192.168.1.10:554/stream1");

const optionalStreamUrl = z
  .union([streamUrl, z.literal("")])
  .nullable()
  .optional()
  .transform((v) => (v === "" ? null : v));

const audioUrl = z
  .union([
    z
      .string()
      .trim()
      .max(1024)
      .refine((v) => /^(rtsps?|https?):\/\//i.test(v), "URL de áudio deve começar com rtsp:// ou http://"),
    z.literal(""),
  ])
  .nullable()
  .optional()
  .transform((v) => (v === "" ? null : v));

export const cameraInput = z.object({
  name: z.string().trim().min(1, "Informe o nome da câmera").max(80),
  location: optionalText(120),
  groupId: z.uuid("Grupo inválido").nullable().optional(),
  vendor: z
    .string()
    .default("generic-rtsp")
    .refine((v) => hasDriver(v), "Fabricante não suportado"),
  model: optionalText(80),
  protocol: z.enum(["rtsp", "onvif"]).default("rtsp"),
  host: z
    .string()
    .trim()
    .min(1, "Informe o IP ou hostname")
    .max(253)
    .refine(isValidHost, "IP ou hostname inválido"),
  macAddress: z
    .union([z.string().trim().regex(/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/, "MAC inválido, use o formato aa:bb:cc:dd:ee:ff"), z.literal("")])
    .nullable()
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null)),
  httpPort: port.default(80),
  rtspPort: port.default(554),
  rtspTransport: z.enum(["tcp", "udp", "auto"]).default("tcp"),
  customRecorder: z.boolean().default(false),
  onvifPort: port.nullable().optional(),
  username: optionalText(64),
  password: z.string().max(128).optional(),
  clearPassword: z.boolean().optional(),
  streamUrlMain: optionalStreamUrl,
  streamUrlSub: optionalStreamUrl,
  audioUrl,
  resolution: z
    .string()
    .trim()
    .regex(/^(\d{2,5}x\d{2,5})?$/, "Resolução no formato 1920x1080")
    .nullable()
    .optional()
    .transform((v) => (v === "" ? null : v)),
  codec: optionalText(20),
  transcode: z.boolean().default(false),
  hasAudio: z.boolean().default(false),
  hasPtz: z.boolean().default(false),
  enabled: z.boolean().default(true),
});

export type CameraInput = z.infer<typeof cameraInput>;

export const connectionInput = z.object({
  cameraId: z.uuid().optional(),
  vendor: z
    .string()
    .default("generic-rtsp")
    .refine((v) => hasDriver(v), "Fabricante não suportado"),
  host: z.string().trim().min(1, "Informe o IP ou hostname").max(253).refine(isValidHost, "IP ou hostname inválido"),
  httpPort: port.default(80),
  rtspPort: port.default(554),
  rtspTransport: z.enum(["tcp", "udp", "auto"]).default("auto"),
  onvifPort: port.nullable().optional(),
  username: optionalText(64),
  password: z.string().max(128).optional(),
  streamUrlMain: optionalStreamUrl,
  audioUrl,
});
