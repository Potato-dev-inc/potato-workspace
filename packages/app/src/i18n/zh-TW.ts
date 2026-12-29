// Traditional Chinese (Taiwan). Reviewed wording (Fable review); the messages live in the group files under ./zh-TW.
// Same keys as en.ts; a key left out falls back to English. Product names, file paths and model ids are never translated.
//
// Term choices (keep them the same in every group file):
//   agent     -> AI 助理   Taiwan already says 助理 for this kind of thing (Google 助理, 語音助理, AI 助理), so a person
//                          who does not code understands it at once. 代理程式 is the Microsoft glossary word: correct,
//                          but it reads like a system process, and bare 代理 sounds like a sales agent or a proxy.
//   helper    -> 幫手      an AI 助理 that another AI 助理 started; short, and clearly not the same word as 助理.
//   chat      -> 對話      both the Chat view and "your chats"; 聊天 sounds like small talk, not work.
//   terminal  -> 終端機
//   pane      -> AI 助理   an open pane is an AI 助理 in the UI now; the app no longer says 窗格.
//   sign in   -> 登入 (verb, state); a sign-in you can pick or add (the noun) -> 帳號
//   usage     -> 使用量;  plan -> 方案
//   project 專案, branch 分支, Inbox 收件匣, Settings 設定, reset 重設, undo 復原, restore 還原,
//   checkpoint 還原點, snapshot 快照, separate copy 獨立副本, hand off 交接, turn 輪, PC 電腦, tray 系統匣,
//   Night Shift 夜班, Mission 任務計畫, Simple mode 簡易模式, Labs 搶先體驗.
//   The reader is 你 (not 您). Chinese text uses full-width punctuation, with a space between Chinese and Latin or digits.
import type { EnglishKey } from './en';
import { minions } from './zh-TW/minions';
import { taskDrag } from './zh-TW/taskDrag';
import { crewChip } from './zh-TW/crewChip';
import { modelPick } from './zh-TW/modelPick';
import { r15misc } from './zh-TW/r15misc';
import { r21 } from './zh-TW/r21';
import { common } from './zh-TW/common';
import { sidebar } from './zh-TW/sidebar';
import { whatsnew } from './zh-TW/whatsnew';
import { inbox } from './zh-TW/inbox';
import { status } from './zh-TW/status';
import { newAgent } from './zh-TW/newAgent';
import { pane } from './zh-TW/pane';
import { addAgent } from './zh-TW/addAgent';
import { addProvider } from './zh-TW/addProvider';
import { storeWords } from './zh-TW/storeWords';
import { settings } from './zh-TW/settings';
import { firstRun } from './zh-TW/firstRun';
import { inboxCards } from './zh-TW/inboxCards';
import { lookFeel } from './zh-TW/lookFeel';
import { risk } from './zh-TW/risk';
import { state } from './zh-TW/state';
import { overview } from './zh-TW/overview';
import { team } from './zh-TW/team';
import { companion } from './zh-TW/companion';
import { timeline } from './zh-TW/timeline';
import { companions } from './zh-TW/companions';
import { settingsRows } from './zh-TW/settingsRows';
import { settingsPreviews } from './zh-TW/settingsPreviews';
import { settingsLane } from './zh-TW/settingsLane';
import { settingsIntake } from './zh-TW/settingsIntake';
import { settingsShortcuts } from './zh-TW/settingsShortcuts';
import { settingsGeneral } from './zh-TW/settingsGeneral';
import { settingsModelBridge } from './zh-TW/settingsModelBridge';
import { settingsMisc } from './zh-TW/settingsMisc';
import { settingsBridge } from './zh-TW/settingsBridge';
import { settingsToolbelt } from './zh-TW/settingsToolbelt';
import { settingsKeys } from './zh-TW/settingsKeys';
import { settingsPack } from './zh-TW/settingsPack';
import { settingsAgentPage } from './zh-TW/settingsAgentPage';
import { installs } from './zh-TW/installs';
import { adapterUpdate } from './zh-TW/adapterUpdate';
import { settingsPreload } from './zh-TW/settingsPreload';
import { standbyHelpers } from './zh-TW/standbyHelpers';
import { settingsAgents } from './zh-TW/settingsAgents';
import { settingsTelegram } from './zh-TW/settingsTelegram';
import { settingsLend } from './zh-TW/settingsLend';
import { settingsTeam } from './zh-TW/settingsTeam';
import { settingsConnect } from './zh-TW/settingsConnect';
import { settingsPhone } from './zh-TW/settingsPhone';
import { workerUpdate } from './zh-TW/workerUpdate';
import { setupStep } from './zh-TW/setupStep';
import { notify } from './zh-TW/notify';
import { board } from './zh-TW/board';
import { routines } from './zh-TW/routines';
import { teamPage } from './zh-TW/teamPage';
import { phone } from './zh-TW/phone';
import { phoneChat } from './zh-TW/phoneChat';
import { noReply } from './zh-TW/noReply';
import { pending } from './zh-TW/pending';
import { desk } from './zh-TW/desk';
import { sentFrom } from './zh-TW/sentFrom';
import { projectBudget } from './zh-TW/projectBudget';
import { dnd } from './zh-TW/dnd';
import { files } from './zh-TW/files';
import { artifacts } from './zh-TW/artifacts';
import { guide } from './zh-TW/guide';
import { pet } from './zh-TW/pet';
import { phoneCompose } from './zh-TW/phoneCompose';
import { phoneShell } from './zh-TW/phoneShell';
import { phoneHalf } from './zh-TW/phoneHalf';
import { chatUx } from './zh-TW/chatUx';
import { chatMore } from './zh-TW/chatMore';
import { r9 } from './zh-TW/r9';
import { r10 } from './zh-TW/r10';
import { r12ui } from './zh-TW/r12ui';
import { r13ui } from './zh-TW/r13ui';
import { r14review } from './zh-TW/r14review';
import { r14ui } from './zh-TW/r14ui';
import { r15far } from './zh-TW/r15far';
import { r21fn } from './zh-TW/r21fn';
import { r23ui } from './zh-TW/r23ui';
import { r24words } from './zh-TW/r24words';
import { r25words } from './zh-TW/r25words';
import { riskWords } from './zh-TW/riskWords';
import { wizard } from './zh-TW/wizard';
import { wizardWords } from './zh-TW/wizardWords';
import { r24pal } from './zh-TW/r24pal';
import { pluralOne } from './zh-TW/pluralOne';
import { r11ui } from './zh-TW/r11ui';
import { point } from './zh-TW/point';
import { markup } from './zh-TW/markup';
import { check } from './zh-TW/check';
import { flow } from './zh-TW/flow';
import { appUx } from './zh-TW/appUx';
import { deskReview } from './zh-TW/deskReview';
import { devices } from './zh-TW/devices';
import { myAgents } from './zh-TW/myAgents';
import { crews } from './zh-TW/crews';
import { workflows } from './zh-TW/workflows';
import { workflowCard, markupCard } from './zh-TW/workflowCard';
import { crewCanvas } from './zh-TW/crewCanvas';
import { crewTalk } from './zh-TW/crewTalk';
import { account } from './zh-TW/account';
import { agentRules } from './zh-TW/agentRules';
import { rail } from './zh-TW/rail';
import { connect } from './zh-TW/connect';

