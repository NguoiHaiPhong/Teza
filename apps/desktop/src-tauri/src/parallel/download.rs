//! Stage on the destination volume, then publish without replacing an existing file.
use std::{
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

pub(super) struct Staged(pub PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl Staged {
    pub(super) fn create(dir: &Path) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        loop {
            let seq = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!(".teza-dl-{}-{seq}.part", std::process::id()));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(Self(path)),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
    }

    pub(super) fn publish(self, name: &str, expected: u64) -> io::Result<PathBuf> {
        if expected == 0 || self.0.metadata()?.len() != expected {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        let dir = self.0.parent().ok_or(ErrorKind::InvalidInput)?;
        let base = Path::new(name);
        let stem = base
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or(ErrorKind::InvalidInput)?;
        if base.file_name() != Some(base.as_os_str()) {
            return Err(ErrorKind::InvalidInput.into());
        }
        let ext = &name[stem.len()..];
        for index in 0..=u32::MAX {
            let dest = if index == 0 {
                dir.join(name)
            } else {
                dir.join(format!("{stem} ({index}){ext}"))
            };
            // NTFS and Unix hard links publish the complete file in one operation.
            match fs::hard_link(&self.0, &dest) {
                Ok(()) => return Ok(dest),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(_) => {}
            }
            // E.g. FAT volumes. Reserve exclusively and clean up partial copies.
            match copy_exclusive(&self.0, &dest, expected) {
                Ok(()) => return Ok(dest),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(ErrorKind::AlreadyExists.into())
    }
}

fn copy_exclusive(src: &Path, dest: &Path, expected: u64) -> io::Result<()> {
    let mut input = File::open(src)?;
    let mut out = OpenOptions::new().write(true).create_new(true).open(dest)?;
    let result = (|| {
        if io::copy(&mut input, &mut out)? != expected {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        out.flush()
    })();
    drop(out);
    if result.is_err() {
        let _ = fs::remove_file(dest);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn competing_downloads_keep_each_payload_and_extension() {
        let dir = std::env::temp_dir().join(format!("teza-file-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("meeting.txt"), b"existing").unwrap();
        let jobs: Vec<_> = (0..8u8)
            .map(|n| {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    let file = Staged::create(&dir).unwrap();
                    fs::write(&file.0, [n]).unwrap();
                    (file.publish("meeting.txt", 1).unwrap(), n)
                })
            })
            .collect();
        let files: Vec<_> = jobs.into_iter().map(|j| j.join().unwrap()).collect();
        assert_eq!(fs::read(dir.join("meeting.txt")).unwrap(), b"existing");
        for (path, n) in files {
            assert_eq!(path.extension().unwrap(), "txt");
            assert_eq!(fs::read(path).unwrap(), [n]);
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 9);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_copy_and_incomplete_staging_never_publish_or_clobber() {
        let file = Staged::create(&std::env::temp_dir()).unwrap();
        fs::write(&file.0, b"abc").unwrap();
        let dst = file.0.with_extension("copy");
        assert!(copy_exclusive(&file.0, &dst, 4).is_err());
        assert!(!dst.exists());
        copy_exclusive(&file.0, &dst, 3).unwrap();
        assert_eq!(
            copy_exclusive(&file.0, &dst, 3).unwrap_err().kind(),
            ErrorKind::AlreadyExists
        );
        fs::remove_file(dst).unwrap();
        let part = file.0.clone();
        assert!(file.publish("meeting.txt", 4).is_err());
        assert!(!part.exists());
    }
}
