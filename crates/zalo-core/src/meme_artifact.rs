use std::time::{Duration, SystemTime, UNIX_EPOCH};

const PICK: &str = "MEME_IMAGE_PICK_REQUIRED";
const INVALID: &str = "MEME_IMAGE_OUTPUT";
const UNAVAILABLE: &str = "MEME_IMAGE_UNAVAILABLE";
#[cfg(windows)]
const LIMIT: u64 = 8 * 1024 * 1024;
#[cfg(windows)]
const CLOCK_SLACK: Duration = Duration::from_secs(2);

pub(super) fn read_meme_artifact(
    session_id: &str,
    output: &str,
    started_at: SystemTime,
) -> anyhow::Result<Vec<u8>> {
    if output.len() > 16 * 1024 {
        anyhow::bail!(INVALID);
    }
    let hint = output.to_ascii_lowercase();
    if !hint.contains("file:") || ![".jpg", ".jpeg", ".png"].iter().any(|s| hint.contains(s)) {
        anyhow::bail!(UNAVAILABLE);
    }
    #[cfg(windows)]
    if let Ok(home) = std::env::var("USERPROFILE") {
        return verified_image(&home, session_id, output.trim(), started_at)
            .map_err(|code| anyhow::anyhow!(code));
    }
    let _ = (session_id, started_at);
    anyhow::bail!(PICK)
}

#[cfg(any(windows, test))]
fn safe_component(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device_number = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        && !matches!(stem.as_str(), "AUX" | "CON" | "PRN" | "NUL")
        // Windows also treats superscript 1, 2 and 3 as device digits.
        && !device_number.is_some_and(|n| {
            matches!(n, "¹" | "²" | "³") || (n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        })
}

#[cfg(any(windows, test))]
fn valid_session_uuid(session: &str) -> bool {
    session.len() == 36
        && session.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        && session.bytes().any(|b| b != b'0' && b != b'-')
}

#[cfg(any(windows, test))]
fn extract_single_file_uri(output: &str) -> Option<&str> {
    let lower = output.to_ascii_lowercase();
    if lower.contains("http://") || lower.contains("https://") {
        return None;
    }
    let mut found: Option<&str> = None;
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("file:///") {
        let start = pos + rel;
        let rest = &output[start..];
        let end_rel = rest
            .find(|c: char| {
                c.is_whitespace() || matches!(c, '`' | ')' | '>' | '"' | '\'' | ',' | ';' | ']')
            })
            .unwrap_or(rest.len());
        let uri = rest[..end_rel].trim_end_matches('.');
        if uri.len() <= "file:///".len() {
            return None;
        }
        match found {
            None => found = Some(uri),
            Some(prev) if prev.to_lowercase() == uri.to_lowercase() => {}
            Some(_) => return None,
        }
        pos = start + end_rel.max("file:///".len());
    }
    found
}

#[cfg(any(windows, test))]
fn decode_uri_segment(seg: &str) -> Option<String> {
    let bytes = seg.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = bytes.get(i + 1).copied()?;
            let lo = bytes.get(i + 2).copied()?;
            let hex = [hi, lo];
            let s = std::str::from_utf8(&hex).ok()?;
            let val = u8::from_str_radix(s, 16).ok()?;
            if matches!(val, b'/' | b'\\' | 0) || val < 0x20 || val == 0x7f {
                return None;
            }
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).ok()?;
    if decoded.chars().any(char::is_control) {
        return None;
    }
    Some(decoded)
}

#[cfg(any(windows, test))]
fn validate_home(home: &str) -> Option<(&str, Vec<&str>)> {
    let trimmed = home.trim_end_matches('\\');
    let drive = trimmed.as_bytes().first().copied()?;
    if !drive.is_ascii_alphabetic() || trimmed.get(1..3)? != ":\\" {
        return None;
    }
    let rest = &trimmed[3..];
    if rest.is_empty() {
        return None;
    }
    let parts: Vec<&str> = rest.split('\\').collect();
    if !parts.iter().all(|p| safe_component(p)) {
        return None;
    }
    Some((trimmed, parts))
}

