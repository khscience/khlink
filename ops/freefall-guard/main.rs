//! Additional Windows binary built against Freefall 0.3.2, one process per
//! confirmed task. Keep Freefall's private capture, takeover and consent.
use freefall_client_core::{
    backend::{Accessibility, AxAction, Backends, Input},
    consent::Gate,
    plan::PlannedEvent,
    privacy::{AxNode, TargetBinding},
    protocol::{AxElement, Mode},
    runner::{self, RunHooks},
};
use freefall_windows::{self as client, win};
use std::{
    cell::RefCell,
    collections::HashSet,
    hash::{BuildHasher, RandomState},
    rc::Rc,
};

const BLOCKED: &str = "khlink_repeat_blocked";

#[derive(Default)]
struct Writes {
    // Don't retain a second copy of the text or log it.
    key: RandomState,
    seen: HashSet<u64>,
    stopped: bool,
}

impl Writes {
    fn check(&mut self, text: Option<&str>) -> Result<(), String> {
        if !self.stopped && text.is_some_and(|s| !self.seen.insert(self.key.hash_one(s))) {
            self.stopped = true;
            eprintln!("khlink: repeated typing blocked");
        }
        if self.stopped {
            Err(BLOCKED.into())
        } else {
            Ok(())
        }
    }
}

struct Checked<T: ?Sized> {
    inner: Box<T>,
    writes: Rc<RefCell<Writes>>,
}

impl Input for Checked<dyn Input> {
    fn name(&self) -> &'static str {
        self.inner.name()
    }
    fn held(&self) -> Vec<String> {
        self.inner.held()
    }
    fn release_all(&mut self) -> Result<Vec<String>, String> {
        self.inner.release_all()
    }
    fn let_go(&mut self) -> Result<Vec<String>, String> {
        self.inner.let_go()
    }

    fn post(
        &mut self,
        events: &[PlannedEvent],
        mode: Mode,
        target: Option<TargetBinding>,
    ) -> Result<&'static str, String> {
        // Check the entire batch first. A failed post can already have written
        // part of the text, so do not forget it on error.
        for event in events {
            self.writes.borrow_mut().check(match event {
                PlannedEvent::Unicode { text } => Some(text),
                _ => None,
            })?;
        }
        self.inner.post(events, mode, target)
    }
}

impl Accessibility for Checked<dyn Accessibility> {
    fn tree(
        &mut self,
        target: TargetBinding,
        region: [f64; 4],
        frame: [u32; 2],
    ) -> Result<Vec<AxNode>, String> {
        self.inner.tree(target, region, frame)
    }
    fn act(
        &mut self,
        target: TargetBinding,
        element: &AxElement,
        action: &AxAction,
    ) -> Result<&'static str, String> {
        self.writes.borrow_mut().check(match action {
            AxAction::Insert(text) => Some(text),
            _ => None,
        })?;
        self.inner.act(target, element, action)
    }
}

fn guard(mut backends: Backends) -> (Backends, Rc<RefCell<Writes>>) {
    let writes = Rc::new(RefCell::new(Writes::default()));
    backends.input = Box::new(Checked {
        inner: backends.input,
        writes: writes.clone(),
    });
    backends.ax = Box::new(Checked {
        inner: backends.ax,
        writes: writes.clone(),
    });
    (backends, writes)
}

// Accept only the connector's fixed invocation. No automatic model approval,
// server launch, other network address, full screen or system-wide input.
fn validate(args: &[String]) -> Result<runner::Args, String> {
    let invalid = "invalid private background task";
    if args.len() != 10
        || args[0] != "--brain"
        || args[2] != "--mode"
        || args[3] != "background"
        || args[4] != "--private"
        || args[6] != "--seconds"
        || args[7] != "60"
        || args[8] != "--text"
    {
        return Err(invalid.into());
    }
    let app = &args[5];
    let port = args[1]
        .strip_prefix("ws://127.0.0.1:")
        .and_then(|s| s.strip_suffix("/v1/session"))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or(invalid)?;
    if port < 1024
        || args[1] != format!("ws://127.0.0.1:{port}/v1/session")
        || app.len() > 55
        || !app
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !app
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || app.to_ascii_lowercase().ends_with(".exe")
        || ["WindowsTerminal", "ApplicationFrameHost"]
            .iter()
            .any(|s| app.eq_ignore_ascii_case(s))
    {
        return Err(invalid.into());
    }
    runner::parse_args(args)
}

