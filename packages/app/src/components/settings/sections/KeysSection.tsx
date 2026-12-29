// Settings > Keys: provider API keys, and removing keys.
// Secrets save on blur / Enter (never per keystroke, never on a Save button).
import { errorSentence } from '../../../lib/sayError';
import { useT } from '../../../i18n';
import { useState } from 'react';
import type { SettingsPatch } from '../../../lib/settings';
import { secretsApi, type ProviderSecretName } from '../../../lib/secrets';
import { ApiKeyField } from '../ApiKeyField';
import type { RowDef, SettingsEnv } from '../model';
import { Btn, SettingBlock, SettingRow } from '../settings-ui';

const KEYWORDS = 'api key anthropic openai openrouter keychain credential';

const REMOVE_ALL_HINT = 'Deletes Anthropic, OpenAI and OpenRouter keys here. Agents lose access.';

// ---------- provider keys ----------

interface ProviderKeyDef {
  id: string;
  label: string;
  name: ProviderSecretName;
  placeholder: string;
  hint: string;
}

const PROVIDER_KEYS: ProviderKeyDef[] = [
  {
    id: 'key-anthropic',
    label: 'Anthropic API key',
    name: 'anthropic_api_key',
    placeholder: 'Paste your key',
    hint: 'Claude chats use this key instead of your Claude login while it is saved.',
  },
  {
    id: 'key-openai',
    label: 'OpenAI API key',
    name: 'openai_api_key',
    placeholder: 'Paste your key',
    hint: 'Only for chat add-ons that ask for it, like Aider. Codex and OpenCode use their own.',
  },
  {
    id: 'key-openrouter',
    label: 'OpenRouter API key',
    name: 'openrouter_api_key',
    placeholder: 'Paste your key',
    hint: 'Only for chat add-ons that ask for it, like Aider. OpenCode uses its own.',
  },
];

function ProviderKey({ env, def }: { env: SettingsEnv; def: ProviderKeyDef }) {
  const t = useT();
  const label = t(`settings.row.${def.id}.label` as 'settings.row.key-anthropic.label');
  return (
    <SettingBlock label={label} description={t(`settings.row.${def.id}.hint` as 'settings.row.key-anthropic.hint')}>
      <ApiKeyField
        label={label}
        name={def.name}
        placeholder={t('keys.paste')}
        fileValue={env.settings[def.name]}
        onFileChange={(value) => {
          const change: SettingsPatch = {};
          change[def.name] = value ?? null;
          return env.patch(change);
        }}
        onSaved={env.markSaved}
        onConfirmRemove={() =>
          env.confirm({
            title: t('keys.removeTitle', { name: def.label.replace(' API key', '') }),
            body: t('keys.removeBody'),
            confirmLabel: t('settings.remove'),
          })
        }
      />
    </SettingBlock>
  );
}

// ---------- remove all ----------

function RemoveAllKeys({ env }: { env: SettingsEnv }) {
  const t = useT();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    env.setError(null);
    const ok = await env.confirm({
      title: t('keys.removeAllTitle'),
      body: t('keys.removeAllBody'),
      confirmLabel: t('keys.removeAllConfirm'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      if ((await secretsApi.storageInfo()).secure) {
        for (const def of PROVIDER_KEYS) await secretsApi.remove(def.name);
      }
      await env.patch({ anthropic_api_key: null, openai_api_key: null, openrouter_api_key: null });
      env.markSaved();
    } catch (e) {
      env.setError(t('keys.notRemoved', { reason: errorSentence(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow label={t('settings.row.remove-all-keys.label')} description={t('settings.row.remove-all-keys.hint')}>
      <Btn disabled={busy} onClick={() => void run()}>
        {t('keys.removeBtn')}
      </Btn>
    </SettingRow>
  );
}

// ---------- the rows ----------

export const keysRows: RowDef[] = [
  ...PROVIDER_KEYS.map(
    (def): RowDef => ({
      id: def.id,
      label: def.label,
      hint: def.hint,
      keywords: KEYWORDS,
      group: 'Provider keys',
      render: (env) => <ProviderKey env={env} def={def} />,
    }),
  ),
  {
    id: 'remove-all-keys',
    label: 'Remove all keys',
    hint: REMOVE_ALL_HINT,
    keywords: `${KEYWORDS} remove delete clear`,
    group: 'Remove keys',
    danger: true,
    render: (env) => <RemoveAllKeys env={env} />,
  },
];
