/// JLine redraws the interactive prompt before a log line. The file logger
/// does not include that prompt. Keep the original text for the console.
pub(super) fn proxy_output(raw: &str) -> &str {
    let line = raw.trim_start_matches(['>', ' ', '\r', '\t']);
    if line.starts_with('[') { line } else { raw }
}

pub(super) fn proxy_players(raw: &str) -> Option<usize> {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^(?:\[\d{2}:\d{2}:\d{2}\] )?\[[^\[\]\r\n]*\bINFO\](?: \[com\.velocitypowered\.proxy\.console\.VelocityConsole\])?: (\d+) players? (?:is|are) currently connected to the proxy\.$",
        )
        .unwrap()
    });
    RE.captures(raw)?[1].parse().ok()
}
pub(super) fn tick_line(message: &str) -> bool {
    let s = message.strip_prefix("System chat: ").unwrap_or(message);
    [
        "Target tick rate:",
        "The game is ",
        "Average time per tick:",
        "Percentiles:",
    ]
    .iter()
    .any(|p| s.starts_with(p))
}
pub(super) fn tick_feedback(message: &str, paused: &mut bool) -> Option<f64> {
    let s = message.strip_prefix("System chat: ").unwrap_or(message);
    if s.starts_with("The game is ") {
        *paused = s.starts_with("The game is frozen") || s.starts_with("The game is sprinting")
    }
    if *paused {
        return None;
    }
    static AVG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Average time per tick:\s*(\d+(?:[.,]\d+)?)\s*ms\s*\(Target:\s*(\d+(?:[.,]\d+)?)\s*ms\)\s*$").unwrap()
    });
    let caps = AVG.captures(s)?;
    let tick: f64 = caps[1].replace(',', ".").parse().ok()?;
    let target: f64 = caps[2].replace(',', ".").parse().ok()?;
    (target >= 0.1 && tick.is_finite() && target.is_finite()).then(|| 1000. / tick.max(target))
}
use regex::Regex;
use std::{
    borrow::Cow,
    io::{self, BufRead},
    sync::LazyLock,
};

pub(super) fn clean(text: &str) -> Cow<'_, str> {
    static ESCAPES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]|(?i:§[0-9a-fk-orx])").unwrap());
    ESCAPES.replace_all(text, "")
}

pub(super) fn console_lines(
    mut input: impl BufRead,
    mut consume: impl FnMut(&str),
) -> io::Result<()> {
    let mut buffer = Vec::with_capacity(1024);
    let mut clipped = false;
    loop {
        let chunk = input.fill_buf()?;
        let eof = chunk.is_empty();
        let newline = chunk.iter().position(|&b| b == b'\n');
        let n = newline.unwrap_or(chunk.len());
        let take = n.min(8192 - buffer.len());
        buffer.extend_from_slice(&chunk[..take]);
        clipped |= n > take;
        input.consume(n + usize::from(newline.is_some()));
        if newline.is_some() || eof {
            if clipped {
                buffer.extend_from_slice("…".as_bytes());
            }
            let line = String::from_utf8_lossy(&buffer);
            let line = line.trim_end_matches('\r');
            if !line.trim().is_empty() {
                consume(line);
            }
            if eof {
                return Ok(());
            }
            buffer.clear();
            clipped = false;
        }
    }
}

pub(super) fn message(line: &str) -> &str {
    static PREFIX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\[[^\r\n]*?\b(?:INFO|WARN|ERROR)\](?::\s*|\s+)").unwrap());
    let line = PREFIX
        .find(line)
        .map_or(line, |m| &line[m.end()..])
        .trim_start();
    line.strip_prefix("(Minecraft)")
        .unwrap_or(line)
        .trim_start()
}

pub(super) fn ready(message: &str) -> bool {
    static READY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^Done \([0-9]+(?:[.,][0-9]+)?s\)! For help, type (?:"help"|help)\s*$"#)
            .unwrap()
    });
    READY.is_match(message)
}

pub(super) fn proxy_ready(message: &str) -> bool {
    static READY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:\[com\.velocitypowered\.proxy\.Velocity\]:\s+)?Done \([0-9]+(?:[.,][0-9]+)?\s*s\)!\s*$").unwrap()
    });
    READY.is_match(message)
}

