import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../../i18n';
import { checkpointTitle, formatDelta } from './history-model';

afterEach(() => setLanguagePref('en', false));

describe('History rows in zh-TW', () => {
  it('says the backend labels and counts in Chinese, and keeps a label it does not know', () => {
    setLanguagePref('zh-TW', false);
    expect(checkpointTitle({ label: 'After turn 4', kind: 'after', turn: 4 })).toBe('第 4 輪結束後');
    expect(checkpointTitle({ label: 'Before turn 1', kind: 'before', turn: 1 })).toBe('第 1 輪開始前');
    expect(checkpointTitle({ label: 'Before undo', kind: 'undo', turn: 4 })).toBe('復原前');
    expect(checkpointTitle({ label: 'My own point' })).toBe('My own point');
    expect(formatDelta({ files: 0, added: 0, deleted: 0 })).toBe('沒有檔案變更');
    expect(formatDelta({ files: 1, added: 1, deleted: 1 })).toBe('1 個檔案 +1 −1');
  });
});
