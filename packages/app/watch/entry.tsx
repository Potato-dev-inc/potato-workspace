// The watch page: the desktop app's own chat view (SessionChatView), read-only, fed by one poll loop.
// CSS first: the import order is the cascade order (the app's own order: Tailwind, theme tokens, cockpit, then each component's sheet).
import '../src/styles/tailwind.css';
import '../src/styles/theme.css';
import '../src/styles/dot-spinner.css';
import '../src/styles/cockpit.css';
import '../src/styles/scrollbars.css';
import '../src/styles/pane-chrome.css';
import '../src/styles/pane-activity.css';
import '../src/styles/inbox-card.css';
import './watch.css';
import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { getLanguage, setLanguagePref, t, useT } from '../src/i18n';
import { SessionChatView } from '../src/components/chat/SessionChatView';
import { setChatViewDefault } from '../src/components/chat/chatViewMode';
import { DotSpinner } from '../src/components/cockpit/DotSpinner';
import { groupTurns } from '../src/lib/sessionChatModel';
import { useWatch, type PaneStatus } from './feed';
import { useWords } from './strings';

const PANE_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// /watch/<pane>: the pane is the second part of the path. The link format is a placeholder: the app has no pane link yet.
const pane = location.pathname.split('/')[2] ?? '';
const linkOk = PANE_RE.test(pane);
const href = linkOk ? `potato-workspace://pane/${pane}` : null;

// Light or dark follows the system, through the app's own theme tokens (data-theme on the root, as the app sets it).
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
applyTheme();
dark.addEventListener('change', applyTheme);

// The first English or Chinese entry in the browser's language list picks the app's own language (any Chinese is Traditional here).
const first = (navigator.languages?.length ? navigator.languages : [navigator.language]).find((l) => /^(en|zh)/i.test(l ?? '')) ?? 'en';
setLanguagePref(/^zh/i.test(first) ? 'zh-TW' : 'en', false);

// A person reading along wants the thinking, the tool calls with their input and output, and the diffs: Verbose shows them.
// A mode the reader picks from the View menu is kept for this pane and wins over this.
setChatViewDefault('verbose');

const DOT: Record<PaneStatus, 'running' | 'waiting_input' | 'idle' | 'exited'> = { working: 'running', waiting: 'waiting_input', idle: 'idle', done: 'exited' };

function statusWord(s: PaneStatus): string {
  return s === 'working' ? t('state.working') : s === 'waiting' ? t('state.needsYou') : s === 'done' ? t('inbox.chipDone') : t('state.idle');
}

/** The one way into the app, as a plain link. It only opens the app; nothing here answers the helper. */
function OpenLink({ className }: { className?: string }) {
  const w = useWords();
  return href ? <a className={className ?? 'ck-link'} href={href}>{w.open}</a> : null;
}

/** What waits on the person, in the app's own question-card look: no option buttons, one link to answer there. */
function WaitingCard({ titles }: { titles: string[] }) {
  const w = useWords();
  return (
    <div className="ck-dock">
      <div className="ib-dock" role="group" aria-label={w.answerHere}>
        <section className="ib-card" role="group" data-ib-card="" data-kind="question" data-testid="watch-waiting">
          <span className="ib-glyph" aria-hidden="true"><DotSpinner status="waiting_input" /></span>
          <div className="ib-main"><span className="ib-title">{w.answerHere}</span></div>
          <div className="ib-aside"><span className="ib-chip" data-chip="question">{t('inbox.chipQuestion')}</span></div>
          <div className="ib-body">
            {titles.map((title, i) => <p key={i} data-role="prompt-text">{title}</p>)}
          </div>
          {href && <div className="ib-actions"><OpenLink className="ck-link ib-open" /></div>}
        </section>
      </div>
    </div>
  );
}

function Watch() {
  const w = useWords();
  useT(); // the app's words redraw with the language
  const view = useWatch(pane);
  const grouped = useMemo(() => groupTurns(view.items), [view.items]);
  const status: PaneStatus = view.pane?.status ?? 'idle';
  const waiting = view.permissions.length > 0;
  const name = view.pane?.title || view.pane?.id || pane || w.helper;
  document.title = `${name} · ${w.page}`;
  return (
    <div className="cockpit watch" data-theme-ready="">
      <div className="ck-pane">
        <header className="ck-pane-head" data-testid="watch-head">
          <div className="ck-pane-id">
            <span className="ck-title ck-title--sm" data-testid="watch-name">{name}</span>
            {view.pane?.agentType && <span className="ck-sub-inline" data-testid="watch-agent">{view.pane.agentType}</span>}
          </div>
          <span className="ck-head-gap" aria-hidden="true" />
          <div className="ck-pane-state" data-testid="watch-status" data-status={status}>
            <DotSpinner status={DOT[status]} />
            <span className="ck-pane-doing">{statusWord(status)}</span>
          </div>
          {!waiting && <OpenLink />}
        </header>
        {view.lost && <p className="watch-lost" role="status" data-testid="watch-lost">{w.lost}</p>}
        <div className="watch-chat">
          <SessionChatView
            state={view.state}
            reason={view.reason}
            waitingFor={view.waitingFor ?? (view.state === 'loading' ? w.loading : null)}
            source="acp"
            turns={grouped.turns}
            model={grouped.model ?? view.pane?.agentType ?? null}
            cliVersion={grouped.cliVersion}
            paneId={pane}
            readOnly
            dock={waiting ? <WaitingCard titles={view.permissions.map((p) => p.title)} /> : undefined}
          />
        </div>
      </div>
    </div>
  );
}

document.documentElement.lang = getLanguage();
createRoot(document.getElementById('root')!).render(<StrictMode><Watch /></StrictMode>);
