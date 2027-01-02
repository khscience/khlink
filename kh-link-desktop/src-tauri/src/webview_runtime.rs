//! Recover a stale machine-wide WebView2 registration. Some Windows images
//! ship a newer runtime on disk than the version recorded by EdgeUpdate.
//! Leave healthy installations, user runtimes and managed choices to WebView2.
use std::path::{Path, PathBuf};
use winreg::RegKey;
use winreg::enums::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
};

const CLIENT: &str =
    r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const OVERRIDE: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";

fn version(name: &str) -> Option<[u32; 4]> {
    let mut parts = name.split('.');
    let mut out = [0; 4];
    for n in &mut out {
        let part = parts.next()?;
        *n = part.parse().ok()?;
        if part != n.to_string() {
            return None;
        }
    }
    (parts.next().is_none() && out[0] > 0).then_some(out)
}

fn regular(path: &Path, directory: bool) -> bool {
    use std::os::windows::fs::MetadataExt;
    const REPARSE_POINT: u32 = 0x400;
    path.symlink_metadata().is_ok_and(|m| {
        m.file_attributes() & REPARSE_POINT == 0 && if directory { m.is_dir() } else { m.is_file() }
    })
}

fn complete(folder: &Path) -> bool {
    regular(folder, true)
        && regular(&folder.join("msedgewebview2.exe"), false)
        && regular(&folder.join("msedge.dll"), false)
        && regular(&folder.join("EBWebView"), true)
        && regular(&folder.join("EBWebView/x64"), true)
        && regular(
            &folder.join("EBWebView/x64/EmbeddedBrowserWebView.dll"),
            false,
        )
}

fn replacement(root: &Path, pv: &str) -> Option<PathBuf> {
    let registered = version(pv)?;
    // Do not intervene on access errors, partial installs or a normal startup.
    if root.join(pv).try_exists().ok()? {
        return None;
    }
    root.read_dir()
        .ok()?
        .flatten()
        .filter_map(|item| {
            let value = version(item.file_name().to_str()?)?;
            let path = item.path();
            (value > registered && complete(&path)).then_some((value, path))
        })
        .max_by_key(|(v, _)| *v)
        .map(|(_, path)| path)
}

fn installed_replacement() -> Option<PathBuf> {
    if !cfg!(target_arch = "x86_64")
        || [
            OVERRIDE,
            "WEBVIEW2_RELEASE_CHANNELS",
            "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
    {
        return None;
    }
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let client = machine
        .open_subkey_with_flags(CLIENT, KEY_READ | KEY_WOW64_32KEY)
        .ok()?;
    let pv: String = client.get_value("pv").ok()?;
    version(&pv)?;
    let system = machine
        .open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion",
            KEY_READ | KEY_WOW64_64KEY,
        )
        .ok()?;
    // Use only the machine's protected Program Files tree. No PATH or user
    // supplied directory is searched for runtime executables.
    let mut root = PathBuf::from(
        system
            .get_value::<String, _>("ProgramFilesDir (x86)")
            .ok()?,
    );
    if !root.is_absolute() || !regular(&root, true) {
        return None;
    }
    for component in ["Microsoft", "EdgeWebView", "Application"] {
        root.push(component);
        if !regular(&root, true) {
            return None;
        }
    }
    let folder = replacement(&root, &pv)?;
    if user.open_subkey(CLIENT).is_ok() {
        return None;
    }
    for hive in [&machine, &user] {
        if hive
            .open_subkey(r"SOFTWARE\Policies\Microsoft\Edge\WebView2")
            .is_ok()
        {
            return None;
        }
    }
    Some(folder)
}

pub(super) fn prepare() {
    if let Some(folder) = installed_replacement() {
        // SAFETY: Windows only, before launching Tauri or any helper thread.
        // No change to the registry, system environment, or future logins.
        unsafe { std::env::set_var(OVERRIDE, folder) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn requires_canonical_four_part_versions() {
        assert_eq!(version("159.0.4402.78"), Some([159, 0, 4402, 78]));
        for invalid in [
            "0.0.0.0",
            "1",
            "1.0.2",
            "01.0.2.4",
            "+1.0.2.3",
            "1.2.3.4.5",
            "../159.0.0.1",
            "159.1.1.1-beta",
        ] {
            assert_eq!(version(invalid), None);
        }
    }

    #[test]
    fn recover_only_missing_registration_with_a_complete_newer_runtime() {
        let root = std::env::temp_dir().join(format!(
            "kh-webview-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir(&root).unwrap();
        let fixture = |name: &str| {
            let folder = root.join(name);
            fs::create_dir_all(folder.join("EBWebView/x64")).unwrap();
            for file in [
                "msedgewebview2.exe",
                "msedge.dll",
                "EBWebView/x64/EmbeddedBrowserWebView.dll",
            ] {
                fs::write(folder.join(file), b"fixture").unwrap();
            }
            folder
        };
        let old = fixture("99.0.0.1");
        let newest = fixture("159.0.4402.100");
        fixture("159.0.4402.78");
        let partial = fixture("160.0.0.1");
        fs::remove_file(partial.join("msedge.dll")).unwrap();
        assert_eq!(replacement(&root, "158.0.4370.61"), Some(newest));
        for pv in ["99.0.0.1", "160.0.0.1", "161.0.0.1", "0.0.0.0", "bad"] {
            assert_eq!(replacement(&root, pv), None);
        }
        assert!(old.is_dir());
        fs::remove_dir_all(root).unwrap();
    }
}
