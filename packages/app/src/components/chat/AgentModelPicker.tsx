// One pill, "<Agent> · <Model> · <Effort>", that opens a card: the agents on the left, the models of the one looked at
// in the middle (with a search box), the current agent's reasoning on the right. It only reports picks: the caller
// changes the setting, or opens a chat with another agent. Another agent's reasoning choices are unknown before its
// chat starts, so the right column belongs to the current agent only.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Popover } from '../common/Floating';
import { AgentLogo } from '../common/AgentLogo';
import { liveModelLabel, modelName } from '../common/ModelPicker';
import { Check, filterChoices, type ChipChoice } from './ChipMenu';
import { chatCapable, type AcpChatApi, type AcpLaneAgent } from '../../lib/acpChat';
import { listingFromBody } from '../../lib/agentRegistry';
import { useHost } from '../../lib/host/context';
import { localHost } from '../../lib/host/local';
import { optionsFromWire, tauriModelOptionsApi, useModelOptions, type ModelOptionsApi } from '../../lib/modelOptions';
import { formatKey, isMacPlatform } from '../../lib/shortcuts';
import { useT } from '../../i18n';
import '../../styles/chat-input-card.css';
import '../../styles/agent-model-picker.css';

export interface PickerSetting {
  value: string;
  choices: readonly ChipChoice[];
  onPick: (value: string) => void;
}

export interface OtherAgents {
  /** Where the list of agents that can chat comes from. Without `laneGet` no other agent is listed. */
  lanes: Partial<Pick<AcpChatApi, 'laneGet'>>;
  /** A model of another agent was picked; '' is that agent's default. */
  onPick: (agentId: string, model: string) => void;
  /** Why other agents cannot be picked now: their rows are off and the footer says this. */
  off?: string | null;
}

export interface AgentModelPickerProps {
  agent: { id: string; label: string };
  model: PickerSetting;
  effort?: PickerSetting;
  other?: OtherAgents;
  disabled?: boolean;
  /** Added to the pill's hover text (why it is off). */
  hint?: string | null;
}

const nameOf = (s: PickerSetting) => s.choices.find((c) => c.value === s.value)?.name ?? s.value;

export function AgentModelPicker({ agent, model, effort, other, disabled = false, hint }: AgentModelPickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const text = [agent.label, nameOf(model), effort && nameOf(effort)].filter(Boolean).join(' · ');
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) button.current?.focus();
  };
  return (
    <div className="ck-menu-rel" data-chip-id="model" data-chip-kind="picker" data-value={model.value} data-effort={effort?.value} data-disabled={disabled || undefined}>
      <button
        ref={button}
        type="button"
        className="ck-pill amp-pill"
        aria-label={t('modelPick.pill', { text })}
        title={hint ? `${text} - ${hint}` : text}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <AgentLogo id={agent.id} name={agent.label} decorative />
        <span className="amp-pill-text">{text}</span>
        <svg className="ck-pill-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open && !disabled && <PickerCard anchorRef={button} agent={agent} model={model} effort={effort} other={other} close={close} />}
    </div>
  );
}

