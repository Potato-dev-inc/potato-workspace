// Traditional Chinese (Taiwan) for ../en/adapterUpdate.ts (same keys). Term choices are listed at the top of ../zh-TW.ts.
import type { EnglishKey } from '../en';

export const adapterUpdate: Partial<Record<EnglishKey, string>> = {
  'adapterUpdate.title': "讓對話附加元件保持在最新版",
  'adapterUpdate.titleHelp': "對話會用到每個 AI 助理各自的一個小附加元件。這裡每天會找一次 Potato Workspace 測試過的新版本，這樣新模型出現時不用等應用程式更新。沒測試過的版本一律不會安裝。",
  'adapterUpdate.modeLabel': "找到測試過的更新時",
  'adapterUpdate.modeAsk': "安裝前先問我",
  'adapterUpdate.modeAuto': "自動安裝",
  'adapterUpdate.rowLabel': "{label} 對話附加元件",
  'adapterUpdate.upToDate': "已是最新。目前使用版本 {version}。",
  'adapterUpdate.available': "有可用更新：{label} 對話附加元件 {from} → {to}",
  'adapterUpdate.adds': "新增：{list}",
  'adapterUpdate.after': "新開的對話會用新版本。已經開著的對話會維持舊版，直到結束。",
  'adapterUpdate.update': "更新",
  'adapterUpdate.updateAria': "把 {label} 對話附加元件更新到版本 {version}",
  'adapterUpdate.updating': "正在更新並測試…",
  'adapterUpdate.rollBack': "還原",
  'adapterUpdate.rollBackAria': "把 {label} 對話附加元件還原到版本 {version}",
  'adapterUpdate.checkNow': "立即檢查",
  'adapterUpdate.fail.start_test': "新版本沒有通過啟動測試，所以仍在使用舊版。",
  'adapterUpdate.fail.not_tested_file': "下載的檔案不是測試過的那一個，所以沒有啟用。仍在使用舊版。",
  'adapterUpdate.fail.install': "更新無法安裝。仍在使用舊版，可以再試一次。",
  'adapterUpdate.fail.other': "更新沒有完成。仍在使用舊版。",
  'adapterUpdate.programNewer': "{label} 本身比這個轉接元件測試過的版本還新。對話應該仍可正常使用。",
  'adapterUpdate.error': "沒有成功，什麼都沒有改變。",
};