pub(super) fn listening(message: &str) -> bool {
    static LISTEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:\[com\.velocitypowered\.proxy\.network\.ConnectionManager\]:\s+)?Listening on .+:\d+\s*$").unwrap()
    });
    LISTEN.is_match(message)
}

pub(super) fn restarting(message: &str) -> bool {
    static RESTART: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(?:Server is restarting\b|\[RestartCommand\]|Startup script.*does not exist)",
        )
        .unwrap()
    });
    RESTART.is_match(message)
}

pub(super) fn stopping(message: &str) -> bool {
    matches!(message.trim_end(), "Stopping server" | "Stopping server...")
}

pub(super) fn flush_unsupported(message: &str) -> bool {
    message.starts_with("Usage: /save-all")
        || message.starts_with("Wrong usage: /save-all")
        || message.contains("save-all flush<--[HERE]")
}

pub(super) fn player_join(message: &str) -> Option<&str> {
    player(message, " joined the game")
}

pub(super) fn player_leave(message: &str) -> Option<&str> {
    player(message, " left the game")
}

fn player<'a>(message: &'a str, suffix: &str) -> Option<&'a str> {
    // Minecraft 26 logs join and leave messages as "System chat: <name> joined the game".
    let message = message.strip_prefix("System chat: ").unwrap_or(message);
    let name = message.strip_suffix(suffix)?;
    player_name(name).then_some(name)
}
fn player_name(name: &str) -> bool {
    (1..=16).contains(&name.len()) && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}
pub(super) fn roster(message: &str) -> Option<(usize, Vec<String>)> {
    static LIST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^There are (\d{1,7}) (?:of a max of|out of (?:a )?maximum) \d+ players online:\s*(.*)$").unwrap()
    });
    let caps = LIST.captures(message.strip_prefix("System chat: ").unwrap_or(message))?;
    let count = caps[1].parse().ok()?;
    if count > 1_000_000 {
        return None;
    }
    let mut names = vec![];
    for name in caps[2].split(',').map(str::trim).filter(|n| player_name(n)) {
        if names.len() < count && !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }
    Some((count, names))
}

pub(super) fn max_players(message: &str) -> Option<u64> {
    static CAPACITY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^There are \d+ (?:of a max of|out of (?:a )?maximum) (\d+) players")
            .unwrap()
    });
    CAPACITY.captures(message.strip_prefix("System chat: ").unwrap_or(message))?[1]
        .parse()
        .ok()
        .filter(|n| *n <= 1_000_000)
}

fn stats_message(message: &str) -> &str {
    if let Some(after_prefix) = message
        .strip_prefix('[')
        .and_then(|line| line.split_once("] ").map(|(_, rest)| rest))
    {
        return after_prefix;
    }
    message
}

pub(super) fn tps_header(message: &str) -> bool {
    stats_message(message).starts_with("TPS from last ")
}

pub(super) fn tps(message: &str, following_header: bool) -> Option<f64> {
    static VALUE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*\*?([0-9]+(?:[.,][0-9]+)?)").unwrap());
    let stats = stats_message(message);
    let readings = if stats.starts_with("TPS from last ") {
        stats.split_once(':')?.1
    } else if following_header {
        stats
    } else {
        return None;
    };
    VALUE.captures(readings)?[1].replace(',', ".").parse().ok()
}

pub(super) fn unknown_command(message: &str) -> bool {
    message.starts_with("Unknown command. Type \"/help\" for help.")
        || message.starts_with("Unknown or incomplete command, see below for error")
}

pub(super) fn internal_stats(message: &str, reading_tps: bool) -> bool {
    if unknown_command(message) {
        return true;
    }
    let stats = stats_message(message);
    reading_tps
        || [
            "Showing TPS for",
            "TPS from last ",
            "Tick durations",
            "CPU usage",
            "> tps",
        ]
        .iter()
        .any(|prefix| stats.starts_with(prefix))
}