/** The agents besides this one that can start a chat here: listed for a chat, add-on present, program installed. */
function useOtherAgents(lanes: OtherAgents['lanes'] | undefined, currentId: string): AcpLaneAgent[] {
  const host = useHost();
  const [list, setList] = useState<AcpLaneAgent[]>([]);
  useEffect(() => {
    if (!lanes?.laneGet) return undefined;
    let live = true;
    Promise.all([lanes.laneGet(), host.invoke<unknown>('agents_list')])
      .then(([view, body]) => {
        const installed = new Set(listingFromBody(body)?.agents.filter((a) => a.installed).map((a) => a.id.toLowerCase()));
        if (live) setList(chatCapable(view).filter((a) => a.addon_installed !== false && installed.has(a.id.toLowerCase())));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [lanes, host]);
  return list.filter((a) => a.id.toLowerCase() !== currentId.toLowerCase());
}

function PickerCard({ anchorRef, agent, model, effort, other, close }: Pick<AgentModelPickerProps, 'agent' | 'model' | 'effort' | 'other'> & { anchorRef: RefObject<HTMLButtonElement | null>; close: (returnFocus: boolean) => void }) {
  const t = useT();
  const uid = useId();
  const host = useHost();
  const others = useOtherAgents(other?.lanes, agent.id);
  const [viewId, setViewId] = useState(agent.id);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(() => Math.max(0, model.choices.findIndex((c) => c.value === model.value)));
  const box = useRef<HTMLInputElement>(null);
  const viewed = others.find((a) => a.id === viewId);
  // Another PC's lists come from that PC, and this PC's saved list never stands in for them.
  const local = host === localHost;
  const modelApi = useMemo<ModelOptionsApi>(() => (local ? tauriModelOptionsApi : { get: async (agentId) => optionsFromWire(await host.invoke('agent_model_options', { agentId })) }), [host, local]);
  const list = useModelOptions(viewed?.id ?? null, modelApi, local);

  let all: readonly ChipChoice[] = model.choices;
  if (viewed) {
    const options = list.status === 'ready' ? list.options : null;
    const isDefault = options?.live?.find((m) => m.value === 'default');
    const rest: ChipChoice[] = options?.live
      ? options.live.filter((m) => m.value !== 'default').map((m) => ({ ...m, name: liveModelLabel(m.name) }))
      : (options?.models ?? []).map((m) => ({ value: m, name: modelName(m) }));
    all = [{ value: '', name: isDefault ? liveModelLabel(isDefault.name) : t('state.model.default'), description: isDefault?.description }, ...rest];
  }
  const rows = filterChoices(all, query);
  const at = Math.min(active, rows.length - 1);
  const off = viewed ? (other?.off ?? null) : null;

  // Twice: the card is measured while still hidden, and a hidden box cannot take the focus.
  useEffect(() => {
    box.current?.focus();
    const frame = requestAnimationFrame(() => box.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    document.getElementById(`${uid}-opt-${at}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [uid, at]);

  const pick = (choice: ChipChoice | undefined) => {
    if (!choice || off) return;
    close(true);
    if (viewed) other?.onPick(viewed.id, choice.value);
    else if (choice.value !== model.value) model.onPick(choice.value);
  };
  const look = (id: string) => {
    setViewId(id);
    setQuery('');
    setActive(id === agent.id ? Math.max(0, model.choices.findIndex((c) => c.value === model.value)) : 0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[1-4]$/.test(e.key)) {
      // The pane behind has its own Ctrl+1: while this card is open the key is the card's.
      e.preventDefault();
      e.stopPropagation();
      pick(rows[Number(e.key) - 1]);
    } else if (e.key === 'Escape') {
      // The composer's own Esc (stop the agent) must not hear this one.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pick(rows[at]);
    }
  };

  return (
    <Popover anchorRef={anchorRef} onClose={() => close(false)} align="start" prefer="up" className="amp-pop" label={t('modelPick.title')} testId="model-picker">
      <div className="amp" tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="amp-cols">
          <div className="amp-rail" role="group" aria-label={t('modelPick.agents')}>
            {[agent, ...others].map((a) => (
              <button key={a.id} type="button" className="amp-agent" data-agent={a.id} aria-pressed={a.id === (viewed?.id ?? agent.id)} onClick={() => look(a.id)}>
                <AgentLogo id={a.id} name={a.label} size={16} decorative />
                <span>{a.label}</span>
              </button>
            ))}
          </div>
          <div className="amp-models">
            <input
              ref={box}
              className="ck-pop-search"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              spellCheck={false}
              autoComplete="off"
              placeholder={t('state.model.search')}
              aria-label={t('state.model.search')}
              aria-controls={`${uid}-list`}
              aria-activedescendant={rows.length ? `${uid}-opt-${at}` : undefined}
              aria-describedby={`${uid}-foot`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
            />
            <div id={`${uid}-list`} className="amp-list" role="listbox" aria-label={t('pane.chipModel')}>
              {rows.map((choice, i) => (
                <div
                  key={choice.value}
                  id={`${uid}-opt-${i}`}
                  role="option"
                  aria-selected={!viewed && choice.value === model.value}
                  aria-disabled={off ? true : undefined}
                  aria-keyshortcuts={i < 4 && !off ? `Control+${i + 1}` : undefined}
                  className={i === at ? 'ck-opt ck-opt--active' : 'ck-opt'}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(choice)}
                >
                  <span className="ck-opt-text">
                    {choice.name}
                    {choice.description && <small>{choice.description}</small>}
                  </span>
                  {/* Drawn by CSS, so the row's text stays the model's name. */}
                  {i < 4 && !off && <kbd className="amp-key" data-key={formatKey(`Mod+${i + 1}`, isMacPlatform())} aria-hidden="true" />}
                  <span className="ck-opt-check">
                    <Check />
                  </span>
                </div>
              ))}
            </div>
            {viewed && list.status !== 'ready' && (
              <p className="ck-pop-empty" role="status">
                {t(list.status === 'loading' ? 'state.model.loading' : 'state.model.failed')}
              </p>
            )}
            {rows.length === 0 && <p className="ck-pop-empty">{t('pane.noModelsMatch')}</p>}
          </div>
          {(effort || viewed) && (
            <fieldset className="amp-effort">
              <legend>{t('modelPick.reasoning')}</legend>
              {viewed ? (
                <p className="ck-pop-empty">{t('modelPick.later')}</p>
              ) : (
                effort?.choices.map((c) => (
                  <label key={c.value} className="amp-level" title={c.description ?? undefined}>
                    <input type="radio" name={`${uid}-effort`} value={c.value} checked={c.value === effort.value} onChange={() => effort.onPick(c.value)} />
                    <span>{c.name}</span>
                  </label>
                ))
              )}
            </fieldset>
          )}
        </div>
        <p id={`${uid}-foot`} className="amp-foot" aria-live="polite">
          {off ?? (viewed ? t('modelPick.linked', { name: viewed.label }) : t('modelPick.instant'))}
        </p>
      </div>
    </Popover>
  );
}
