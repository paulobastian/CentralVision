import { createHmac } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { env } from "../../config/env.js";
import type { Role } from "../users/permissions.js";

const ISSUER = "central-vision";
// Distinct keys per token kind so a stream token can never be replayed as an access token.
const deriveKey = (purpose: string) => new Uint8Array(createHmac("sha256", env.JWT_SECRET).update(purpose).digest());
const accessKey = deriveKey("access-token");
const streamKey = deriveKey("stream-token");

export type AccessClaims = { sub: string; role: Role; fam: string; mcp: boolean };

export async function signAccessToken(claims: AccessClaims) {
  return new SignJWT({ role: claims.role, fam: claims.fam, mcp: claims.mcp })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setAudience("api")
    .setIssuedAt()
    .setExpirationTime(`${env.ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(accessKey);
}

export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, accessKey, { issuer: ISSUER, audience: "api", algorithms: ["HS256"] });
  return { sub: String(payload.sub), role: payload.role as Role, fam: String(payload.fam), mcp: Boolean(payload.mcp) };
}

export type StreamAction = "read" | "playback";
export type StreamClaims = { sub: string; cam: string; act: StreamAction };

export const STREAM_TOKEN_TTL_SECONDS = 300;

export async function signStreamToken(claims: StreamClaims, ttlSeconds = STREAM_TOKEN_TTL_SECONDS) {
  return new SignJWT({ cam: claims.cam, act: claims.act })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setAudience("stream")
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(streamKey);
}

const playbackKey = deriveKey("playback-token");

export type PlaybackClaims = { sub: string; cam: string; start: string; dur: number; dl: boolean };

/** Grants access to one recorded interval only, so the URL can be used directly in a <video> element or download link. */
export async function signPlaybackToken(claims: PlaybackClaims, ttlSeconds = 1800) {
  return new SignJWT({ cam: claims.cam, start: claims.start, dur: claims.dur, dl: claims.dl })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setAudience("playback")
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(playbackKey);
}

export async function verifyPlaybackToken(token: string): Promise<PlaybackClaims> {
  const { payload } = await jwtVerify(token, playbackKey, { issuer: ISSUER, audience: "playback", algorithms: ["HS256"] });
  return { sub: String(payload.sub), cam: String(payload.cam), start: String(payload.start), dur: Number(payload.dur), dl: Boolean(payload.dl) };
}

export async function verifyStreamToken(token: string): Promise<StreamClaims> {
  const { payload } = await jwtVerify(token, streamKey, { issuer: ISSUER, audience: "stream", algorithms: ["HS256"] });
  return { sub: String(payload.sub), cam: String(payload.cam), act: payload.act as StreamAction };
}