pub(super) fn memory(message: &str) -> Option<(Option<u64>, Option<u64>)> {
    static USAGE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(?:Current Memory Usage|Memory usage):\s*([\d,]+)\s*MB(?:\s*/\s*([\d,]+)\s*MB)?",
        )
        .unwrap()
    });
    static FREE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^Free memory:\s*([\d,]+)\s*MB\s*/\s*Total:\s*([\d,]+)\s*MB\s*/\s*Max:\s*([\d,]+)\s*MB").unwrap()
    });
    static ALLOCATED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^Allocated memory:\s*([\d,]+)\s*MB").unwrap());
    static MAX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bMax memory:\s*([\d,]+)\s*MB").unwrap());
    let number = |value: &str| value.replace(',', "").parse::<u64>().ok();
    if let Some(usage) = USAGE.captures(message) {
        return Some((
            number(&usage[1]),
            usage.get(2).and_then(|x| number(x.as_str())),
        ));
    }
    if let Some(free) = FREE.captures(message) {
        return Some((
            Some(number(&free[2])?.saturating_sub(number(&free[1])?)),
            number(&free[3]),
        ));
    }
    if let Some(allocated) = ALLOCATED.captures(message) {
        return Some((
            number(&allocated[1]),
            MAX.captures(message).and_then(|x| number(&x[1])),
        ));
    }
    if message.starts_with("Max memory:") {
        return Some((None, number(&MAX.captures(message)?[1])));
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum BackupSave {
    #[default]
    Idle,
    Disabling,
    Flushing,
    Frozen,
    Failed,
    Resuming,
    Resumed,
}

impl BackupSave {
    pub(super) fn observe(&mut self, message: &str) {
        // Newer Paper prefixes command feedback with "System chat: ". Player chat always starts with "<".
        let message = message.strip_prefix("System chat: ").unwrap_or(message);
        *self = match *self {
            Self::Disabling
                if matches!(
                    message,
                    "Automatic saving is now disabled"
                        | "Saving is already turned off"
                        | "Turned off world auto-saving"
                ) =>
            {
                Self::Flushing
            }
            Self::Flushing if matches!(message, "Saved the game" | "Saved the world") => {
                Self::Frozen
            }
            Self::Resuming
                if matches!(
                    message,
                    "Automatic saving is now enabled"
                        | "Saving is already turned on"
                        | "Turned on world auto-saving"
                ) =>
            {
                Self::Resumed
            }
            phase => phase,
        };
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn joins_and_leaves_are_read_with_and_without_the_system_chat_prefix() {
        assert_eq!(player_join("Steve joined the game"), Some("Steve"));
        assert_eq!(
            player_join("System chat: yoleiyyo joined the game"),
            Some("yoleiyyo")
        );
        assert_eq!(
            player_leave("System chat: yoleiyyo left the game"),
            Some("yoleiyyo")
        );
        assert_eq!(player_join("<Alex> Bob joined the game"), None);
    }
    use super::*;
    use std::io::BufReader;

    #[test]
    fn caps_long_console_fragments_and_resumes_at_newline() {
        let mut lines = vec![];
        let raw = format!("{}\nready\n", "a".repeat(1_000_000));
        console_lines(BufReader::with_capacity(512, raw.as_bytes()), |s| {
            lines.push(s.to_string())
        })
        .unwrap();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].ends_with('…') && lines[0].len() < 8200);
        assert_eq!(lines[1], "ready");
    }

    #[test]
    fn velocity_reads_console_prompts_and_ignores_chat_and_unrelated_loggers() {
        let count = |s: &str| proxy_players(proxy_output(&clean(s)));
        assert_eq!(
            count(
                "> [08:22:52 INFO]: \x1b[93m\x1b[92m0\x1b[93m players are currently connected to the proxy.\x1b[0m"
            ),
            Some(0)
        );
        assert_eq!(
            count("> \r  \r[10:33:21 INFO]: 1 player is currently connected to the proxy."),
            Some(1)
        );
        assert_eq!(
            count(
                "[08:22:52] [Velocity - Task Executor #0/INFO] [com.velocitypowered.proxy.console.VelocityConsole]: 5 players are currently connected to the proxy."
            ),
            Some(5)
        );
        assert_eq!(
            count("[12:00:02 INFO]: 9 players are currently connected to the proxy."),
            Some(9)
        );
        for prefix in [
            "[12:00:02 WARN]: ",
            "[12:00:02 INFO] [SomePlugin]: ",
            "[12:00:02 INFO]: <Player> ",
            "[12:00:02 INFO]: [12:00:02 INFO]: ",
        ] {
            assert_eq!(
                count(&format!(
                    "{prefix}9 players are currently connected to the proxy."
                )),
                None
            );
        }
    }

    #[test]
    fn distinguishes_loader_progress_from_real_readiness() {
        assert!(!ready("Done (2.31s)!"));
        assert!(ready(message(
            r#"[14:03:54] [Server thread/INFO] (Minecraft) Done (4.265s)! For help, type "help""#
        )));
        assert!(listening(message(
            "[10:40:51 INFO] [com.velocitypowered.proxy.network.ConnectionManager]: Listening on /127.0.0.1:25577"
        )));
        assert!(proxy_ready(
            "[com.velocitypowered.proxy.Velocity]: Done (1,51 s)!"
        ));
        assert!(!proxy_ready("[SomePlugin]: Done (0.0s)!"));
        assert_eq!(
            tick_feedback(
                "Average time per tick: 59.0 ms (Target: 50.0 ms)",
                &mut false
            ),
            Some(1000. / 59.)
        );
    }

    #[test]
    fn reads_chunked_utf8_and_unterminated_final_line() {
        let mut lines = Vec::new();
        let input = BufReader::with_capacity(2, "first\r\n\n⚡ ready\nlast".as_bytes());
        console_lines(input, |line| lines.push(line.to_owned())).unwrap();
        assert_eq!(lines, ["first", "⚡ ready", "last"]);
    }

    #[test]
    fn chat_cannot_drive_ready_restart_or_save_transitions() {
        let chat = message("[00:00:00 INFO]: <Player> Server is restarting");
        assert!(!restarting(chat));
        assert!(restarting(message(
            "[00:00:00 INFO]: [RestartCommand] stopping"
        )));
        assert!(ready(message(
            "[Server thread/INFO]: Done (3s)! For help, type help"
        )));
        assert!(!ready(message("[Server thread/INFO]: <Player> Done (3s)!")));
        assert!(stopping(message("[Server thread/INFO]: Stopping server")));
        assert!(!stopping(message(
            "[Server thread/INFO]: <Player> Stopping server"
        )));

        let mut save = BackupSave::Disabling;
        save.observe("Saved the game"); // Prior automatic save.
        assert_eq!(save, BackupSave::Disabling);
        save.observe("Automatic saving is now disabled");
        save.observe("<Player> Saved the game");
        assert_eq!(save, BackupSave::Flushing);
        save.observe("Saved the game");
        assert_eq!(save, BackupSave::Frozen);
        save = BackupSave::Resuming;
        save.observe("<Player> Automatic saving is now enabled");
        assert_eq!(save, BackupSave::Resuming);
        save.observe("Turned on world auto-saving");
        assert_eq!(save, BackupSave::Resumed);
        save = BackupSave::Disabling;
        save.observe("System chat: Automatic saving is now disabled");
        assert_eq!(save, BackupSave::Flushing);
    }

    #[test]
    fn reconciles_online_roster_without_counting_chat() {
        assert_eq!(
            roster("There are 3 of a max of 20 players online: Tess, Tess, Bob"),
            Some((3, vec!["Tess".into(), "Bob".into()]))
        );
        assert!(roster("<Tess> There are 0 of a max of 20 players online: ").is_none());
        assert_eq!(
            roster("System chat: There are 0 of a max of 20 players online:"),
            Some((0, vec![]))
        );
        assert!(player_join("<Steve> joined the game").is_none());
    }
    #[test]
    fn parses_paper_spark_and_grouped_memory_without_hiding_chat() {
        assert_eq!(
            tps(
                &clean("TPS from last 1m, 5m, 15m: \x1b[32m*§a19.9\x1b[0m, 20.0"),
                false
            ),
            Some(19.9)
        );
        assert!(tps_header("[⚡] TPS from last 5s, 10s, 1m, 5m, 15m:"));
        assert_eq!(tps("[⚡] *19,95, *20,00", true), Some(19.95));
        assert!(!internal_stats("<Player> 1.0, 2.0, 3.0", false));
        assert_eq!(
            memory("Free memory: 512 MB / Total: 2,048 MB / Max: 4,096 MB"),
            Some((Some(1536), Some(4096)))
        );
        assert_eq!(
            max_players("There are 3 of a max of 48 players online"),
            Some(48)
        );
    }
}
