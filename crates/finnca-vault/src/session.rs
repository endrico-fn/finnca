//! Asynchronous idle session timeout and sleep-resilient watchdog emitting pre-lock warnings and auto-lock triggers.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::Instant;

const WALL_POLL_INTERVAL: Duration = Duration::from_secs(10);
const SUSPEND_JUMP_THRESHOLD: Duration = Duration::from_secs(10);

/// Trigger cause reported by [`SessionWatchdog`] when locking a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchdogLockCause {
    /// Idle timeout elapsed based on monotonic + wall-clock activity tracking.
    Timeout,
    /// Host operating system suspend/sleep pause was detected via monotonic-vs-wall drift.
    SystemSuspend,
}

#[derive(Debug, Clone, Copy)]
struct ActivityMarks {
    mono: Instant,
    wall: SystemTime,
}

/// Evaluates whether elapsed sleep/wall-clock drift warrants immediate suspend or timeout lock.
#[must_use]
pub fn evaluate_elapsed_lock_cause(
    timeout: Duration,
    lock_on_suspend: bool,
    mono_elapsed: Duration,
    wall_elapsed: Duration,
    tick_drift: Duration,
) -> Option<WatchdogLockCause> {
    if lock_on_suspend && tick_drift >= SUSPEND_JUMP_THRESHOLD {
        return Some(WatchdogLockCause::SystemSuspend);
    }
    if !timeout.is_zero() && mono_elapsed.max(wall_elapsed) >= timeout {
        return Some(WatchdogLockCause::Timeout);
    }
    None
}

/// Tracks user activity timestamps across monotonic and wall clocks and triggers warning/lock callbacks.
#[derive(Debug)]
pub struct SessionWatchdog {
    activity_tx: watch::Sender<ActivityMarks>,
    cancel_flag: Option<Arc<AtomicBool>>,
    task_handle: Option<JoinHandle<()>>,
}

impl SessionWatchdog {
    /// Creates an idle [`SessionWatchdog`] with no active background timer.
    #[must_use]
    pub fn new() -> Self {
        let (activity_tx, _) = watch::channel(ActivityMarks {
            mono: Instant::now(),
            wall: SystemTime::now(),
        });
        Self {
            activity_tx,
            cancel_flag: None,
            task_handle: None,
        }
    }

    /// Starts (or restarts) the watchdog timer using `timeout`, `warning_lead`, and `lock_on_suspend`.
    ///
    /// If `timeout` is zero and `lock_on_suspend` is `false`, any existing timer is stopped.
    /// Must be called from within an active Tokio runtime.
    pub fn start<W, L>(
        &mut self,
        timeout: Duration,
        warning_lead: Duration,
        lock_on_suspend: bool,
        on_warning: W,
        on_lock: L,
    ) where
        W: Fn(u32) + Send + Sync + 'static,
        L: Fn(WatchdogLockCause) + Send + Sync + 'static,
    {
        self.stop();

        if timeout.is_zero() && !lock_on_suspend {
            return;
        }

        let now = ActivityMarks {
            mono: Instant::now(),
            wall: SystemTime::now(),
        };
        let _ = self.activity_tx.send(now);
        let mut activity_rx = self.activity_tx.subscribe();
        let _ = activity_rx.borrow_and_update();
        let effective_warning_lead = if timeout.is_zero() {
            Duration::ZERO
        } else {
            warning_lead.min(timeout)
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let handle = spawn_watchdog_loop(
            now,
            timeout,
            effective_warning_lead,
            lock_on_suspend,
            activity_rx,
            Arc::clone(&cancel_flag),
            on_warning,
            on_lock,
        );

        self.cancel_flag = Some(cancel_flag);
        self.task_handle = Some(handle);
    }

    /// Records user or IPC activity, resetting the idle countdown and clearing warning state.
    pub fn heartbeat(&self) {
        let _ = self.activity_tx.send(ActivityMarks {
            mono: Instant::now(),
            wall: SystemTime::now(),
        });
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

fn evaluate_wake_lock_cause(
    marks: ActivityMarks,
    prev_tick_mono: Instant,
    prev_tick_wall: SystemTime,
    timeout: Duration,
    lock_on_suspend: bool,
) -> (Instant, SystemTime, Option<WatchdogLockCause>) {
    let now_mono = Instant::now();
    let now_wall = SystemTime::now();
    let mono_elapsed = now_mono.saturating_duration_since(marks.mono);
    let wall_elapsed = now_wall
        .duration_since(marks.wall)
        .unwrap_or(Duration::ZERO);
    let tick_mono = now_mono.saturating_duration_since(prev_tick_mono);
    let tick_wall = now_wall
        .duration_since(prev_tick_wall)
        .unwrap_or(Duration::ZERO);
    let drift = tick_wall.saturating_sub(tick_mono);
    let cause =
        evaluate_elapsed_lock_cause(timeout, lock_on_suspend, mono_elapsed, wall_elapsed, drift);
    (now_mono, now_wall, cause)
}

#[allow(clippy::too_many_arguments)]
fn spawn_watchdog_loop<W, L>(
    initial: ActivityMarks,
    timeout: Duration,
    effective_warning_lead: Duration,
    lock_on_suspend: bool,
    mut activity_rx: watch::Receiver<ActivityMarks>,
    task_cancel: Arc<AtomicBool>,
    on_warning: W,
    on_lock: L,
) -> JoinHandle<()>
where
    W: Fn(u32) + Send + Sync + 'static,
    L: Fn(WatchdogLockCause) + Send + Sync + 'static,
{
    tokio::spawn(async move {
        let mut last_warned_sec: Option<u32> = None;
        let mut prev_tick_mono = initial.mono;
        let mut prev_tick_wall = initial.wall;

        loop {
            if task_cancel.load(Ordering::SeqCst) {
                break;
            }

            let marks = *activity_rx.borrow_and_update();
            let current_mono = Instant::now();
            let current_wall = SystemTime::now();

            let mono_elapsed = current_mono.saturating_duration_since(marks.mono);
            let wall_elapsed = current_wall
                .duration_since(marks.wall)
                .unwrap_or(Duration::ZERO);
            let tick_mono_delta = current_mono.saturating_duration_since(prev_tick_mono);
            let tick_wall_delta = current_wall
                .duration_since(prev_tick_wall)
                .unwrap_or(Duration::ZERO);
            let tick_drift = tick_wall_delta.saturating_sub(tick_mono_delta);
            prev_tick_mono = current_mono;
            prev_tick_wall = current_wall;

            if let Some(cause) = evaluate_elapsed_lock_cause(
                timeout,
                lock_on_suspend,
                mono_elapsed,
                wall_elapsed,
                tick_drift,
            ) {
                if cause == WatchdogLockCause::Timeout
                    && last_warned_sec.is_none()
                    && !effective_warning_lead.is_zero()
                {
                    if task_cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    on_warning(0);
                }
                if !task_cancel.load(Ordering::SeqCst) {
                    on_lock(cause);
                }
                break;
            }

            let sleep_target = if timeout.is_zero() {
                current_mono + WALL_POLL_INTERVAL
            } else {
                let effective_elapsed = mono_elapsed.max(wall_elapsed);
                let remaining = timeout.saturating_sub(effective_elapsed);
                let step =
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
                        remaining
                            .saturating_sub(Duration::from_secs(next_boundary_secs))
                            .max(Duration::from_millis(10))
                    } else {
                        remaining
                            .saturating_sub(effective_warning_lead)
                            .min(WALL_POLL_INTERVAL)
                            .max(Duration::from_millis(10))
                    };
                current_mono + step
            };

            tokio::select! {
                biased;
                changed = activity_rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let (wake_mono, wake_wall, cause) = evaluate_wake_lock_cause(
                        marks,
                        prev_tick_mono,
                        prev_tick_wall,
                        timeout,
                        lock_on_suspend,
                    );
                    if let Some(cause) = cause {
                        if !task_cancel.load(Ordering::SeqCst) {
                            on_lock(cause);
                        }
                        break;
                    }

                    last_warned_sec = None;
                    prev_tick_mono = wake_mono;
                    prev_tick_wall = wake_wall;
                }
                () = tokio::time::sleep_until(sleep_target) => {}
            }
        }
    })
}

fn remaining_seconds_ceil(remaining: Duration) -> u32 {
    u32::try_from(remaining.as_millis().div_ceil(1_000)).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, SystemTime};

