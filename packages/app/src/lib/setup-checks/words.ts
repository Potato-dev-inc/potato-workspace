// A setup row keeps how to say itself, so it can be said again when the language changes.
import { t } from '../../i18n';
import { timeOf } from './test-memory';
import type { CheckRow, CheckStatus, FixAction, RowWords } from './types';

export function inLanguage(row: CheckRow): CheckRow {
  const say = row.say;
  if (!say) return row;
  const vars = { ...say.vars, ...(say.at ? { time: timeOf(say.at) } : {}), ...(say.group ? { name: t(`overview.check.group.${say.group}`) } : {}) };
  return {
    ...row,
    sentence: say.key ? t(say.key, vars) : row.sentence,
    fix: row.fix && say.fix ? { ...row.fix, label: t(say.fix) } : row.fix,
  };
}

/** A row in the language on screen. `raw`: the backend's own sentence, used when `say` has no key. */
export function worded(id: string, status: CheckStatus, say: RowWords, fix: Omit<FixAction, 'label'> | null = null, raw = ''): CheckRow {
  return inLanguage({ id, status, say, sentence: raw, fix: fix && { ...fix, label: '' } });
}
