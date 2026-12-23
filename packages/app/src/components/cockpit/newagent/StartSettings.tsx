// The permission and effort chips of the New agent page: the chat composer's own ChipMenu, fed with the lists the agent
// itself sends (`agent_model_options`), so the words, the notes under each choice and the warning colour for a "never ask"
// mode are the composer's. A chip shows only when the agent offers that setting; what is picked goes to the chat when it starts.
import { ChipMenu } from '../../chat/ChipMenu';
import { chipWord } from '../../chat/chipWords';
import { isFullAccessMode } from '../../chat/permissionChip';
import type { AgentSetting } from '../../../lib/modelOptions';
import { useT } from '../../../i18n';

export interface StartSettingsProps {
  agentLabel: string;
  mode: AgentSetting | null;
  effort: AgentSetting | null;
  /** What was picked here ('' / absent: the agent's own start value). */
  picked: { mode?: string; effort?: string };
  onPick: (kind: 'mode' | 'effort', value: string) => void;
  /** Why the chips are off now (a start is under way), or null. */
  off?: string | null;
}

export function StartSettings({ agentLabel, mode, effort, picked, onPick, off = null }: StartSettingsProps) {
  const t = useT();
  const one = (kind: 'mode' | 'effort', setting: AgentSetting | null) => {
    if (!setting) return null;
    const value = picked[kind] || setting.current || setting.choices[0]!.value;
    const choices = setting.choices.map((c) => ({ ...c, name: chipWord(c.name) }));
    const shown = choices.find((c) => c.value === value);
    const kindName = t(kind === 'mode' ? 'pane.chipPermissions' : 'pane.chipEffort');
    // The risk is judged on the agent's own wording, not the translated one.
    const full = kind === 'mode' && isFullAccessMode(setting.choices.find((c) => c.value === value));
    return (
      <ChipMenu
        key={kind}
        chipId={`na-${kind}`}
        label={t(kind === 'mode' ? 'newAgent.permissionFor' : 'newAgent.effortFor', { name: agentLabel })}
        hint={`${kindName}: ${shown?.name ?? value}${shown?.description ? ` - ${shown.description}` : ''}${off ? ` - ${off}` : ''}`}
        caption={kindName}
        value={value}
        choices={choices}
        disabled={off !== null}
        tone={full ? 'risk' : undefined}
        onChange={(next) => onPick(kind, next)}
      />
    );
  };
  return (
    <>
      {one('mode', mode)}
      {one('effort', effort)}
    </>
  );
}
