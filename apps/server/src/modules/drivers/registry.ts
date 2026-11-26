import { genericRtspDriver } from "./generic-rtsp.js";
import { gsee5Driver } from "./gsee5.js";
import { icam365Driver } from "./icam365.js";
import { onvifDriver } from "./onvif.js";
import type { CameraDriver } from "./types.js";
import { v360proDriver } from "./v360pro.js";
import { yooseeDriver } from "./yoosee.js";

const drivers = new Map<string, CameraDriver>();

export function registerDriver(driver: CameraDriver) {
  if (drivers.has(driver.id)) throw new Error(`Driver duplicado: ${driver.id}`);
  drivers.set(driver.id, driver);
}

[genericRtspDriver, onvifDriver, yooseeDriver, gsee5Driver, icam365Driver, v360proDriver].forEach(registerDriver);

export function getDriver(id: string): CameraDriver {
  return drivers.get(id) ?? genericRtspDriver;
}

export function hasDriver(id: string): boolean {
  return drivers.has(id);
}

export function listDrivers(): CameraDriver[] {
  return [...drivers.values()];
}
