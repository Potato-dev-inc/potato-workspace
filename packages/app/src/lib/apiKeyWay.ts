// The way out of every sign-in prompt for people who pay by API key: the agents whose chats use a key saved in Settings > Keys.
import { openSettingsAt } from './openSettingsAt';

const KEY_ROW: Record<string, string> = { claude: 'key-anthropic' };

export const takesApiKey = (agentId: string | undefined): boolean => !!agentId && agentId in KEY_ROW;

/** Opens Settings on that key, with the cursor in it. */
export const openApiKey = (agentId: string): void => openSettingsAt('keys', KEY_ROW[agentId], { focusField: true });
