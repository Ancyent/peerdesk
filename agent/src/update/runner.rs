//! Update scheduler: periodically stage a new release, then swap it in once no
//! viewer session is active.

use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::{sleep_until, Instant};

use super::stage::Staged;
use super::UpdatePolicy;

/// Fetches, installs and discards update candidates. The loop only decides *when*.
pub trait Stager {
    /// Check for a newer release and stage it (`Ok(None)`: nothing to install).
    fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send;
    /// Swap a staged binary in for the running one.
    fn swap(&self, s: &Staged) -> anyhow::Result<()>;
    /// Remove a staged binary that will not be installed.
    fn discard(&self, s: &Staged);
}

/// Production stager: the configured server's release cache and this executable.
pub struct ReleaseStager {
    pub server_base: String,
    pub exe: PathBuf,
}

impl Stager for ReleaseStager {
    fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send {
        super::stage::stage_update(&self.server_base, &self.exe)
    }
    fn swap(&self, s: &Staged) -> anyhow::Result<()> {
        super::swap::swap_in(s, &self.exe)?;
        // Without this record a crashing release would not be rolled back;
        // the update itself still stands.
        if let Err(e) = super::boot::record_swap(&self.exe, super::AGENT_VERSION, &s.version) {
            tracing::warn!("auto-update: recording the update for rollback: {e:#}");
        }
        Ok(())
    }
    fn discard(&self, s: &Staged) {
        super::swap::discard(s)
    }
}

const FIRST_CHECK_MIN: Duration = Duration::from_secs(60);
const FIRST_CHECK_MAX: Duration = Duration::from_secs(5 * 60);
/// How often a staged update re-checks whether the viewer session has ended.
/// Cheap (an atomic, or status.json on the Windows service), and short so the
/// update follows the end of a session within seconds.
const SESSION_POLL: Duration = Duration::from_secs(5);

/// Run the update schedule until a staged binary has been swapped in; returns it.
///
/// First check 1-5 min after start, then every `policy.interval` +-10 %. A policy
/// change can only bring the next check forward; `auto_update=false` waits for the
/// next change. A staged binary is swapped in only once `session_active()` is false
/// (re-checked every 5 s) and is discarded if auto-update is turned off meanwhile.
/// A failed check or swap waits for the next interval.
pub async fn run_update_loop(
    policy: watch::Receiver<UpdatePolicy>,
    stager: impl Stager,
    session_active: impl Fn() -> bool,
) -> Staged {
    run_update_loop_with(policy, stager, session_active, |lo, hi| {
        use rand::Rng;
        rand::thread_rng().gen_range(lo..=hi)
    })
    .await
}

/// [`run_update_loop`] with the random choice injected: `pick(lo, hi)` returns a
/// duration in `[lo, hi]`.
pub async fn run_update_loop_with(
    mut policy: watch::Receiver<UpdatePolicy>,
    stager: impl Stager,
    session_active: impl Fn() -> bool,
    pick: impl Fn(Duration, Duration) -> Duration,
) -> Staged {
    if !super::version_parses(super::AGENT_VERSION) {
        // Built from a non-semver tag: no release can ever compare as newer.
        tracing::warn!(
            "auto-update: this build's version '{}' is not major.minor.patch; it will never update",
            super::AGENT_VERSION
        );
    }
    let jittered = |base: Duration| pick(base - base / 10, base + base / 10);
    let first_check = || Instant::now() + pick(FIRST_CHECK_MIN, FIRST_CHECK_MAX);

    let mut current = policy.borrow_and_update().clone();
    let mut base = base_interval(&current);
    let mut policy_open = true;
    let mut next = first_check();

    loop {
        // Wait for the next check, or a policy change.
        let due = if current.auto_update {
            tokio::select! {
                _ = sleep_until(next) => true,
                changed = policy.changed(), if policy_open => {
                    policy_open = changed.is_ok();
                    false
                }
            }
        } else if policy_open {
            policy_open = policy.changed().await.is_ok();
            false
        } else {
            // Disabled and the policy can never change again.
            std::future::pending::<()>().await;
            unreachable!()
        };
        if !due {
            let new = policy.borrow_and_update().clone();
            if new != current {
                let new_base = base_interval(&new);
                if new.auto_update && !current.auto_update {
                    next = first_check();
                } else if new.auto_update {
                    next = next.min(Instant::now() + jittered(new_base));
                }
                current = new;
                base = new_base;
            }
            continue;
        }

        let staged = match stager.stage().await {
            Ok(Some(s)) => s,
            Ok(None) => {
                next = Instant::now() + jittered(base);
                continue;
            }
            Err(e) => {
                tracing::warn!("auto-update: check failed: {e:#}");
                next = Instant::now() + jittered(base);
                continue;
            }
        };
        tracing::info!(
            "auto-update: staged {}; waiting for no active session",
            staged.version
        );

        // Staged: swap once no viewer session is active. The policy may have
        // changed while downloading, so take the latest before every decision.
        loop {
            // (Compared by value: `has_changed` errs once the sender is gone,
            // even with an unseen value.)
            let latest = policy.borrow_and_update().clone();
            if latest != current {
                base = base_interval(&latest);
                current = latest;
            }
            if !current.auto_update {
                tracing::info!(
                    "auto-update: turned off; discarding staged {}",
                    staged.version
                );
                stager.discard(&staged);
                break;
            }
            if !session_active() {
                match stager.swap(&staged) {
                    Ok(()) => return staged,
                    Err(e) => {
                        tracing::warn!("auto-update: installing {} failed: {e:#}", staged.version);
                        stager.discard(&staged);
                        break;
                    }
                }
            } else {
                tracing::debug!(
                    "auto-update: {} staged; a viewer session is active, re-checking in {}s",
                    staged.version,
                    SESSION_POLL.as_secs()
                );
            }
            tokio::select! {
                _ = tokio::time::sleep(SESSION_POLL) => {}
                changed = policy.changed(), if policy_open => {
                    // Picked up at the top of the next pass.
                    policy_open = changed.is_ok();
                }
            }
        }
        next = Instant::now() + jittered(base);
    }
}

