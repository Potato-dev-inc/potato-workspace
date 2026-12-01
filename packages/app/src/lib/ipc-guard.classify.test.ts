// @vitest-environment jsdom
// Every command the desktop registers, against the read/write classifier. A write held in the read queue (or joined to an
// identical one) loses what the person asked for; a read counted as a write skips the limit (R22-7: two reads, 28 waiting calls).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRIEF_CACHE_MS, guardInvoke, isWrite, MAX_INFLIGHT, PANE_OPEN_READS, resetIpcGuard, SHARED_READS } from './ipc-guard';
import { READS } from './ipc-reads';

afterEach(() => resetIpcGuard());

const lib = readFileSync('src-tauri/src/lib.rs', 'utf8');
const list = lib.slice(lib.indexOf('generate_handler!['));
const commands = new Set(
  list
    .slice(list.indexOf('[') + 1, list.indexOf(']))'))
    .replace(/\/\/.*$/gm, '')
    .replace(/#\[[^\]]*\]/g, '')
    .split(',')
    .map((x) => x.trim().split('::').pop()!)
    .filter(Boolean),
);
const words = (s: string) => s.split(' ');

describe('ipc guard: command names', () => {
  it('only lists reads the desktop really registers', () => {
    expect(commands.size).toBeGreaterThan(800);
    expect([...READS].filter((c) => !commands.has(c))).toEqual([]);
  });

  it('knows every shared, kept and chat-open read as a read', () => {
    expect([...SHARED_READS, ...Object.keys(BRIEF_CACHE_MS), ...PANE_OPEN_READS].filter(isWrite)).toEqual([]);
  });

  it('treats the reads that piled up in the live burst as reads', () => {
    const seen =
      'get_app_install_info pane_run_info pane_git_branch pane_worktree agent_login_states collision_list chat_import_state team_state ssh_hosts project_git_state canary_status acp_addon_status agent_lane_get project_recent get_project_path_cmd workflows_list workflows_hidden_count';
    expect(words(seen).filter(isWrite)).toEqual([]);
  });

  it('never treats a command that changes something as a read', () => {
    const mutators =
      'exit_app interrupt_pane new_pane log_ui_error account_sign_in account_sign_out_here accounts_sign_out agent_sign_out acp_back_to_chat acp_chat_take_back acp_reopen_closed agent_wizard_acp_finish agent_wizard_finish agents_definition_purge agents_definitions_purge_all agents_import_definition agents_extra_dir askbar_ask budget_adjust capture_opencode_key_profile collision_ignore companion_archive companion_sleep companion_wake devices_disconnect devices_join devices_files_copy disable_opentunnel enable_opentunnel end_desk_away forget_opentunnel_address live_room_pause mcp_reconnect mission_pause mode_switch_preview night_throw_away notify_snooze one_brain_forget one_brain_remember project_forget project_git_init project_budget_raise rotate_opencode_key secret_use_found space_leave space_join space_react space_forget space_block space_presence stall_nudge stall_respawn standby_helper_detach switch_agent_model take_pending_join_link take_individual_fallback task_hand_over task_sidebar_place task_sidebar_reorder team_leave team_join team_pull team_queue team_task_done team_relay_deploy telegram_forget telegram_set_options uninstall_global_npm_mcp_configs uninstall_npm_mcp_configs launch_uninstall switch_overlay_done sync_public_settings point_take_draft resize_pane reclaim_pane_size tools_repair get_mcp_status usage_snapshot device_names some_new_command';
    expect(words(mutators).filter((c) => !isWrite(c))).toEqual([]);
    const verbs = /_(send|write|start|stop|kill|cancel|set|save|delete|remove|create|add|approve|revoke|install|update|reset|clear|dismiss|apply)$/;
    expect([...commands].filter((c) => verbs.test(c) && !isWrite(c))).toEqual([]);
  });

  it('reads a far route by its method, and a far keystroke keeps the kept answers', async () => {
    const hang = (args: unknown) => String((args as { path?: string } | undefined)?.path ?? '').startsWith('/hang');
    const inner = vi.fn((_cmd: string, args?: unknown) => (hang(args) ? new Promise<unknown>(() => {}) : Promise.resolve('v')));
    const call = guardInvoke(inner);
    await call('canary_status');
    await call('devices_request', { node: 'n', method: 'POST', path: '/pclink/call/write_pane_input', body: {} });
    await call('canary_status');
    expect(inner.mock.calls.filter((c) => c[0] === 'canary_status')).toHaveLength(1);
    for (let i = 0; i < MAX_INFLIGHT; i++) void call('devices_request', { node: 'n', method: 'GET', path: `/hang/${i}` });
    const before = inner.mock.calls.length;
    for (const method of ['POST', 'DELETE']) void call('devices_request', { node: 'n', method, path: '/pclink/sessions/s/interrupt' });
    void call('devices_request', { node: 'n', method: 'GET', path: '/pclink/sessions' });
    expect(inner.mock.calls.length - before).toBe(2);
  });

  it('keeps a fast burst of chat switches under 30 waiting calls', async () => {
    vi.useFakeTimers();
    let pending = 0;
    let peak = 0;
    // The live run: a switch every few ms, answers about 14 switches later, one chat open now and then.
    const call = guardInvoke(
      () =>
        new Promise((r) => {
          peak = Math.max(peak, ++pending);
          setTimeout(() => (pending--, r(1)), 60);
        }),
    );
    const all: Promise<unknown>[] = [];
    for (let n = 0; n < 180; n++) {
      all.push(call('get_app_install_info'), call('pane_run_info', { paneId: `p${n}` }));
      if (n % 5 === 0) all.push(call('session_chat_open', { paneId: `p${n}` }));
      await vi.advanceTimersByTimeAsync(4);
    }
    await vi.runAllTimersAsync();
    await Promise.all(all);
    vi.useRealTimers();
    expect(peak).toBeLessThan(30);
  });
});
