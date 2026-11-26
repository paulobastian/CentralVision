declare module "onvif" {
  import { EventEmitter } from "node:events";

  type Cb<T = unknown> = (err: Error | null, data: T, xml?: string) => void;

  export interface CamOptions {
    hostname: string;
    port?: number;
    username?: string;
    password?: string;
    timeout?: number;
    preserveAddress?: boolean;
    autoconnect?: boolean;
  }

  export interface OnvifProfile {
    $: { token: string };
    name: string;
    videoEncoderConfiguration?: { encoding?: string; resolution?: { width: number; height: number } };
    PTZConfiguration?: unknown;
  }

  export class Cam extends EventEmitter {
    constructor(options: CamOptions, callback?: (this: Cam, err: Error | null) => void);
    hostname: string;
    port: number;
    profiles?: OnvifProfile[];
    defaultProfile?: OnvifProfile;
    capabilities?: Record<string, unknown>;
    connect(cb: Cb): void;
    getDeviceInformation(cb: Cb<Record<string, string>>): void;
    getStreamUri(opts: { protocol?: string; profileToken?: string; stream?: string }, cb: Cb<{ uri: string }>): void;
    getSnapshotUri(opts: { profileToken?: string }, cb: Cb<{ uri: string }>): void;
    getProfiles(cb: Cb<OnvifProfile[]>): void;
    continuousMove(opts: { x?: number; y?: number; zoom?: number; profileToken?: string }, cb: Cb): void;
    stop(opts: { panTilt?: boolean; zoom?: boolean; profileToken?: string }, cb: Cb): void;
    getPresets(opts: { profileToken?: string }, cb: Cb<Record<string, string>>): void;
    gotoPreset(opts: { preset: string; profileToken?: string; speed?: { x: number; y: number; zoom: number } }, cb: Cb): void;
    setPreset(opts: { presetName: string; presetToken?: string; profileToken?: string }, cb: Cb<unknown>): void;
    removePreset(opts: { presetToken: string; profileToken?: string }, cb: Cb): void;
    getSystemDateAndTime(cb: Cb<Date>): void;
  }

  export const Discovery: EventEmitter & {
    probe(options: { timeout?: number; resolve?: boolean }, cb: Cb<Cam[]>): void;
  };

  const onvif: { Cam: typeof Cam; Discovery: typeof Discovery };
  export default onvif;
}
