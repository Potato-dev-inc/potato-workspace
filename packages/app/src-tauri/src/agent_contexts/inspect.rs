//! Detecting and inspecting the model a pane's agent is running.

use super::*;
use crate::pty::agents::AgentType;
use crate::pty::registry::PaneInfo;
use once_cell::sync::Lazy;
use regex::Regex;

pub(super) struct ModelPattern {
    regex: Regex,
    capture: usize,
}

pub(super) static MODEL_PATTERNS: Lazy<Vec<ModelPattern>> = Lazy::new(|| {
    vec![
        ModelPattern {
            regex: Regex::new(
                r"(?i)\b(gpt-5(?:\.[\w-]+)?|gpt-4(?:\.[\w-]+)?|o[134](?:-[\w-]+)?)\b",
            )
            .unwrap(),
            capture: 1,
        },
        ModelPattern {
            regex: Regex::new(r"(?i)\b(claude-(?:opus|sonnet|haiku)-[\w.-]+)\b").unwrap(),
            capture: 1,
        },
        ModelPattern {
            regex: Regex::new(r"(?i)\b((?:gemini|qwen|deepseek|llama|mistral|kimi)[\w./:-]*)\b")
                .unwrap(),
            capture: 1,
        },
        ModelPattern {
            regex: Regex::new(r"(?i)\bmodel(?:\s+is|\s*[:=])\s*([A-Za-z0-9_./:-]+)").unwrap(),
            capture: 1,
        },
    ]
});

pub fn detect_model_from_buffer(buffer: &str) -> Option<String> {
    MODEL_PATTERNS.iter().find_map(|pattern| {
        pattern
            .regex
            .captures(buffer)
            .and_then(|captures| captures.get(pattern.capture))
            .map(|capture| capture.as_str().to_string())
    })
}

/// Registry gate for the agent-context layer. An unregistered id is `Err` (`UNKNOWN_AGENT_TYPE`
/// at the callers); `Ok(None)` is a registered agent without a code context profile. Context
/// profiles are keyed by the code profiles' `AgentType` until they move to strings (T10), so this
/// is the one place that maps a resolved registry id onto it.
pub fn registered_context_agent(
    agent_type: &str,
) -> Result<Option<AgentType>, crate::tui::UnknownAgentType> {
    let profile = crate::tui::require_registered(agent_type)?;
    Ok(AgentType::parse(profile.id()))
}

pub fn inspect_agent_model(
    pane_id: impl Into<String>,
    agent_type: AgentType,
    buffer: &str,
) -> AgentModelInspection {
    let pane_id = pane_id.into();
    let profile = get_agent_context_profile(agent_type);

    let buffer_fallback = crate::tui::profile_for(agent_type.as_str())
        .detect_footer_model(buffer)
        .or_else(|| detect_model_from_buffer(buffer));
    if let Some(detected_model) = buffer_fallback.clone() {
        return AgentModelInspection {
            pane_id,
            agent_type,
            detected_model: Some(detected_model),
            source: "buffer",
            confidence: "low",
            smartness: profile.smartness,
            notes: vec![
                "Detected from terminal buffer text.".into(),
            ],
            buffer_fallback,
        };
    }

    AgentModelInspection {
        pane_id,
        agent_type,
        detected_model: profile.default_model.as_deref().map(str::to_string),
        source: if profile.default_model.is_some() {
            "profile"
        } else {
            "unknown"
        },
        confidence: "low",
        smartness: profile.smartness,
        notes: if profile.default_model.is_some() {
            vec!["Using static agent profile default; no model visible in buffer.".into()]
        } else {
            vec!["No model visible in buffer and this agent has no static default.".into()]
        },
        buffer_fallback: None,
    }
}

pub fn build_pane_agent_context(
    pane: PaneInfo,
    buffer: &str,
) -> Option<PaneAgentContext> {
    let agent_type = registered_context_agent(&pane.agent_type).ok().flatten()?;
    let context = get_agent_context_profile(agent_type);
    let model = inspect_agent_model(&pane.id, agent_type, buffer);
    let recent_buffer_preview = buffer.lines().rev().take(40).collect::<Vec<_>>();
    let recent_buffer_preview = recent_buffer_preview
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");

    Some(PaneAgentContext {
        pane,
        context,
        model,
        recent_buffer_preview,
    })
}
