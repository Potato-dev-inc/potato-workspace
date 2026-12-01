import { useT } from '../../i18n';
import type { LendApi } from '../../lib/lend';
import type { TeamApi, TeamConfigView } from '../../lib/team';
import { TeamPage as TeamSettings } from '../settings/blocks/TeamPage';
import { TeamLinkFix } from './TeamLinkFix';
import type { LinkStatus } from './team-page-model';

/**
 * Setup: for the owner, how the team connects; then the people table with roles, invite code, connection and Leave team. This is the Settings team block, re-hosted
 * as it is (same words, same calls), so nothing about team setup changes.
 */
export function SetupTab({
  api,
  lendApi,
  displayName,
  config,
  link,
  onRefresh,
  onMoved,
}: {
  api: TeamApi;
  lendApi?: LendApi;
  displayName?: string;
  config: TeamConfigView;
  link: LinkStatus;
  onRefresh: () => void;
  onMoved: () => void;
}) {
  const t = useT();
  const host = config.relay.replace(/^https?:\/\//, '');
  return (
    <div className="tpg-setup" data-testid="setup-tab">
      <p className="tpg-sub">{t('teamHub.setup.note')}</p>
      {config.admin && config.enabled && config.transport === 'relay' && api.moveRelay && (
        <section className="tpg-link-text" aria-labelledby="tpg-connect-title" data-testid="team-connect-row">
          <h3 className="tpg-sheet-title" id="tpg-connect-title">
            {t('teamHub.connect.title')}
          </h3>
          <p className="tpg-sub">{t('teamHub.connect.now', { host })}</p>
          <TeamLinkFix api={api} status={{ ...link, action: null, choices: true }} admin currentHost={host} onRefresh={onRefresh} onMoved={onMoved} />
        </section>
      )}
      <TeamSettings api={api} lend={lendApi} displayName={displayName} hideStatus />
    </div>
  );
}
