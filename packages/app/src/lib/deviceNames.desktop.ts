// The desktop's way to read the device names (the app window only; a browser tab has none).
import { invoke } from '@tauri-apps/api/core';
import { DEVICE_NAMES_CHANGED, type DeviceNameMap } from './deviceNames';

const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// Chats that open while the names are still on their way share that one answer (R22-7). Nothing is kept afterwards.
let asking: Promise<DeviceNameMap> | null = null;
// A rename makes the answer on its way old. Registered at load, so it runs before any chat reads again.
if (typeof window !== 'undefined') window.addEventListener(DEVICE_NAMES_CHANGED, () => (asking = null));

export function loadDesktopDeviceNames(): Promise<DeviceNameMap> {
  if (!isTauri()) return Promise.resolve({});
  if (asking) return asking;
  const mine: Promise<DeviceNameMap> = (async () => invoke<DeviceNameMap>('device_names'))().finally(() => {
    if (asking === mine) asking = null;
  });
  asking = mine;
  return mine;
}