    use tokio::time::Instant;

    use super::{
        ActivityMarks, SessionWatchdog, WatchdogLockCause, evaluate_elapsed_lock_cause,
        evaluate_wake_lock_cause,
    };

    #[test]
    fn evaluate_elapsed_lock_cause_detects_suspend_drift_and_timeout() {
        assert_eq!(
            evaluate_elapsed_lock_cause(
                Duration::ZERO,
                true,
                Duration::from_secs(1),
                Duration::from_secs(12),
                Duration::from_secs(11),
            ),
            Some(WatchdogLockCause::SystemSuspend)
        );
        assert_eq!(
            evaluate_elapsed_lock_cause(
                Duration::from_secs(300),
                false,
                Duration::from_secs(5),
                Duration::from_secs(400),
                Duration::from_secs(395),
            ),
            Some(WatchdogLockCause::Timeout)
        );
        assert_eq!(
            evaluate_elapsed_lock_cause(
                Duration::ZERO,
                false,
                Duration::from_secs(5),
                Duration::from_secs(500),
                Duration::from_secs(495),
            ),
            None
        );
    }

    #[test]
    fn evaluate_wake_lock_cause_detects_suspend_before_heartbeat_resets_marks() {
        let now_mono = Instant::now();
        let past_wall = SystemTime::now()
            .checked_sub(Duration::from_secs(30))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let marks = ActivityMarks {
            mono: now_mono,
            wall: past_wall,
        };
        let (_, _, cause) =
            evaluate_wake_lock_cause(marks, now_mono, past_wall, Duration::from_mins(15), true);
        assert_eq!(cause, Some(WatchdogLockCause::SystemSuspend));
    }

    #[tokio::test]
    async fn watchdog_locks_on_timeout_and_resets_when_active_within_timeout()
    -> Result<(), Box<dyn std::error::Error>> {
        let locked_causes: Arc<Mutex<Vec<WatchdogLockCause>>> = Arc::new(Mutex::new(Vec::new()));
        let causes_cb = Arc::clone(&locked_causes);
        let mut watchdog = SessionWatchdog::new();
        watchdog.start(
            Duration::from_millis(80),
            Duration::from_millis(30),
            true,
            |_| {},
            move |cause| {
                if let Ok(mut guard) = causes_cb.lock() {
                    guard.push(cause);
                }
            },
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
        watchdog.heartbeat();
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(
            locked_causes
                .lock()
                .map_err(|_| "lock poisoned")?
                .is_empty()
        );
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(
            *locked_causes.lock().map_err(|_| "lock poisoned")?,
            vec![WatchdogLockCause::Timeout]
        );
        watchdog.stop();
        Ok(())
    }
}
