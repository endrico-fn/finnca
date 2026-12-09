//! Asynchronous idle session timeout watchdog emitting pre-lock warnings and auto-lock triggers.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// Tracks user activity timestamps and triggers warning/lock callbacks upon idle expiration.
#[derive(Debug)]
pub struct SessionWatchdog {
    activity_tx: watch::Sender<Instant>,
    cancel_flag: Option<Arc<AtomicBool>>,
    task_handle: Option<JoinHandle<()>>,
}

impl SessionWatchdog {
    /// Creates an idle [`SessionWatchdog`] with no active background timer.
    #[must_use]
    pub fn new() -> Self {
        let (activity_tx, _) = watch::channel(Instant::now());
        Self {
            activity_tx,
            cancel_flag: None,
            task_handle: None,
        }
    }

    /// Starts (or restarts) the watchdog timer using `timeout` and `warning_lead`.
    ///
    /// If `timeout` is zero, any existing timer is stopped and auto-lock stays disabled (`Never`).
    /// Must be called from within an active Tokio runtime.
    pub fn start<W, L>(
        &mut self,
        timeout: Duration,
        warning_lead: Duration,
        on_warning: W,
        on_lock: L,
    ) where
        W: Fn(u32) + Send + Sync + 'static,
        L: Fn() + Send + Sync + 'static,
    {
        self.stop();

        if timeout.is_zero() {
            return;
        }

        let now = Instant::now();
        let _ = self.activity_tx.send(now);
        let mut activity_rx = self.activity_tx.subscribe();
        let _ = activity_rx.borrow_and_update();

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let task_cancel = Arc::clone(&cancel_flag);
        let effective_warning_lead = warning_lead.min(timeout);

        let handle = tokio::spawn(async move {
            let mut last_warned_sec: Option<u32> = None;

            loop {
                if task_cancel.load(Ordering::SeqCst) {
                    break;
                }

                let last_activity = *activity_rx.borrow_and_update();
                let deadline = last_activity + timeout;
                let current = Instant::now();

                if current >= deadline {
                    if last_warned_sec.is_none() && !effective_warning_lead.is_zero() {
                        if task_cancel.load(Ordering::SeqCst) {
                            break;
                        }
                        on_warning(0);
                    }
                    if !task_cancel.load(Ordering::SeqCst) {
                        on_lock();
                    }
                    break;
                }

                let remaining = deadline.saturating_duration_since(current);
                let next_wakeup =
                    if !effective_warning_lead.is_zero() && remaining <= effective_warning_lead {
                        let remaining_secs = remaining_seconds_ceil(remaining);
                        if last_warned_sec != Some(remaining_secs) {
                            if task_cancel.load(Ordering::SeqCst) {
                                break;
                            }
                            on_warning(remaining_secs);
                            last_warned_sec = Some(remaining_secs);
                        }
                        let next_boundary_secs = u64::from(remaining_secs.saturating_sub(1));
                        deadline
                            .checked_sub(Duration::from_secs(next_boundary_secs))
                            .unwrap_or(deadline)
                    } else {
                        deadline
                            .checked_sub(effective_warning_lead)
                            .unwrap_or(deadline)
                    };

                tokio::select! {
                    biased;
                    changed = activity_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        last_warned_sec = None;
                    }
                    () = tokio::time::sleep_until(next_wakeup) => {}
                }
            }
        });

        self.cancel_flag = Some(cancel_flag);
        self.task_handle = Some(handle);
    }

    /// Records user or IPC activity, resetting the idle countdown and clearing warning state.
    pub fn heartbeat(&self) {
        let _ = self.activity_tx.send(Instant::now());
    }

    /// Cancels and stops any running background watchdog task cleanly.
    pub fn stop(&mut self) {
        if let Some(flag) = self.cancel_flag.take() {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = self.task_handle.take() {
            handle.abort();
        }
    }
}

impl Default for SessionWatchdog {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for SessionWatchdog {
    fn drop(&mut self) {
        self.stop();
    }
}

fn remaining_seconds_ceil(remaining: Duration) -> u32 {
    u32::try_from(remaining.as_millis().div_ceil(1_000)).unwrap_or(u32::MAX)
}