export const zhTW: Partial<Record<EnglishKey, string>> = {
  ...common,
  ...sidebar,
  ...inbox,
  ...whatsnew,
  ...status,
  ...newAgent,
  ...pane,
  ...addAgent,
  ...addProvider,
  ...storeWords,
  ...settings,
  ...firstRun,
  ...inboxCards,
  ...lookFeel,
  ...risk,
  ...state,
  ...overview,
  ...team,
  ...companion,
  ...companions,
  ...timeline,
  ...settingsRows,
  ...settingsPreviews,
  ...settingsLane,
  ...settingsIntake,
  ...settingsShortcuts,
  ...settingsGeneral,
  ...settingsModelBridge,
  ...settingsMisc,
  ...settingsBridge,
  ...settingsToolbelt,
  ...settingsKeys,
  ...settingsPack,
  ...settingsAgentPage,
  ...installs,
  ...adapterUpdate,
  ...settingsPreload,
  ...standbyHelpers,
  ...settingsAgents,
  ...settingsTelegram,
  ...settingsLend,
  ...settingsTeam,
  ...settingsConnect,
  ...settingsPhone,
  ...workerUpdate,
  ...setupStep,
  ...notify,
  ...board,
  ...routines,
  ...teamPage,
  ...phone,
  ...phoneChat,
  ...noReply,
  ...pending,
  ...desk,
  ...sentFrom,
  ...projectBudget,
  ...dnd,
  ...files,
  ...artifacts,
  ...guide,
  ...pet,
  ...phoneCompose,
  ...phoneShell,
  ...phoneHalf,
  ...chatUx,
  ...chatMore,
  ...r9,
  ...r10,
  ...r12ui,
  ...r13ui,
  ...r14review,
  ...r14ui,
  ...r15far,
  ...r21fn,
  ...r23ui,
  ...r24words,
  ...r25words,
  ...riskWords,
  ...wizard,
  ...wizardWords,
  ...r24pal,
  ...pluralOne,
  ...r11ui,
  ...flow,
  ...point,
  ...markup,
  ...check,
  ...appUx,
  ...deskReview,
  ...devices,
  ...myAgents,
  ...crews,
  ...crewCanvas,
  ...workflows,
  ...workflowCard,
  ...markupCard,
  ...crewTalk,
  ...account,
  ...agentRules,
  ...rail,
  ...connect,
  ...minions,
  ...taskDrag,
  ...crewChip,
  ...modelPick,
  ...r15misc,
  ...r21,
};
