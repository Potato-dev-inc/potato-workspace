//! `send_message`: steering a running turn by restart, or by queueing for the next turn.

use super::{
    access::current_agent, control::interrupt_active_turns, followup::send_agent, view::SteerView,
};
use crate::agent_runs::messaging::{self, DeliveryMode, Disposition};
use crate::agent_runs::persist::FollowupOpts;
use crate::agent_runs::transcript;
use crate::operations::OperationError;
use parking_lot::Mutex;
use serde_json::json;
use std::sync::Arc;

pub fn send_message(
    project: &str,
    handle: &str,
    message: String,
    session_id: Option<&str>,
    delivery: Option<&str>,
    idempotency_key: Option<&str>,
    registry: Arc<Mutex<crate::pty::PaneRegistry>>,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, OperationError> {
    let snapshot = current_agent(project, handle, session_id)?;
    let mode = DeliveryMode::parse(delivery);
    let mut receipt =
        messaging::send_message(project, handle, &message, &snapshot, mode, idempotency_key)?;
    if receipt.disposition == Disposition::AcceptedViaRestart {
        if let Err(error) =
            restart_with_steer(project, handle, &message, session_id, &registry, &app)
        {
            if mode == DeliveryMode::Live {
                return Err(error);
            }
            // The restart did not happen (or could not be started): hold the message for the
            // next turn like any other backend that cannot take live steers.
            receipt.disposition = Disposition::Queued;
            messaging::update_receipt(project, handle, &receipt)?;
        }
    }
    if matches!(
        receipt.disposition,
        Disposition::Accepted
            | Disposition::AcceptedViaRestart
            | Disposition::Queued
            | Disposition::Deferred
    ) {
        transcript::append(project, &snapshot.operation_id, "user_steer", &crate::redact::text(&message));
    }
    let mut value = messaging::receipt_value(&receipt);
    if let Some(object) = value.as_object_mut() {
        object.insert("supports_live_steer".into(), json!(false));
        if receipt.disposition == Disposition::AcceptedViaRestart {
            object.insert(
                "note".into(),
                json!("steered by restart: the running turn was stopped and this message started a new turn on the same provider session (--resume); unfinished work from the stopped turn is not carried over. Use wait_agents on this handle for the new turn's result"),
            );
        }
        if matches!(receipt.disposition, Disposition::Queued | Disposition::Deferred) {
            object.insert(
                "note".into(),
                json!("this backend cannot take live steers: the message is queued for the next turn (followup_task) and will not change the turn already running"),
            );
        }
    }
    if let Ok(current) = current_agent(project, handle, session_id) {
        if let Some(object) = value.as_object_mut() {
            object.insert(
                "next_cursor".into(),
                json!(current.worker.event_cursor.max(current.revision)),
            );
            object.insert(
                "last_steer".into(),
                serde_json::to_value(SteerView {
                    message_id: receipt.message_id.clone(),
                    state: receipt.disposition.as_str().into(),
                    turn_id: receipt.turn_id.clone(),
                    result: receipt.result.clone(),
                })
                .unwrap_or(serde_json::Value::Null),
            );
        }
    }
    Ok(value)
}

/// Steer a busy headless run by stopping its child and starting the next turn on the same handle
/// with the message as the prompt; the launch carries `--resume <provider session>`.
fn restart_with_steer(
    project: &str,
    handle: &str,
    message: &str,
    session_id: Option<&str>,
    registry: &Arc<Mutex<crate::pty::PaneRegistry>>,
    app: &tauri::AppHandle,
) -> Result<(), OperationError> {
    interrupt_active_turns(
        project,
        handle,
        session_id,
        |snapshot| {
            if !messaging::can_restart_steer(snapshot) {
                return Err(OperationError::new(
                    "DELIVERY_UNSUPPORTED",
                    "the run can no longer be restarted with a steer",
                    false,
                ));
            }
            match crate::agent_runs::headless::cancel_headless(snapshot) {
                Err(error) if error.code != "WORKER_NOT_FOUND" => Err(error),
                _ => Ok(()),
            }
        },
        |interrupted| crate::bridge::publish_operation(interrupted, registry, app),
    )?;
    send_agent(
        project,
        handle,
        message.to_string(),
        session_id.map(str::to_string),
        registry.clone(),
        app.clone(),
        FollowupOpts {
            background: true,
            wait_ms: Some(0),
            ..FollowupOpts::default()
        },
    )
    .map(|_| ())
}
