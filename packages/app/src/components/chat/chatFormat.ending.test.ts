import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../../i18n';
import { endingText } from './chatFormat';

describe('endingText', () => {
  afterEach(() => setLanguagePref('en'));
  it('keeps English and translates the backend done line in zh-TW', () => {
    expect(endingText('Done · 1 s')).toBe('Done · 1 s');
    setLanguagePref('zh-TW');
    expect(endingText('Done · 1 s')).toBe('完成 · 1 秒');
    expect(endingText('Done · 3 files · 1 h 5 min')).toBe('完成 · 3 個檔案 · 1 小時 5 分鐘');
    expect(endingText('You stopped it')).toBe('你已停止');
    expect(endingText('Something went wrong: x')).toBe('發生問題：x');
  });
  it('translates the other fixed endings and the far "file is gone" error in zh-TW', async () => {
    setLanguagePref('zh-TW');
    expect(endingText('Probably signed out')).toBe('可能已登出');
    expect(endingText('No answer for 3 min')).toBe('已 3 分鐘沒有回應');
    expect(endingText('Claude hit its usage limit')).toBe('Claude 已達使用上限');
    expect(endingText('Claude hit its usage limit. It said: resets 5pm')).toBe('Claude 已達使用上限。它說：resets 5pm');
    expect(endingText('Your API key was not accepted: invalid x-api-key')).toBe('你的 API 金鑰沒有被接受：invalid x-api-key');
    const { errorSentence } = await import('../../lib/sayError');
    expect(errorSentence('FILES_NOT_FOUND: That file is not there any more.')).toBe('這個檔案已經不在了。');
  });
  it('translates the line of a chat closed while it was working', () => {
    expect(endingText('The chat was closed while this was running.')).toBe('The chat was closed while this was running.');
    setLanguagePref('zh-TW');
    expect(endingText('The chat was closed while this was running.')).toBe('執行中對話被關閉了。');
  });
  it('says a missing sign-in variable as a setup line with the Sign in reason', async () => {
    const { CODEX_UNSET } = await import('../../lib/sessionChatModel');
    expect(endingText(CODEX_UNSET)).toBe("Codex isn't set up on this PC yet");
    setLanguagePref('zh-TW');
    expect(endingText(CODEX_UNSET)).toBe('這台電腦還沒設定好 Codex');
  });
});

describe('a refusal', () => {
  afterEach(() => setLanguagePref('en'));
  it('reads as the plain outcome in zh-TW, with no Retry', async () => {
    setLanguagePref('zh-TW');
    expect(endingText('You said no, so the agent stopped')).toBe('你拒絕了，所以 AI 助理停下來了');
    const { endingButtons } = await import('./TurnEndingButtons');
    expect(endingButtons('said_no', { onRetry: async () => null })).toEqual([]);
  });
});
