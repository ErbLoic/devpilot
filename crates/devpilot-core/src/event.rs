use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Événement émis par le moteur (logs de processus, progression de workflow…).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    pub run_id: String,
    pub at: DateTime<Utc>,
    pub source: String,
    pub kind: EventKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventKind {
    Stdout {
        line: String,
    },
    Stderr {
        line: String,
    },
    StepStarted {
        step: String,
    },
    StepFinished {
        step: String,
        status: String,
        message: Option<String>,
    },
    Info {
        message: String,
    },
    Warning {
        message: String,
    },
    Exited {
        code: Option<i32>,
        duration_ms: u128,
    },
}

impl Event {
    pub fn new(run_id: impl Into<String>, source: impl Into<String>, kind: EventKind) -> Self {
        Self {
            run_id: run_id.into(),
            at: Utc::now(),
            source: source.into(),
            kind,
        }
    }
}

/// Récepteur d'événements, implémenté par la CLI (affichage terminal) et la GUI
/// (émission Tauri).
pub trait EventSink: Send + Sync {
    fn emit(&self, event: Event);
}

pub struct NullSink;
impl EventSink for NullSink {
    fn emit(&self, _event: Event) {}
}

impl<F: Fn(Event) + Send + Sync> EventSink for F {
    fn emit(&self, event: Event) {
        self(event)
    }
}

pub type SharedSink = Arc<dyn EventSink>;
