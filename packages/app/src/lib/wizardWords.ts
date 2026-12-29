// What Rust says while the agent wizard runs (step names, notes, "your turn", warnings), in the app's language. Only for showing.
import { getLanguage } from '../i18n';
import { wizardWords } from '../i18n/en/wizardWords';
import { sentenceMatcher } from './riskWords';

const { sentence } = sentenceMatcher(wizardWords, new Set(['note', 'why', 'who']));

export function wizardText(text: string): string {
  return getLanguage() === 'en' ? text : sentence(text);
}
