//! Catalog entries: Agent runs, workers, ownership and sessions.

use super::super::schema::*;
use super::super::types::{ToolDefinition, ToolSafety};
use serde_json::json;

pub(super) fn tools() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "set_mode",
            description: "NOT a permission setting: it only chooses which tools this connection lists and can call (agent, shell, both or all), never what any agent may do. For an agent's permission mode use followup_task permission_mode. The default list shows the core tools of that mode; mode=all lists every tool except the aliases. Unlisted tools still work by name where the mode allows them.",
            input_schema: object_schema(json!({"mode":{"type":"string","enum":["agent","shell","both","all"]}}), vec!["mode"]),
            output_schema: Some(json!({"type":"object","properties":{"mode":{"type":"string","enum":["agent","shell","both","all"]},"tool_count":{"type":"integer","minimum":0}},"required":["mode","tool_count"]})),
            safety: ToolSafety::Mutating,
            visibility: visible_everywhere(),
            method: "POST",
            path: "/mcp/mode",
        },
        ToolDefinition {
            name: "quick_ask",
            description: "Ask a tiny one-shot question and get just the answer. Runs a fresh headless read-only worker (no checks, no shell, pane closed afterwards) on the first installed backend unless `backend` says otherwise. Returns {answer, receipt}; receipt.not_verified lists what was not verified. Still running after wait_ms (default 90s, max 120s): {status:\"running\", handle, hint:\"wait_agents\"}, then wait_agents(handle). For real work, checks or follow-ups use run_agent.",
            input_schema: object_schema(json!({"task":{"type":"string"},"project_path":{"type":"string"},"backend":agent_type_schema(),"model":{"type":"string"},"wait_ms":{"type":"integer","minimum":0,"maximum":120000,"default":90000},"read_only":{"type":"boolean","default":true,"description":"Defaults to true. Only pass false when the question needs the agent to write."},"idempotency_key":{"type":"string"}}), vec!["task"]),
            output_schema: Some(json!({"type":"object","properties":{"answer":{"type":["string","null"]},"receipt":receipt_schema(),"status":{"type":"string","enum":["running","needs_input"]},"handle":{"type":"string"},"hint":{"type":"string"},"prompt":{"type":["object","null"]}}})),
            safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/quick",
        },
        ToolDefinition {
            name: "run_agent",
            description: "Launch and wait: run_agent({agent_type:\"codex\", project_path:\"D:/repo\", task:\"...\", wait_ms:1800000}) returns the result when the turn ends in time, else a handle and watch_command. Called from a Potato chat agent wait_ms defaults to 0: end your turn, the app wakes you. Opens a visible pane: do not pass headless. Next: followup_task, or send_message to steer. After WAIT_TIMEOUT retry with the same idempotency_key. Clean up: close_agent, or review_worktree. Refusals carry context.try.",
            input_schema: object_schema(json!({"project_path":{"type":"string"},"task":{"type":"string","description":"What the agent should do. To keep an agent ready with no task, set up a standby (workspace_config)."},"name":{"type":"string"},"handle":{"type":"string"},"worker_id":{"type":"string"},"agent_run_id":{"type":"string"},"agent_type":agent_type_schema(),"headless":{"type":"boolean","default":false,"description":"Leave out so the person can watch. true runs it hidden, with no pane; it is listed in their Inbox."},"as":{"type":"string","enum":["minion","spin_off"],"description":"minion (default): you get its result; the person only watches. spin_off: the person's own chat, which they answer, drive and close (answer_prompt, followup_task and close_agent are refused); it writes back with message_parent, you leave notes with send_message. The reply says which ran and why (as_used, as_note)."},"background":{"type":"boolean","default":false},"wait_ms":{"type":"integer","minimum":0,"maximum":3600000,"default":120000,"description":"How long this call waits for the turn to end."},"detail":{"type":"string","enum":["brief","full"],"description":"brief: no nulls; result cut at max_result_chars (12000). full (default): the whole answer."},"read_only":{"type":"boolean","default":false,"description":"No edits, no commands; READ_ONLY_UNSUPPORTED where the agent cannot."},"placement":{"type":"string","enum":["auto","grid","window"],"default":"window","description":"Advanced: window = own pop-out, grid/auto = main window grid."},"lane":{"type":"string","enum":["auto","acp","terminal"],"description":"Advanced: a hint; read_only and isolation pick the lane. Swaps show in adjusted, the lane in lane_used."},"strict":{"type":"boolean","default":false,"description":"Advanced: refuse (with try) instead of swapping the lane."},"isolation":{"type":"string","enum":["none","worktree"],"default":"none","description":"worktree: own git worktree on branch pm/<handle>, for review_worktree. Needs a git repo with a commit; not with pane_id or worker_id."},"keep_pane":{"type":"boolean","default":false,"description":"true: the pane stays until close_agent. false, said out loud: it closes when the run is done, unless the person set Keep started agents open when they finish. Left out: that setting decides. The reply says which (pane_policy, pane_note)."},"timeout_ms":{"type":"integer","minimum":1,"maximum":86400000,"default":900000},"idempotency_key":{"type":"string"},"shell":{"type":"string","enum":["bash","powershell","cmd"],"description":"Advanced: shell the printed watch_command targets."},"structured_result":{"type":"boolean","default":true,"description":"Advanced: ignored."},"acceptance_criteria":{"type":"array","items":{"type":"string","minLength":1},"description":"Advanced: guidance only, not machine-checked; use checks."},"checks":{"type":"array","maxItems":20,"description":"Run at completion; a failing one fails the run (ACCEPTANCE_FAILED). command_exits runs argv, no shell, in project_path; paths are relative to it.","items":{"type":"object","properties":{"type":{"type":"string","enum":["file_exists","file_contains","file_absent","result_contains","command_exits"]},"path":{"type":"string","minLength":1,"description":"For file_* checks."},"text":{"type":"string","minLength":1},"command":{"type":"array","items":{"type":"string"},"minItems":1,"description":"argv, e.g. [\"pytest\",\"-q\"]."},"expect_exit":{"type":"integer","description":"Default 0."},"timeout_ms":{"type":"integer","minimum":1,"maximum":600000,"description":"Default 120000."}},"required":["type"]}},"pane_id":{"type":"string"},"allow_broad":{"type":"boolean","default":false},"trust_workspace":{"type":"boolean","default":false,"description":"Advanced: headless cursor_agent only: --trust for a folder the user named."},"allow_shell":{"type":"boolean","default":false,"description":"Advanced: headless cursor_agent only, not read_only: --force so shell commands run; pair with checks."},"allowed_commands":{"type":"array","maxItems":10,"items":{"type":"string","minLength":1},"description":"Advanced: visible cursor_agent only: program names or argv patterns answered allow-once."},"auto_approve":{"type":"string","enum":["ask","reads"],"default":"ask","description":"reads: the app allows read, search and fetch questions once each for this run (chats only; listed in auto_approved). Edits and commands still wait for a person."},"context_policy":{"type":"string","enum":["fresh","packet","parent_summary","resume","selected_history"]},"context_mode":{"type":"string","enum":["fresh","packet","parent_summary","resume","selected_history"],"description":"Advanced: alias for context_policy."},"model":{"type":"string","description":"The result shows the one that ran. An unknown name is refused with the closest names (UNKNOWN_MODEL)."},"helper":{"type":"string","description":"Standby to take, by name (list_agents). With no model named, a ready one of the agent_type is taken anyway."},"reasoning":{"type":"string","description":"Reasoning effort (low, medium, high) where supported."},"permission_mode":{"type":"string","description":"Mode id from permission_mode.offered (Claude: default, acceptEdits, plan, auto, bypassPermissions). Chat agents only. Looser than the person's default: CONSENT_PENDING until they say yes, nothing sent. yolo (any chat agent; no asking before commands and edits): the person gets a card, the task runs in the normal mode meanwhile."},"role":{"type":"string"},"scope":{"type":"string"},"selected_history":{"type":"array","items":{"type":"string"}},"account":{"type":"string","description":"Advanced: account id (Settings > Agents > Accounts)."},"locks":{"type":"array","items":{"type":"string","minLength":1},"description":"Advanced: locks (type:name) held for the run; RESOURCE_LOCKED if taken."},"budget_turns":{"type":"integer","minimum":1,"maximum":10000,"description":"Advanced: pause a NEW run after this many turns (followup then fails with BUDGET_EXHAUSTED)."},"budget_minutes":{"type":"integer","minimum":1,"maximum":10080,"description":"Advanced: the same, in wall-clock minutes."},"budget_parent":{"type":"string","description":"Advanced: filled in for you under a budget; leave out."},"until_checks_pass":{"type":"boolean","default":false,"description":"Advanced: mission mode (Settings > Labs, else MISSIONS_OFF); needs command_exits checks, a budget and a visible pane."},"backup_agents":{"type":"array","maxItems":4,"items":{"type":"string","minLength":1},"description":"Advanced: who takes a stuck mission (agent_type or agent_type@account)."}}), vec!["task"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/run",
        },
        ToolDefinition {
            name: "wait_agents",
            description: "Wait for run handles until one reaches a state in until (default completed, failed, cancelled, needs_input). A completed turn keeps waiting while the adapter reports background work (wait_for_background=false: turn only). One call blocks at most 60 s, then returns still_running with next_action: do not poll, answer the person and wait to be woken. Omits result when unchanged since after_cursor. On bridge_unreachable, retry, then read agent_transcript before saying there was no reply.",
            input_schema: object_schema(json!({"detail":{"type":"string","enum":["brief","full"]},"project_path":{"type":"string"},"handles":{"type":"array","minItems":1,"items":{"type":"string","minLength":1}},"after_cursor":{"type":"integer","minimum":0},"after_revisions":{"type":"object","additionalProperties":{"type":"integer","minimum":0}},"until":{"type":"array","items":{"type":"string","enum":["queued","starting","running","waiting_input","needs_input","cancelling","completed","failed","cancelled"]}},"wake_on_progress":{"type":"boolean","default":false,"description":"Wake on any progress revision, not only a state in until."},"timeout_ms":{"type":"integer","minimum":0,"maximum":3600000,"default":120000,"description":"How long to wait, up to one hour; served in short slices."},"mode":{"type":"string","enum":["any","all"],"default":"any"},"wait_for_background":{"type":"boolean","default":true,"description":"Default true: a completed turn does not count as a hit while the adapter reports background tasks still running. false restores the old turn-only behaviour."},"confirm_prompt_ms":{"type":"integer","minimum":0,"maximum":60000,"default":0,"description":"0 (default): one waiting_input reading counts as a hit. More than 0: waiting_input counts only if the same prompt_id is still open after this many milliseconds, so a transient prompt cannot be reported as a block."},"shell":{"type":"string","enum":["bash","powershell","cmd"],"description":"Shell that will run watch_command (default: valid in both PowerShell and Git Bash)."}}), vec!["handles"]),
            output_schema: Some(json!({"type":"object","properties":{"agents":{"type":"array","items":agent_run_schema()},"reason":{"type":"string"},"mode":{"type":"string","enum":["any","all"]}},"required":["agents","reason","mode"]})), safety: ToolSafety::ReadOnly,
            visibility: visible_everywhere(), method: "POST", path: "/agents/wait",
        },
        ToolDefinition {
            name: "send_message",
            description: "Deliver a correction or steering message to the current turn. Returns a receipt with state accepted|queued|processed|deferred|unsupported|expired|rejected. accepted means the native session took the message; processed is set when the next assistant reply is recorded. Steering a finished turn returns rejected and suggests followup_task. Never injects arbitrary text into a busy TUI. delivery=live_or_queue (default).",
            input_schema: object_schema(json!({"handle":{"type":"string"},"message":{"type":"string","minLength":1},"task":{"type":"string","minLength":1},"delivery":{"type":"string","enum":["live_or_queue","live","queue"],"default":"live_or_queue"},"idempotency_key":{"type":"string"},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(json!({"type":"object","properties":{"message_id":{"type":"string"},"idempotency_key":{"type":"string"},"disposition":{"type":"string","enum":["accepted","accepted_via_restart","queued","processed","deferred","unsupported","expired","rejected"]},"state":{"type":"string","enum":["accepted","accepted_via_restart","queued","processed","deferred","unsupported","expired","rejected"]},"handle":{"type":"string"},"turn_id":{"type":"string"},"result":{"type":["string","null"]},"suggestion":{"type":"string"},"next_cursor":{"type":"integer"},"last_steer":{"type":"object","properties":{"message_id":{"type":"string"},"state":{"type":"string"},"turn_id":{"type":"string"}}}},"required":["message_id","disposition"]})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/send",
        },
        ToolDefinition {
            name: "followup_task",
            description: "Give the same worker a new task as the next turn, on the same handle. Waits like run_agent (wait_ms default 120000); if still running, wait_agents recovers the answer. permission_mode, with or without a task, changes its permission mode: the same or a stricter one applies at once; a looser one waits for the person to tap Allow (CONSENT_PENDING) and no agent can approve it.",
            input_schema: object_schema(json!({"detail":{"type":"string","enum":["brief","full"]},"handle":{"type":"string"},"task":{"type":"string","minLength":1},"project_path":{"type":"string"},"idempotency_key":{"type":"string"},"context_policy":{"type":"string","enum":["fresh","packet","parent_summary","resume","selected_history"]},"context_mode":{"type":"string","enum":["fresh","packet","parent_summary","resume","selected_history"],"description":"Advanced: alias for context_policy."},"selected_history":{"type":"array","items":{"type":"string"}},"structured_result":{"type":"boolean","default":true,"description":"Advanced: ignored."},"acceptance_criteria":{"type":"array","items":{"type":"string","minLength":1},"description":"Advanced: guidance only, not machine-checked; use checks."},"checks":{"type":"array","maxItems":20,"description":"Run at completion; a failing one fails the run (ACCEPTANCE_FAILED). command_exits runs argv, no shell, in project_path; paths are relative to it.","items":{"type":"object","properties":{"type":{"type":"string","enum":["file_exists","file_contains","file_absent","result_contains","command_exits"]},"path":{"type":"string","minLength":1,"description":"For file_* checks."},"text":{"type":"string","minLength":1},"command":{"type":"array","items":{"type":"string"},"minItems":1,"description":"argv, e.g. [\"pytest\",\"-q\"]."},"expect_exit":{"type":"integer","description":"Default 0."},"timeout_ms":{"type":"integer","minimum":1,"maximum":600000,"description":"Default 120000."}},"required":["type"]}},"wait_ms":{"type":"integer","minimum":0,"maximum":3600000,"default":120000,"description":"How long this call waits for the turn to end."},"background":{"type":"boolean","default":false},"locks":{"type":"array","items":{"type":"string","minLength":1},"description":"Advanced: locks (type:name) held for the run; RESOURCE_LOCKED if taken."},"model":{"type":"string"},"reasoning":{"type":"string"},"permission_mode":{"type":"string","description":"A mode id from permission_mode.offered on inspect_agent or a run result, or yolo (any chat agent; always a card for the person, permission_change_pending until Allow). Chat agents only. This is not set_mode."},"shell":{"type":"string","enum":["bash","powershell","cmd"],"description":"Advanced: shell the printed watch_command targets."}}), vec!["handle"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/followup",
        },
        ToolDefinition {
            name: "send_agent",
            description: "Alias of followup_task (same route, same behaviour: starts the next turn; it does NOT steer the current turn, that is send_message). Unlisted by default; prefer followup_task.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"task":{"type":"string","minLength":1},"message":{"type":"string","minLength":1},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/followup",
        },
        ToolDefinition {
            name: "answer_prompt",
            description: "Answer the approval prompt blocking a worker. Pass handle or pane_id; get prompt_id from wait_agents or inspect_agent. Refusals (stale prompt_id, foreign owner, broad choice without allow_broad) happen before any key is sent. answer.applied=true means the key was delivered; answer.warning means only bookkeeping failed, so do not answer again. Repeating an applied answer returns answer.already_applied=true and presses nothing.",
            input_schema: json!({
                "type":"object",
                "properties":{
                    "handle":{"type":"string"},
                    "pane_id":{"type":"string"},
                    "project_path":{"type":"string"},
                    "prompt_id":{"type":"string"},
                    "choice":{"type":"string"},
                    "allow_broad":{"type":"boolean","default":false}
                },
                "required":["prompt_id","choice"],
                "anyOf":[{"required":["handle"]},{"required":["pane_id"]}]
            }),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/answer",
        },
        ToolDefinition {
            name: "cancel_agent",
            description: "Alias of interrupt_agent (same route, same behaviour). Unlisted by default; prefer interrupt_agent. Stops the current turn and keeps the worker handle.",
            input_schema: object_schema(json!({"handle":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/cancel",
        },
        ToolDefinition {
            name: "interrupt_agent",
            description: "Stop the current turn without disposing the worker. The handle stays valid for followup_task. Resolves the worker by handle even when project_path is omitted.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/cancel",
        },
        ToolDefinition {
            name: "list_agents",
            description: "List workers you can adopt: managed runs and live panes. Pass worker_id to run_agent to adopt one; it is also the handle for the other tools (and the pane when pane_id is left out). Rows show backend, workspace, status, model, effort, permission_mode, grant_required. Also agent_type_ids and standbys (run_agent takes a matching one by itself, or by name with helper). detail=full adds what each agent type supports. Alias: list_workers.",
            input_schema: object_schema(json!({"project_path":{"type":"string"},"mine_only":{"type":"boolean","default":false,"description":"Only runs and panes this connection controls."},"active_only":{"type":"boolean","default":false,"description":"Hide runs that have ended."},"ended_within_ms":{"type":"integer","minimum":0,"description":"Hide runs that ended longer ago than this."},"detail":{"type":"string","enum":["brief","full"],"default":"brief","description":"full adds agent_types (lanes, read_only, accounts, run_mode, caps per type), offered permission modes and how to set up standbys."}}), vec![]),
            output_schema: Some(json!({"type":"object","properties":{"workers":{"type":"array","items":{"type":"object","properties":{"worker_id":{"type":"string"},"handle":{"type":"string"},"pane_id":{"type":["string","null"]},"backend":{"type":"string"},"workspace":{"type":"string"},"status":{"type":"string"},"model":{"type":["string","null"]},"effort":{"type":["string","null"]},"permission_mode":permission_mode_schema(),"permission_change_pending":{"type":"boolean"},"owned":{"type":"boolean"},"grant_required":{"type":"boolean"},"read_only_supported":{"type":"boolean"},"adoptable":{"type":"boolean"},"started_as":{"type":"string","enum":["minion","spin_off"],"description":"Present for an agent another agent started."}}}},"agent_type_ids":{"type":"array","items":{"type":"string"},"description":"The ids agent_type takes."},"more":{"type":"string"},"terminal_note":{"type":"string"},"agent_types":{"type":"array","description":"With detail=full. What each dispatchable agent type supports: headless_supported (it has a headless mode), headless_verified (a custom agent whose headless definition the wizard tested; false for built-ins, which keep their own headless support) and run_mode (visible | one_task, the person's Settings > Agents choice that run_agent uses when headless is not passed).","items":{"type":"object","properties":{"id":{"type":"string"},"headless_supported":{"type":"boolean"},"headless_verified":{"type":"boolean"},"run_mode":{"type":"string","enum":["visible","one_task"]},"read_only_supported":{"type":"boolean"},"caps":{"type":"object","description":"The chips Add an agent shows for this agent: level (l0 to l5) and chat, resume, shows_steps, edits_files, asks_before_edit, asks_before_shell, model_pick, stop, images, usage, read_only as yes, no or unknown. Unknown means nothing was seen yet; read_only is yes only when the agent's own setup says how."}}}},"standbys":{"type":"array","description":"Standbys the person made, ready to take a task: name, agent, model, state (ready, busy, starting, asleep, problem), used_by, project.","items":{"type":"object","properties":{"name":{"type":"string"},"agent":{"type":"string"},"model":{"type":["string","null"]},"state":{"type":"string"},"used_by":{"type":["string","null"]},"project":{"type":"string"},"use":{"type":"string"}}}}},"required":["workers"]})),
            safety: ToolSafety::ReadOnly, visibility: visible_everywhere(), method: "GET", path: "/agents",
        },
        ToolDefinition {
            name: "list_workers",
            description: "Alias of list_agents (same route, same behaviour). Unlisted by default; prefer list_agents.",
            input_schema: object_schema(json!({"project_path":{"type":"string"},"mine_only":{"type":"boolean","default":false},"active_only":{"type":"boolean","default":false},"ended_within_ms":{"type":"integer","minimum":0},"detail":{"type":"string","enum":["brief","full"],"default":"brief"}}), vec![]),
            output_schema: Some(json!({"type":"object","properties":{"workers":{"type":"array"}},"required":["workers"]})),
            safety: ToolSafety::ReadOnly, visibility: visible_everywhere(), method: "GET", path: "/agents",
        },
        ToolDefinition {
            name: "inspect_agent",
            description: "Inspect a worker: status, current task, context_policy, requested vs resolved model, capabilities, and turn ids. Pass the handle from run_agent, not a pane id.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::ReadOnly,
            visibility: visible_everywhere(), method: "GET", path: "/agents/{handle}",
        },
        ToolDefinition {
            name: "agent_transcript",
            description: "Read typed transcript events for a worker (user task/steering, assistant commentary and final response, tool activity, prompts, interruption, failure). Truncation never drops the stored turn result — use wait_agents or inspect_agent for that.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"project_path":{"type":"string"},"after":{"type":"integer","minimum":0},"operation_id":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::ReadOnly,
            visibility: visible_everywhere(), method: "GET", path: "/agents/{handle}/transcript",
        },
        ToolDefinition {
            name: "close_agent",
            description: "End a worker session: stops its current turn and releases your control. Returns a short confirmation; inspect_agent(handle) still has the full result.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(agent_run_schema()), safety: ToolSafety::Destructive,
            visibility: visible_everywhere(), method: "POST", path: "/agents/close",
        },
        ToolDefinition {
            name: "review_worktree",
            description: "Review the git worktree of a run started with run_agent(isolation=\"worktree\"). action=diff (default): changed files, +/- counts, capped patch (path narrows it). action=merge: --no-ff merge into the project's branch, then removes the worktree; refuses with ORIGIN_DIRTY_OVERLAP (uncommitted edits to the same files) or RUN_ACTIVE, and on MERGE_CONFLICT aborts and lists the files. action=discard: deletes the worktree and branch (unmerged work is lost). Only for handles this connection owns.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"action":{"type":"string","enum":["diff","merge","discard"],"default":"diff"},"path":{"type":"string","description":"diff only: narrow the patch to one file."},"project_path":{"type":"string"}}), vec!["handle"]),
            output_schema: None,
            safety: ToolSafety::Destructive,
            visibility: visible_everywhere(), method: "POST", path: "/worktrees/review",
        },
        ToolDefinition {
            name: "take_over",
            description: "Take temporary pane or worker control and return the rendered screen. Pass `handle` (run handle or a list_agents worker_id/pane id) or `pane_id`. A pane not created by this connection requires grant=true. Prefer run_agent(worker_id) to adopt. This does not transfer ownership; use transfer_agent for that.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"project_path":{"type":"string"},"pane_id":{"type":"string"},"grant":{"type":"boolean","default":false}}), vec![]),
            output_schema: Some(json!({"type":"object","properties":{"handle":{"type":"string"},"pane_id":{"type":"string"},"screen":{"type":"string"},"prompt":{},"control":{"type":"string","enum":["agent","shell"]}},"required":["handle","pane_id","screen","control"]})),
            safety: ToolSafety::Mutating, visibility: visible_everywhere(), method: "POST", path: "/agents/take-over",
        },
        ToolDefinition {
            name: "shell_exec",
            description: "Run a shell command in the selected project directory.",
            input_schema: object_schema(json!({"command":{"type":"string","minLength":1},"cwd":{"type":"string"},"pane_id":{"type":"string"},"timeout_ms":{"type":"integer","minimum":1}}), vec!["command"]),
            output_schema: Some(json!({"type":"object","properties":{"stdout":{"type":"string"},"stderr":{"type":"string"},"exit_code":{"type":"integer"}}})),
            safety: ToolSafety::Mutating, visibility: visible_everywhere(), method: "POST", path: "/shell/exec",
        },
        ToolDefinition {
            name: "release",
            description: "Return temporary manual pane control to the worker's owner. Does not drop the worker lease and does not transfer ownership. Use release_lease to drop the lease, or transfer_agent to move it.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"pane_id":{"type":"string"}}), vec![]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/release",
        },
        ToolDefinition {
            name: "session_identity",
            description: "Read this connection's coordinator identity. The connection UUID is a transport id; coordinator_id plus attach_token are the reconnect credentials. A caller-supplied name is not an identity.",
            input_schema: object_schema(json!({}), vec![]),
            output_schema: Some(json!({"type":"object","properties":{"connection_id":{"type":"string"},"coordinator_id":{"type":"string"},"attach_token":{"type":"string"}},"required":["connection_id","coordinator_id","attach_token"]})),
            safety: ToolSafety::ReadOnly, visibility: visible_everywhere(), method: "GET", path: "/mcp/session",
        },
        ToolDefinition {
            name: "attach_agents",
            description: "Re-attach this connection to a coordinator's workers after reconnect. Requires the server-issued attach_token from session_identity. coordinator_name is ignored and never grants authority.",
            input_schema: object_schema(json!({"attach_token":{"type":"string"},"coordinator_name":{"type":"string"}}), vec!["attach_token"]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/attach",
        },
        ToolDefinition {
            name: "release_lease",
            description: "Drop this connection's worker control lease. Distinct from release (return pane control) and transfer_agent (move ownership).",
            input_schema: object_schema(json!({"handle":{"type":"string"}}), vec!["handle"]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/release-lease",
        },
        ToolDefinition {
            name: "transfer_agent",
            description: "Transfer worker ownership to another live MCP connection (to_session_id). A coordinator name does not grant authority and is not a valid target.",
            input_schema: object_schema(json!({"handle":{"type":"string"},"to_session_id":{"type":"string"},"coordinator_name":{"type":"string"}}), vec!["handle","to_session_id"]),
            output_schema: Some(json!({"type":"object"})), safety: ToolSafety::Mutating,
            visibility: visible_everywhere(), method: "POST", path: "/agents/transfer",
        },
    ]
}
