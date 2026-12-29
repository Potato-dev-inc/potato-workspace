// What Rust says about an approval (what the command does, the package check), in the app's language. Only for showing: the English
// text stays the key everywhere else. A sentence that is not in the list stays as it came.
import { getLanguage, t, type MessageKey } from '../i18n';
import { riskWords } from '../i18n/en/riskWords';

/** Finds Rust's English sentence in `words` and says it in the app's language. `ours`: the holes that hold words of ours; the rest is a path or a name and is never touched. */
export function sentenceMatcher(words: Partial<Record<MessageKey, string>>, ours: ReadonlySet<string>) {
  const entries = Object.entries(words) as [MessageKey, string][];
  const fixed = new Map(entries.filter(([, text]) => !text.includes('{')).map(([key, text]) => [text, key]));
  /** One pattern per sentence with holes, the one with the most fixed text first. */
  const patterns = entries
    .filter(([, text]) => text.includes('{'))
    .sort(([, a], [, b]) => b.replace(/\{\w+\}/g, '').length - a.replace(/\{\w+\}/g, '').length)
    .map(([key, text]) => {
      const parts = text.split(/\{(\w+)\}/);
      const source = parts.map((part, i) => (i % 2 ? (part === 'n' || part === 'k' ? '([\\d.,KMB]+)' : '(.+?)') : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
      return { key, names: parts.filter((_, i) => i % 2), pattern: new RegExp(`^${source}$`, 's') };
    });

  const sentence = (text: string): string => {
    const key = fixed.get(text);
    if (key) return t(key);
    for (const p of patterns) {
      const hit = p.pattern.exec(text);
      if (hit) return t(p.key, Object.fromEntries(p.names.map((name, i) => [name, ours.has(name) ? sentence(hit[i + 1]) : hit[i + 1]])));
    }
    return text;
  };
  return { fixed, sentence };
}

const { fixed, sentence } = sentenceMatcher(riskWords, new Set(['age', 'how']));

export function riskText(text: string): string {
  return getLanguage() === 'en' ? text : sentence(text);
}

/** A package row's line: a few facts with a dot between them. */
export function packageText(text: string): string {
  return getLanguage() === 'en' ? text : (fixed.has(text) || !text.includes(' · ') || text.startsWith('Look closer') ? sentence(text) : text.split(' · ').map(sentence).join(' · '));
}