#[cfg(any(windows, test))]
fn verified_path_with_alt_home(
    home: &str,
    alt_home: Option<&str>,
    session: &str,
    output: &str,
) -> Option<(usize, String)> {
    if !valid_session_uuid(session) {
        return None;
    }
    let (clean_home, home_parts) = validate_home(home)?;
    let uri = extract_single_file_uri(output)?;
    let rest = uri.get("file:///".len()..)?;
    if rest.contains(['?', '#', '\\']) {
        return None;
    }
    let segments: Vec<&str> = rest.split('/').collect();
    // Minimum: <drive>/.gemini/antigravity-cli/brain/<session>/<name>
    if segments.len() < 6 {
        return None;
    }
    let drive_seg = decode_uri_segment(segments[0])?;
    if drive_seg.len() != 2 || drive_seg.as_bytes()[1] != b':' {
        return None;
    }
    let file_name = *segments.last()?;
    if file_name.is_empty()
        || file_name.len() > 160
        || file_name.contains(['/', '\\', '%', '?', '#'])
        || file_name.contains("..")
    {
        return None;
    }
    let (stem, ext) = file_name.rsplit_once('.')?;
    if stem.is_empty()
        || !stem.as_bytes()[0].is_ascii_alphanumeric()
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || !matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg")
        || !safe_component(stem)
        || !safe_component(file_name)
    {
        return None;
    }

    let uri_parent_raw = &segments[1..segments.len() - 1];
    let mut uri_parent_decoded = Vec::with_capacity(uri_parent_raw.len());
    for seg in uri_parent_raw {
        let lower = seg.to_ascii_lowercase();
        if lower.contains("%2f") || lower.contains("%5c") {
            return None;
        }
        uri_parent_decoded.push(decode_uri_segment(seg)?);
    }

    let matches_home = |candidate: &str| -> bool {
        let Some((cand_clean, cand_parts)) = validate_home(candidate) else {
            return false;
        };
        if !cand_clean.as_bytes()[0].eq_ignore_ascii_case(&drive_seg.as_bytes()[0]) {
            return false;
        }
        let expected_len = cand_parts.len() + 4;
        if uri_parent_decoded.len() != expected_len {
            return false;
        }
        for (i, part) in cand_parts.iter().enumerate() {
            if uri_parent_decoded[i].to_lowercase() != part.to_lowercase() {
                return false;
            }
        }
        let tail = &uri_parent_decoded[cand_parts.len()..];
        tail[0].eq_ignore_ascii_case(".gemini")
            && tail[1].eq_ignore_ascii_case("antigravity-cli")
            && tail[2].eq_ignore_ascii_case("brain")
            && tail[3].eq_ignore_ascii_case(session)
    };

    if !matches_home(clean_home) && !alt_home.is_some_and(matches_home) {
        return None;
    }

    let local_path = format!("{clean_home}\\.gemini\\antigravity-cli\\brain\\{session}\\{file_name}");
    Some((home_parts.len(), local_path))
}

#[cfg(test)]
fn verified_path(home: &str, session: &str, output: &str) -> Option<String> {
    verified_path_with_alt_home(home, None, session, output).map(|(_, path)| path)
}

#[cfg(windows)]
fn verified_image(
    home: &str,
    session: &str,
    output: &str,
    started_at: SystemTime,
) -> Result<Vec<u8>, &'static str> {
    let long_home = local::long_path_name(home);
    let (home_components, path) =
        verified_path_with_alt_home(home, long_home.as_deref(), session, output).ok_or(PICK)?;
    let bytes = local::read(&path, home_components, started_at).ok_or(PICK)?;
    let valid = if path.to_ascii_lowercase().ends_with(".png") {
        bytes.starts_with(b"\x89PNG\r\n\x1a\n")
    } else {
        bytes.starts_with(&[0xff, 0xd8, 0xff])
    };
    if !valid {
        return Err(INVALID);
    }
    Ok(bytes)
}

