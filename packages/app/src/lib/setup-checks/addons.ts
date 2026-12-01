// Chat add-ons: from `acp_addon_status`. Shown only while the Chat Labs switch is on.
import type { AddonList } from '../acpAddon';
import type { CheckRow } from './types';
import { worded } from './words';

export function checkAddons(list: AddonList): CheckRow[] {
  return list.addons.map((a): CheckRow => {
    const id = `addon-${a.agent}`;
    const vars = { label: a.label };
    const install = { kind: 'installAddon', agentId: a.agent } as const;
    if (a.state === 'installed') {
      const old = a.pinned_version !== null && a.version !== a.pinned_version;
      return old
        ? worded(id, 'warn', { key: 'overview.check.addon.old', vars, fix: 'overview.fix.update' }, install)
        : worded(id, 'ok', { key: 'overview.check.addon.upToDate', vars });
    }
    if (a.state === 'installing') return worded(id, 'warn', { key: 'overview.check.addon.installing', vars });
    if (a.state === 'failed') {
      return worded(id, 'fail', { key: a.detail ? undefined : 'overview.check.addon.failed', vars, fix: 'overview.fix.install' }, install, a.detail ?? '');
    }
    return worded(id, 'warn', { key: 'overview.check.addon.notInstalled', vars, fix: 'overview.fix.install' }, install);
  });
}