fn run(args: &[String]) -> Result<bool, String> {
    let a = validate(args)?;
    win::init()?;
    let target = win::find_target(&args[5])?;
    let (backends, writes) = guard(win::backends(Some(target), true)?);
    let monitor = win::monitor::Monitor::start()?;
    let hooks = RunHooks {
        target,
        user_events: Box::new(move || monitor.drain()),
        consent: Some(Gate::terminal(false).sharing(client::disclosure(&a))),
        owner_token: None,
    };
    let result = runner::run_with_output(client::CLIENT_NAME, &a, backends, hooks, |line| {
        println!("{line}")
    });
    if writes.borrow().stopped {
        return Ok(true);
    }
    result.map(|_| false).map_err(client::explain)
}

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["--license"] {
        print!("{}", include_str!("../../../../LICENSE"));
    } else {
        // Reserved exit status, independent of model-authored output.
        std::process::exit(match run(&args) {
            Ok(true) => 42,
            Ok(false) => 0,
            Err(error) => runner::exit_code(Err(error)),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use freefall_client_core::{fakes, runner::FAKE_TARGET as APP};

    fn text(s: &str) -> PlannedEvent {
        PlannedEvent::Unicode { text: s.into() }
    }

    #[test]
    fn both_routes_share_one_latch_per_task() {
        for ax_first in [false, true] {
            let (b, handles) = fakes::backends(Some(APP));
            let (mut b, state) = guard(b);
            let field = AxElement::default();
            let write = AxAction::Insert("28".into());
            if ax_first {
                b.ax.act(APP, &field, &write).unwrap();
                assert!(
                    b.input
                        .post(&[text("28")], Mode::Background, Some(APP))
                        .is_err()
                );
            } else {
                b.input
                    .post(&[text("28")], Mode::Background, Some(APP))
                    .unwrap();
                assert!(b.ax.act(APP, &field, &write).is_err());
            }
            assert!(state.borrow().stopped);
            assert!(b.ax.act(APP, &field, &AxAction::Press).is_err());
            assert!(
                b.input
                    .post(
                        &[PlannedEvent::KeyDown {
                            key: "enter".into()
                        }],
                        Mode::Background,
                        Some(APP)
                    )
                    .is_err()
            );
            assert_eq!(
                handles.posted.borrow().len() + handles.acted.borrow().len(),
                1
            );
        }
    }

    #[test]
    fn valid_repetitions_inside_one_string_and_distinct_writes() {
        let (b, handles) = fakes::backends(Some(APP));
        let (mut b, _) = guard(b);
        let mut post = |events: &[PlannedEvent]| b.input.post(events, Mode::Background, Some(APP));
        post(&[text("哈哈"), text("28")]).unwrap();
        assert!(post(&[text("X"), text("X")]).is_err());
        assert!(post(&[text("Y")]).is_err());
        assert_eq!(handles.posted.borrow().len(), 2);
    }

    #[test]
    fn fixed_invocation_only() {
        let args = "--brain ws://127.0.0.1:8765/v1/session --mode background --private Test-1 --seconds 60 --text 输入".split_whitespace().map(String::from).collect::<Vec<_>>();
        validate(&args).unwrap();
        for (idx, value) in [
            (1, "ws://example.org:8765/v1/session"),
            (1, "ws://127.0.0.1:80/v1/session"),
            (3, "drive"),
            (5, "../full"),
            (5, "WindowsTerminal"),
            (9, " "),
        ] {
            let mut bad = args.clone();
            bad[idx] = value.into();
            assert!(validate(&bad).is_err());
        }
        let mut bad = args;
        bad.push("--yes".into());
        assert!(validate(&bad).is_err());
    }
}
