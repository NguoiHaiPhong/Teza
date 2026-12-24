use std::time::SystemTime;

const PICK: &str = "MEME_IMAGE_PICK_REQUIRED";
const INVALID: &str = "MEME_IMAGE_OUTPUT";
const UNAVAILABLE: &str = "MEME_IMAGE_UNAVAILABLE";
#[cfg(windows)]
const LIMIT: u64 = 8 * 1024 * 1024;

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
        && !name.ends_with(['.', ' '])
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || "-_. ".contains(c))
        && !matches!(stem.as_str(), "AUX" | "CON" | "PRN" | "NUL")
        // Windows also treats superscript 1, 2 and 3 as device digits.
        && !device_number.is_some_and(|n| {
            matches!(n, "¹" | "²" | "³") || (n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        })
}

#[cfg(any(windows, test))]
fn verified_path(home: &str, session: &str, output: &str) -> Option<String> {
    if session.len() != 36
        || !session.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        || !session.bytes().any(|b| b != b'0' && b != b'-')
    {
        return None;
    }
    if !home.as_bytes().first()?.is_ascii_alphabetic()
        || home.get(1..3)? != ":\\"
        || !home[3..].split('\\').all(safe_component)
    {
        return None;
    }
    let parent = format!("{home}\\.gemini\\antigravity-cli\\brain\\{session}\\");
    // Encode the trusted directory, never decode or resolve the suggested path.
    let mut prefix = String::from("file:///");
    for b in parent.bytes() {
        match b {
            b'\\' => prefix.push('/'),
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b':' | b'-' | b'_' | b'.' => {
                prefix.push(b as char)
            }
            _ => prefix.push_str(&format!("%{b:02X}")),
        }
    }
    let name = output.strip_prefix(&prefix)?;
    let (stem, ext) = name.rsplit_once('.')?;
    if name.len() > 160
        || !stem.as_bytes().first()?.is_ascii_alphanumeric()
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || !matches!(ext, "png" | "jpg" | "jpeg")
        || !safe_component(stem)
    {
        return None;
    }
    Some(parent + name)
}

#[cfg(windows)]
fn verified_image(
    home: &str,
    session: &str,
    output: &str,
    started_at: SystemTime,
) -> Result<Vec<u8>, &'static str> {
    let path = verified_path(home, session, output).ok_or(PICK)?;
    let bytes = local::read(&path, started_at).ok_or(PICK)?;
    let valid = if path.ends_with(".png") {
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
    use super::{SystemTime, LIMIT};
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
        fn GetFileInformationByHandleEx(
            file: RawHandle,
            class: i32,
            info: *mut FileStandardInfo,
            size: u32,
        ) -> i32;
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

    fn matches(file: &File, expected: &str, dir: bool) -> Option<()> {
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
        (n > 0 && n < out.len() && out[..n].iter().copied().eq(expected.encode_utf16()))
            .then_some(())
    }

    fn stamp(
        file: &File,
        expected: &str,
        start: SystemTime,
    ) -> Option<(u64, SystemTime, SystemTime)> {
        matches(file, expected, false)?;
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
        let now = SystemTime::now();
        if meta.len() != info.length as u64
            || created < start
            || written < start
            || created > now
            || written > now
        {
            return None;
        }
        Some((meta.len(), created, written))
    }

    pub(super) fn read(path: &str, start: SystemTime) -> Option<Vec<u8>> {
        let root = &path[..3];
        let drive: Vec<_> = root.encode_utf16().chain([0]).collect();
        // SAFETY: drive contains exactly a DOS drive root and a NUL terminator.
        if unsafe { GetDriveTypeW(drive.as_ptr()) } != 3 {
            return None;
        }
        let mut expected = format!(r"\\?\{root}");
        let volume = OpenOptions::new()
            .read(true)
            .access_mode(READ_ATTRIBUTES_SYNC | TRAVERSE)
            .share_mode(SHARE_READ | SHARE_WRITE)
            .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
            .open(root)
            .ok()?;
        matches(&volume, &expected, true)?;
        let mut pinned = vec![volume];
        let mut components = path[3..].split('\\');
        let basename = components.next_back()?;
        for part in components {
            let dir = child(pinned.last()?, part, true)?;
            expected.push_str(part);
            matches(&dir, &expected, true)?;
            pinned.push(dir);
            expected.push('\\');
        }
        let session = pinned.last()?;
        let created = session.metadata().ok()?.created().ok()?;
        if created < start || created > SystemTime::now() {
            return None;
        }
        let file = child(session, basename, false)?;
        expected.push_str(basename);
        let before = stamp(&file, &expected, start)?;
        let mut bytes = vec![0; before.0 as usize];
        (&file).read_exact(&mut bytes).ok()?;
        if before != stamp(&file, &expected, start)? {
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
        for image in ["generated_result-123.jpg", "abc_2.jpeg", "img.png"] {
            assert_eq!(
                verified_path(HOME, ID, &format!("{prefix}{image}")),
                Some(format!(
                    "{HOME}\\.gemini\\antigravity-cli\\brain\\{ID}\\{image}"
                ))
            );
        }
        let uri = format!("{prefix}x.png");
        for other in [
            uri.replace(ID, "2e13857b-d36c-471c-8c51-791252829bc7"),
            uri.replace("Test%20User", "Another"),
            uri.replace("file:///C:/", "file://host/C:/"),
            uri.replace("C:/", "D:/"),
            uri.replace("/brain/", "/brain%2f"),
            uri.replace("file:", "https:"),
            uri.replace("file:///", ""),
            format!("{uri}\n{uri}"),
            format!("[file]({uri})"),
            format!("Result: {uri}"),
        ] {
            assert!(verified_path(HOME, ID, &other).is_none());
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
            "file.jpg.png",
            "x.png?y",
            "x.png#y",
            "x.jpg.",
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
        for alias in ["com¹", "LPT².test", "Com³"] {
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
        use std::time::{Duration, UNIX_EPOCH};

        struct Fixture {
            home: PathBuf,
            session: PathBuf,
            file: PathBuf,
            start: SystemTime,
        }

        impl Fixture {
            fn new() -> Self {
                static SEQ: AtomicUsize = AtomicUsize::new(0);
                // NTFS creation times can be rounded back before the precise wall clock.
                // Simulate an ACP call that began before fixture creation, not in the same tick.
                let start = SystemTime::now() - Duration::from_secs(2);
                let home = std::env::temp_dir().join(format!(
                    "teza-artifact-{}-{}-{}",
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
            fs::write(&f.file, b"not-jpeg").unwrap();
            assert_eq!(f.read(), Err(INVALID));
            f.file = f.session.join("sample.png");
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
