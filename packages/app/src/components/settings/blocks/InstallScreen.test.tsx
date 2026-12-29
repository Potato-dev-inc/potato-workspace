import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AddAgentRun } from '../../../lib/addAgent';
import { InstallScreen } from './AddAgentParts';

const no = () => undefined;
const show = (what_will_run: string[]) =>
  renderToStaticMarkup(
    <InstallScreen run={{ install: { kind: 'program', label: 'Thing', what_will_run, source_host: '', can_install: false } } as unknown as AddAgentRun} busy={false} onInstall={no} onNotNow={no} onCheckAgain={no} onTerminal={no} />,
  );

it('shows the command to run, and never an empty box when there is none', () => {
  expect(show(['npm install -g thing'])).toContain('aa-cmdbox');
  const none = show([]);
  expect(none).not.toContain('aa-cmdbox');
  expect(none).toContain('from its own website');
});