/// The policy's interval; an invalid one (logged once per policy) falls back to the default.
fn base_interval(p: &UpdatePolicy) -> Duration {
    super::parse_interval(&p.interval).unwrap_or_else(|e| {
        tracing::warn!("auto-update: {e}; using {}", super::DEFAULT_INTERVAL);
        super::parse_interval(super::DEFAULT_INTERVAL).expect("default interval is valid")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    const MIN: Duration = Duration::from_secs(60);
    const HOUR: Duration = Duration::from_secs(3600);
    const DAY: Duration = Duration::from_secs(86400);

    #[derive(Clone, Default)]
    struct Fake {
        calls: Arc<Mutex<Vec<Instant>>>,
        results: Arc<Mutex<VecDeque<Option<Staged>>>>,
        swaps: Arc<AtomicUsize>,
        discards: Arc<AtomicUsize>,
    }

    impl Fake {
        fn calls(&self) -> Vec<Instant> {
            self.calls.lock().unwrap().clone()
        }
        fn queue(&self, s: Option<Staged>) {
            self.results.lock().unwrap().push_back(s);
        }
    }

    impl Stager for Fake {
        fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send {
            self.calls.lock().unwrap().push(Instant::now());
            let r = self.results.lock().unwrap().pop_front().flatten();
            async move { Ok(r) }
        }
        fn swap(&self, _s: &Staged) -> anyhow::Result<()> {
            self.swaps.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn discard(&self, _s: &Staged) {
            self.discards.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn policy(auto_update: bool, interval: &str) -> UpdatePolicy {
        UpdatePolicy {
            auto_update,
            interval: interval.into(),
        }
    }

    fn staged() -> Staged {
        Staged {
            path: PathBuf::from("peerdesk-agent.new"),
            version: "9.9.9".into(),
        }
    }

    /// Always the upper bound: the slowest schedule the rules allow.
    fn hi(_lo: Duration, hi: Duration) -> Duration {
        hi
    }

    #[tokio::test(start_paused = true)]
    async fn first_check_within_five_minutes_then_daily() {
        let start = Instant::now();
        let (_tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        let h = tokio::spawn(run_update_loop(rx, fake.clone(), || false));
        tokio::time::sleep(DAY + 4 * HOUR).await;
        let calls = fake.calls();
        assert_eq!(calls.len(), 2, "{calls:?}");
        assert!(
            calls[0] - start <= 5 * MIN,
            "first check at {:?}",
            calls[0] - start
        );
        assert!(
            calls[0] - start >= MIN,
            "first check at {:?}",
            calls[0] - start
        );
        let gap = calls[1] - calls[0];
        assert!(
            gap >= DAY - DAY / 10 && gap <= DAY + DAY / 10,
            "gap {gap:?}"
        );
        h.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn policy_change_reschedules() {
        let (tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        let h = tokio::spawn(run_update_loop_with(rx, fake.clone(), || false, hi));
        tokio::time::sleep(10 * MIN).await;
        assert_eq!(fake.calls().len(), 1);
        let changed = Instant::now();
        tx.send(policy(true, "5m")).unwrap();
        tokio::time::sleep(6 * MIN).await;
        let calls = fake.calls();
        assert_eq!(calls.len(), 2, "{calls:?}");
        assert!(
            calls[1] - changed <= 5 * MIN + 30 * Duration::from_secs(1),
            "{:?}",
            calls[1] - changed
        );
        h.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn disabled_never_checks() {
        let (_tx, rx) = watch::channel(policy(false, "5m"));
        let fake = Fake::default();
        let h = tokio::spawn(run_update_loop_with(rx, fake.clone(), || false, hi));
        tokio::time::sleep(7 * DAY).await;
        assert!(fake.calls().is_empty());
        assert!(
            !h.is_finished(),
            "the loop keeps waiting for a policy change"
        );
        h.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn swaps_only_after_the_session_ends() {
        let (_tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        fake.queue(Some(staged()));
        let polls = Arc::new(AtomicUsize::new(0));
        let p = polls.clone();
        let swaps = fake.swaps.clone();
        let active = move || {
            // The swap must not have happened while a session was reported.
            assert_eq!(swaps.load(Ordering::SeqCst), 0);
            p.fetch_add(1, Ordering::SeqCst) < 3
        };
        let start = Instant::now();
        let got = run_update_loop_with(rx, fake.clone(), active, hi).await;
        assert_eq!(got.version, "9.9.9");
        assert_eq!(polls.load(Ordering::SeqCst), 4);
        assert_eq!(fake.swaps.load(Ordering::SeqCst), 1);
        assert_eq!(fake.discards.load(Ordering::SeqCst), 0);
        // First check at 5 min, then three 5 s re-checks while the session lasted.
        assert_eq!(Instant::now() - start, 5 * MIN + 3 * Duration::from_secs(5));
    }

    #[tokio::test(start_paused = true)]
    async fn policy_off_while_waiting_discards() {
        let (tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        fake.queue(Some(staged()));
        let h = tokio::spawn(run_update_loop_with(rx, fake.clone(), || true, hi));
        tokio::time::sleep(7 * MIN).await;
        assert_eq!(fake.calls().len(), 1);
        tx.send(policy(false, "24h")).unwrap();
        tokio::time::sleep(3 * DAY).await;
        assert_eq!(fake.discards.load(Ordering::SeqCst), 1);
        assert_eq!(fake.swaps.load(Ordering::SeqCst), 0);
        assert_eq!(fake.calls().len(), 1, "no checks while disabled");
        assert!(!h.is_finished());
        h.abort();
    }

    /// Auto-update is turned off while the download is still in flight.
    struct OffDuringStage {
        fake: Fake,
        tx: watch::Sender<UpdatePolicy>,
    }
    impl Stager for OffDuringStage {
        fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send {
            let fut = self.fake.stage();
            self.tx.send(policy(false, "24h")).unwrap();
            fut
        }
        fn swap(&self, s: &Staged) -> anyhow::Result<()> {
            self.fake.swap(s)
        }
        fn discard(&self, s: &Staged) {
            self.fake.discard(s)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn policy_off_during_staging_discards() {
        let (tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        fake.queue(Some(staged()));
        let stager = OffDuringStage {
            fake: fake.clone(),
            tx,
        };
        let h = tokio::spawn(run_update_loop_with(rx, stager, || false, hi));
        tokio::time::sleep(DAY).await;
        assert_eq!(
            fake.swaps.load(Ordering::SeqCst),
            0,
            "swapped on a stale policy"
        );
        assert_eq!(fake.discards.load(Ordering::SeqCst), 1);
        h.abort();
    }

    struct Failing(Arc<AtomicUsize>);
    impl Stager for Failing {
        fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send {
            self.0.fetch_add(1, Ordering::SeqCst);
            async { Err(anyhow::anyhow!("server down")) }
        }
        fn swap(&self, _s: &Staged) -> anyhow::Result<()> {
            unreachable!()
        }
        fn discard(&self, _s: &Staged) {}
    }

    #[tokio::test(start_paused = true)]
    async fn stage_failure_waits_for_the_next_interval() {
        let (_tx, rx) = watch::channel(policy(true, "1h"));
        let n = Arc::new(AtomicUsize::new(0));
        let h = tokio::spawn(run_update_loop_with(rx, Failing(n.clone()), || false, hi));
        // 5 min, then every 66 min (1h + 10 %): 5, 71, 137 within 2.5 h.
        tokio::time::sleep(150 * MIN).await;
        assert_eq!(n.load(Ordering::SeqCst), 3);
        h.abort();
    }

    struct SwapFails(Fake);
    impl Stager for SwapFails {
        fn stage(&self) -> impl Future<Output = anyhow::Result<Option<Staged>>> + Send {
            self.0.stage()
        }
        fn swap(&self, _s: &Staged) -> anyhow::Result<()> {
            self.0.swaps.fetch_add(1, Ordering::SeqCst);
            Err(anyhow::anyhow!("rename failed"))
        }
        fn discard(&self, s: &Staged) {
            self.0.discard(s)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn swap_failure_discards_and_waits_for_the_next_interval() {
        let (_tx, rx) = watch::channel(policy(true, "24h"));
        let fake = Fake::default();
        fake.queue(Some(staged()));
        let h = tokio::spawn(run_update_loop_with(
            rx,
            SwapFails(fake.clone()),
            || false,
            hi,
        ));
        tokio::time::sleep(DAY).await;
        assert_eq!(fake.swaps.load(Ordering::SeqCst), 1);
        assert_eq!(fake.discards.load(Ordering::SeqCst), 1);
        assert_eq!(fake.calls().len(), 1, "next check only after the interval");
        tokio::time::sleep(DAY).await;
        assert_eq!(fake.calls().len(), 2);
        h.abort();
    }

    #[test]
    fn release_stager_future_is_send() {
        fn send<T: Send>(_: T) {}
        let s = ReleaseStager {
            server_base: "http://127.0.0.1:1".into(),
            exe: PathBuf::from("x"),
        };
        send(s.stage());
        let (_tx, rx) = watch::channel(policy(true, "24h"));
        send(run_update_loop(rx, s, || false));
    }
}
