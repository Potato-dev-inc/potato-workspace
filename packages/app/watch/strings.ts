// The words this page adds to the app's own (the app's chat view brings the rest, in en and zh-TW).
import { useLanguage } from '../src/i18n';

const words = {
  en: {
    page: 'Watching a helper',
    helper: 'Helper',
    lost: 'Connection lost, trying again…',
    open: 'Open in Potato Workspace',
    answerHere: 'Answer in Potato Workspace',
    loading: 'Connecting…',
  },
  'zh-TW': {
    page: '觀看幫手',
    helper: '幫手',
    lost: '連線中斷，正在重新連線…',
    open: '在 Potato Workspace 中開啟',
    answerHere: '請在 Potato Workspace 中回答',
    loading: '連線中…',
  },
} as const;

export type Words = Record<keyof (typeof words)['en'], string>;
export const useWords = (): Words => words[useLanguage()];
