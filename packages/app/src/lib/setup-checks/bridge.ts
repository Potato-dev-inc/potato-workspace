// The app's own local server: other tools and agents reach Potato Workspace through it. Running = the app has found its
// address. Plain words only: the person never needs to know what the server is called.
import type { CheckRow, SetupCheckContext } from './types';
import { worded } from './words';

export function checkBridge(ctx: SetupCheckContext): CheckRow[] {
  return [
    ctx.bridgeUrl
      ? worded('bridge', 'ok', { key: 'overview.check.bridge.ok' })
      : worded('bridge', 'fail', { key: 'overview.check.bridge.restart' }),
  ];
}