#[cfg(windows)]
mod local {
    use super::{SystemTime, CLOCK_SLACK, LIMIT, UNIX_EPOCH};
    use std::ffi::c_void;
    use std::fs::{File, OpenOptions};
    use std::io::Read;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::ptr::{null, null_mut};

    const SHARE_READ: u32 = 1;
    const SHARE_WRITE: u32 = 2;
    const READ_ATTRIBUTES_SYNC: u32 = 0x0010_0080;
    const TRAVERSE: u32 = 0x20;
    const READ_DATA: u32 = 1;
    const NO_REPARSE: u32 = 0x1000;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const SYNCHRONOUS_NONALERT: u32 = 0x20;
    const DIRECTORY: u32 = 1;
    const NON_DIRECTORY: u32 = 0x40;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    // Reparse point, device, offline, recall-on-open and recall-on-data-access.
    const UNSAFE_ATTRIBUTES: u32 = 0x400 | 0x40 | 0x1000 | 0x40000 | 0x400000;

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        capacity: u16,
        buffer: *const u16,
    }
    #[repr(C)]
    struct ObjectAttributes {
        length: u32,
        root: RawHandle,
        name: *const UnicodeString,
        attributes: u32,
        security: *const c_void,
        qos: *const c_void,
    }
    #[repr(C)]
    #[derive(Default)]
    struct FileStandardInfo {
        allocation: i64,
        length: i64,
        links: u32,
        deleting: u8,
        directory: u8,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtOpenFile(
            handle: *mut RawHandle,
            access: u32,
            attrs: *const ObjectAttributes,
            status: *mut [usize; 2],
            sharing: u32,
            options: u32,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetFinalPathNameByHandleW(file: RawHandle, out: *mut u16, size: u32, flags: u32) -> u32;
        fn GetLongPathNameW(short: *const u16, long: *mut u16, size: u32) -> u32;
        fn GetFileInformationByHandleEx(
            file: RawHandle,
            class: i32,
            info: *mut FileStandardInfo,
            size: u32,
        ) -> i32;
    }

    pub(super) fn long_path_name(path: &str) -> Option<String> {
        let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let mut out = [0u16; 512];
        // SAFETY: wide is NUL-terminated and out is writable for out.len() UTF-16 units.
        let n = unsafe { GetLongPathNameW(wide.as_ptr(), out.as_mut_ptr(), out.len() as u32) }
            as usize;
        if n == 0 || n >= out.len() {
            return None;
        }
        String::from_utf16(&out[..n]).ok()
    }

    // NtOpenFile opens a single name relative to an already pinned directory. A full
    // path CreateFileW with OPEN_REPARSE_POINT would still follow intermediate links.
    fn child(parent: &File, name: &str, dir: bool) -> Option<File> {
        let units: Vec<u16> = name.encode_utf16().collect();
        let length: u16 = (units.len() * 2).try_into().ok()?;
        let component = UnicodeString {
            length,
            capacity: length,
            buffer: units.as_ptr(),
        };
        let attrs = ObjectAttributes {
            length: size_of::<ObjectAttributes>() as u32,
            root: parent.as_raw_handle(),
            name: &component,
            attributes: NO_REPARSE,
            security: null(),
            qos: null(),
        };
        let mut handle = null_mut();
        let mut status = [0usize; 2];
        // SAFETY: name, root, and both output buffers live for this synchronous call.
        let result = unsafe {
            NtOpenFile(
                &mut handle,
                READ_ATTRIBUTES_SYNC | if dir { TRAVERSE } else { READ_DATA },
                &attrs,
                &mut status,
                if dir { SHARE_READ | SHARE_WRITE } else { SHARE_READ },
                OPEN_REPARSE_POINT
                    | SYNCHRONOUS_NONALERT
                    | if dir { DIRECTORY } else { NON_DIRECTORY },
            )
        };
        if result != 0 || handle.is_null() {
            return None;
        }
        // SAFETY: NtOpenFile returned a new, exclusively owned file handle.
        Some(unsafe { File::from_raw_handle(handle) })
    }

    fn final_path(file: &File, dir: bool) -> Option<String> {
        let meta = file.metadata().ok()?;
        if meta.file_attributes() & UNSAFE_ATTRIBUTES != 0
            || meta.is_dir() != dir
            || meta.is_file() == dir
        {
            return None;
        }
        let mut out = [0u16; 512];
        // SAFETY: out is writable for the specified number of UTF-16 units.
        let n = unsafe {
            GetFinalPathNameByHandleW(file.as_raw_handle(), out.as_mut_ptr(), out.len() as u32, 0)
        } as usize;
        if n == 0 || n >= out.len() {
            return None;
        }
        String::from_utf16(&out[..n]).ok()
    }

    fn eq_path_ci(a: &str, b: &str) -> bool {
        if a.is_ascii() && b.is_ascii() {
            a.eq_ignore_ascii_case(b)
        } else {
            a.to_lowercase() == b.to_lowercase()
        }
    }

    fn strip_prefix_ci<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
        if path.is_ascii() && prefix.is_ascii() {
            if path.len() >= prefix.len() && path[..prefix.len()].eq_ignore_ascii_case(prefix) {
                Some(&path[prefix.len()..])
            } else {
                None
            }
        } else {
            let p_lower = path.to_lowercase();
            let pref_lower = prefix.to_lowercase();
            if !p_lower.starts_with(&pref_lower) {
                return None;
            }
            let pref_chars = prefix.chars().count();
            let mut indices = path.char_indices();
            if let Some((byte_idx, _)) = indices.nth(pref_chars) {
                Some(&path[byte_idx..])
            } else if path.chars().count() == pref_chars {
                Some("")
            } else {
                None
            }
        }
    }

    fn stamp(
        file: &File,
        expected: &str,
        earliest: SystemTime,
        latest: SystemTime,
    ) -> Option<(u64, SystemTime, SystemTime)> {
        let actual = final_path(file, false)?;
        if !eq_path_ci(&actual, expected) {
            return None;
        }
        let mut info = FileStandardInfo::default();
        // SAFETY: FileStandardInfo (class 1) uses the C layout defined above.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                1,
                &mut info,
                size_of::<FileStandardInfo>() as u32,
            )
        };
        if ok == 0
            || info.links != 1
            || info.deleting != 0
            || info.directory != 0
            || !(1..=LIMIT as i64).contains(&info.length)
        {
            return None;
        }
        let meta = file.metadata().ok()?;
        let created = meta.created().ok()?;
        let written = meta.modified().ok()?;
        if meta.len() != info.length as u64
            || created < earliest
            || written < earliest
            || created > latest
            || written > latest
        {
            return None;
        }
        Some((meta.len(), created, written))
    }

    pub(super) fn read(path: &str, home_components: usize, start: SystemTime) -> Option<Vec<u8>> {
        let root = &path[..3];
        let drive: Vec<_> = root.encode_utf16().chain([0]).collect();
        // SAFETY: drive contains exactly a DOS drive root and a NUL terminator.
        if unsafe { GetDriveTypeW(drive.as_ptr()) } != 3 {
            return None;
        }
        let expected_root = format!(r"\\?\{root}");
        let volume = OpenOptions::new()
            .read(true)
            .access_mode(READ_ATTRIBUTES_SYNC | TRAVERSE)
            .share_mode(SHARE_READ | SHARE_WRITE)
            .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
            .open(root)
            .ok()?;
        let mut actual_prefix = final_path(&volume, true)?;
        if !eq_path_ci(&actual_prefix, &expected_root) {
            return None;
        }
        let mut pinned = vec![volume];
        let mut components = path[3..].split('\\');
        let basename = components.next_back()?;
        for (idx, part) in components.enumerate() {
            let dir = child(pinned.last()?, part, true)?;
            let dir_path = final_path(&dir, true)?;
            if idx < home_components {
                let remainder = strip_prefix_ci(&dir_path, &actual_prefix)?;
                if remainder.is_empty() || remainder.contains('\\') {
                    return None;
                }
            } else {
                let expected = format!("{actual_prefix}{part}");
                if !eq_path_ci(&dir_path, &expected) {
                    return None;
                }
            }
            actual_prefix = format!("{dir_path}\\");
            pinned.push(dir);
        }
        let earliest = start.checked_sub(CLOCK_SLACK).unwrap_or(UNIX_EPOCH);
        let latest = SystemTime::now() + CLOCK_SLACK;
        let session = pinned.last()?;
        let created = session.metadata().ok()?.created().ok()?;
        if created < earliest || created > latest {
            return None;
        }
        let file = child(session, basename, false)?;
        let expected_file = format!("{actual_prefix}{basename}");
        let before = stamp(&file, &expected_file, earliest, latest)?;
        let mut bytes = vec![0; before.0 as usize];
        (&file).read_exact(&mut bytes).ok()?;
        if before != stamp(&file, &expected_file, earliest, SystemTime::now() + CLOCK_SLACK)? {
            return None;
        }
        Some(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "fd48f656-9aa5-46b2-a2cd-42995adea978";
    const HOME: &str = r"C:\Users\Test User";

    fn prefix() -> String {
        format!("file:///C:/Users/Test%20User/.gemini/antigravity-cli/brain/{ID}/")
    }

    #[test]
    fn binds_only_one_exact_name_to_the_trusted_session() {
        let prefix = prefix();
        for image in [
            "generated_result-123.jpg",
            "abc_2.jpeg",
            "img.png",
            "CAPY.PNG",
            "capy.v2.png",
        ] {
            assert_eq!(
                verified_path(HOME, ID, &format!("{prefix}{image}")),
                Some(format!(
                    "{HOME}\\.gemini\\antigravity-cli\\brain\\{ID}\\{image}"
                ))
            );
        }
        // Markdown links, backticks, prose wrappers, lowercase drive, and encoded colon
        let img = format!("{prefix}capybara.png");
        for wrapped in [
            format!("[capybara.png]({img})"),
            format!("`{img}`"),
            format!("Result: {img}."),
            format!("[{img}]({img})"),
            img.replace("file:///C:/", "file:///c:/"),
            img.replace("file:///C:/", "file:///C%3A/"),
        ] {
            assert_eq!(
                verified_path(HOME, ID, &wrapped),
                Some(format!(
                    "{HOME}\\.gemini\\antigravity-cli\\brain\\{ID}\\capybara.png"
                )),
                "{wrapped:?}"
            );
        }
        // Unicode (Vietnamese) profile path: literal UTF-8, lowercase & uppercase hex
        let vn_home = r"C:\Users\Phượng";
        let expected_vn = format!("{vn_home}\\.gemini\\antigravity-cli\\brain\\{ID}\\meo.png");
        for vn_uri in [
            format!("file:///C:/Users/Phượng/.gemini/antigravity-cli/brain/{ID}/meo.png"),
            format!(
                "file:///C:/Users/Ph%C6%B0%E1%BB%A3ng/.gemini/antigravity-cli/brain/{ID}/meo.png"
            ),
            format!(
                "file:///C:/Users/Ph%c6%b0%e1%bb%a3ng/.gemini/antigravity-cli/brain/{ID}/meo.png"
            ),
        ] {
            assert_eq!(
                verified_path(vn_home, ID, &vn_uri),
                Some(expected_vn.clone()),
                "{vn_uri:?}"
            );
        }
        // Short 8.3 vs long path alt_home matching
        assert_eq!(
            verified_path_with_alt_home(
                r"C:\Users\RUNNER~1",
                Some(r"C:\Users\runneradmin"),
                ID,
                &format!("file:///C:/Users/runneradmin/.gemini/antigravity-cli/brain/{ID}/a.png")
            )
            .map(|(_, p)| p),
            Some(format!(
                r"C:\Users\RUNNER~1\.gemini\antigravity-cli\brain\{ID}\a.png"
            ))
        );
        let uri = format!("{prefix}x.png");
        for other in [
            uri.replace(ID, "2e13857b-d36c-471c-8c51-791252829bc7"),
            uri.replace("Test%20User", "Another"),
            uri.replace("file:///C:/", "file://host/C:/"),
            uri.replace("C:/", "D:/"),
            uri.replace("/brain/", "/brain%2f"),
            uri.replace("file:", "https:"),
            uri.replace("file:///", ""),
            format!("{uri}\n{}", uri.replace("x.png", "y.png")),
            format!("{uri} https://example.com/a.png"),
        ] {
            assert!(verified_path(HOME, ID, &other).is_none(), "{other:?}");
        }
    }

    #[test]
    fn rejects_aliases_devices_streams_and_noncanonical_file_names() {
        for name in [
            "../a.png",
            "sub/x.jpg",
            "sub\\x.jpg",
            "..%2fa.jpg",
            "%2e%2e%5ca.jpg",
            "C:a.jpg",
            "foo:stream.png",
            "CON.jpeg",
            "aux.jpg",
            "COM9.png",
            "lpt1.png",
            "NUL.jpg",
            "CONOUT$.jpg",
            "image.png.exe",
            "x.png?y",
            "x.png#y",
            "x\0.jpg",
            "x\r\nx.png",
            ".png",
            ".dot.jpg",
            "~1.jpg",
            "a b.jpg",
            "한.jpg",
            "x.webp",
            "x.svg",
            "x.gif",
            "a..b.png",
        ] {
            assert!(
                verified_path(HOME, ID, &format!("{}{name}", prefix())).is_none(),
                "{name:?}"
            );
        }
        assert!(verified_path(HOME, ID, &format!("{}{}.jpg", prefix(), "x".repeat(161))).is_none());
    }

    #[test]
    fn rejects_unsafe_roots_and_invalid_session_ids_even_when_hint_matches() {
        for alias in ["com¹", "LPT².test", "Com³", "x.jpg."] {
            assert!(!safe_component(alias));
        }
        for root in [
            r"\\host\share",
            r"\\?\C:\root",
            r"C:relative",
            r"C:\Users\..\Other",
            r"C:\Users\A:stream",
            r"C:\Users\A.",
        ] {
            let uri = format!(
                "file:///{}/.gemini/antigravity-cli/brain/{ID}/x.png",
                root.replace('\\', "/")
            );
            assert!(verified_path(root, ID, &uri).is_none());
        }
        for id in [
            "",
            "..",
            "fd48f656/9aa5-46b2-a2cd-42995adea978",
            "fd48f656-9aa5-46b2-a2cd-42995adea97Z",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(verified_path(HOME, id, &(prefix().replace(ID, id) + "x.png")).is_none());
        }
    }

    #[test]
    fn malformed_or_missing_output_errors_do_not_expose_model_text() {
        for (output, expected) in [
            ("UNAVAILABLE".to_string(), UNAVAILABLE),
            ("x".repeat(16385), INVALID),
        ] {
            assert_eq!(
                read_meme_artifact(ID, &output, SystemTime::now())
                    .unwrap_err()
                    .to_string(),
                expected
            );
        }
    }

    #[cfg(windows)]
    mod windows {
        use super::*;
        use std::fs::{self, File, FileTimes};
        use std::os::windows::fs::{FileTimesExt, OpenOptionsExt};
        use std::path::PathBuf;
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct Fixture {
            home: PathBuf,
            session: PathBuf,
            file: PathBuf,
            start: SystemTime,
        }

        impl Fixture {
            fn new() -> Self {
                static SEQ: AtomicUsize = AtomicUsize::new(0);
                let start = SystemTime::now();
                let home = std::env::temp_dir().join(format!(
                    "teza-art~{}-{}-{}",
                    std::process::id(),
                    SEQ.fetch_add(1, Ordering::Relaxed),
                    start.duration_since(UNIX_EPOCH).unwrap().as_nanos()
                ));
                fs::create_dir(&home).unwrap();
                let session = home.join(".gemini/antigravity-cli/brain").join(ID);
                fs::create_dir_all(&session).unwrap();
                let file = session.join("sample.jpg");
                Self {
                    home,
                    session,
                    file,
                    start,
                }
            }
            fn read(&self) -> Result<Vec<u8>, &'static str> {
                let home = self.home.to_str().unwrap();
                let uri = format!(
                    "file:///{}",
                    self.file
                        .to_str()
                        .unwrap()
                        .replace('\\', "/")
                        .replace(' ', "%20")
                );
                verified_image(home, ID, &uri, self.start)
            }
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.home);
            }
        }

        const JPEG: &[u8] = b"\xff\xd8\xff\xe0dummy\xff\xd9";
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;

        #[test]
        fn opens_only_new_regular_files_with_matching_signatures() {
            let mut f = Fixture::new();
            assert_eq!(f.read(), Err(PICK));
            fs::write(&f.file, JPEG).unwrap();
            assert_eq!(f.read().unwrap(), JPEG);
            // Case-mismatched home string must still resolve cleanly on Windows.
            let lower_home = f.home.to_str().unwrap().to_lowercase();
            let uri = format!(
                "file:///{}",
                f.file.to_str().unwrap().replace('\\', "/").to_lowercase()
            );
            assert_eq!(verified_image(&lower_home, ID, &uri, f.start).unwrap(), JPEG);
            fs::write(&f.file, b"not-jpeg").unwrap();
            assert_eq!(f.read(), Err(INVALID));
            f.file = f.session.join("sample.PNG");
            let png = b"\x89PNG\r\n\x1a\ndummy";
            fs::write(&f.file, png).unwrap();
            assert_eq!(f.read().unwrap(), png);
        }

        #[test]
        fn permits_a_concurrent_writer_on_an_ancestor_directory_only() {
            let f = Fixture::new();
            fs::write(&f.file, JPEG).unwrap();
            let _ancestor = File::options()
                .write(true)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(&f.home)
                .unwrap();
            assert_eq!(f.read().unwrap(), JPEG);
            let _writer = File::options().write(true).open(&f.file).unwrap();
            assert_eq!(f.read(), Err(PICK));
        }

        #[test]
        fn refuses_fresh_output_from_a_preexisting_session_directory() {
            let f = Fixture::new();
            fs::write(&f.file, JPEG).unwrap();
            assert_eq!(f.read().unwrap(), JPEG);
            File::options()
                .write(true)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(&f.session)
                .unwrap()
                .set_times(FileTimes::new().set_created(UNIX_EPOCH + Duration::from_secs(1)))
                .unwrap();
            assert_eq!(f.read(), Err(PICK));
        }

        #[test]
        fn refuses_aliases_concurrent_writers_stale_empty_and_oversized_files() {
            let f = Fixture::new();
            fs::write(&f.file, JPEG).unwrap();
            let alias = f.home.join("alias");
            fs::hard_link(&f.file, &alias).unwrap();
            assert_eq!(f.read(), Err(PICK));
            fs::remove_file(alias).unwrap();
            let writer = File::options().write(true).open(&f.file).unwrap();
            assert_eq!(f.read(), Err(PICK));
            writer
                .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(1)))
                .unwrap();
            drop(writer);
            assert_eq!(f.read(), Err(PICK));
            fs::write(&f.file, []).unwrap();
            assert_eq!(f.read(), Err(PICK));
            File::create(&f.file).unwrap().set_len(LIMIT + 1).unwrap();
            assert_eq!(f.read(), Err(PICK));
        }

        #[test]
        fn refuses_reparse_components_when_fixture_links_are_supported() {
            let f = Fixture::new();
            let other = f.home.join("other");
            fs::create_dir(&other).unwrap();
            fs::write(other.join("sample.jpg"), JPEG).unwrap();
            fs::remove_dir(&f.session).unwrap();
            match std::os::windows::fs::symlink_dir(&other, &f.session) {
                Ok(()) => assert_eq!(f.read(), Err(PICK)),
                Err(err) if err.raw_os_error() == Some(1314) => (),
                Err(err) => panic!("{err}"),
            }
        }
    }
}
