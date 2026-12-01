use std::env;

fn main() {
    let src_dir = sqlite3mc_src::source_dir();
    let c_file = src_dir.join(sqlite3mc_src::SOURCE_FILE);

    println!("cargo:rerun-if-changed={}", c_file.display());
    println!("cargo:rerun-if-changed=build.rs");

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let is_windows = env::var("CARGO_CFG_WINDOWS").is_ok();

    let mut build = cc::Build::new();
    build
        .file(&c_file)
        .include(src_dir)
        // Match libsqlite3-sys bundled capabilities + memory-only temp store + ChaCha20 default cipher.
        .define("SQLITE_CORE", None)
        .define("SQLITE_DEFAULT_FOREIGN_KEYS", Some("1"))
        .define("SQLITE_ENABLE_API_ARMOR", None)
        .define("SQLITE_ENABLE_COLUMN_METADATA", None)
        .define("SQLITE_ENABLE_DBSTAT_VTAB", None)
        .define("SQLITE_ENABLE_FTS3", None)
        .define("SQLITE_ENABLE_FTS3_PARENTHESIS", None)
        .define("SQLITE_ENABLE_FTS5", None)
        .define("SQLITE_ENABLE_JSON1", None)
        .define("SQLITE_ENABLE_MEMORY_MANAGEMENT", None)
        .define("SQLITE_ENABLE_RTREE", None)
        .define("SQLITE_ENABLE_STAT4", None)
        .define("SQLITE_SOUNDEX", None)
        .define("SQLITE_THREADSAFE", Some("1"))
        .define("SQLITE_USE_URI", None)
        .define("SQLITE_TEMP_STORE", Some("2"))
        .define("SQLITE_HAS_CODEC", None)
        .define("CODEC_TYPE", Some("CODEC_TYPE_CHACHA20"))
        .define("HAVE_ISNAN", None)
        .warnings(false);

    if is_windows {
        if target_env == "msvc" && env::var("CARGO_CFG_TARGET_FEATURE").unwrap_or_default().contains("crt-static") {
            build.static_crt(true);
        }
        // Windows CNG / Advapi32 CSPRNG support used by sqlite3mc
        println!("cargo:rustc-link-lib=advapi32");
    } else {
        build.define("HAVE_LOCALTIME_R", None);
        build.define("HAVE_USLEEP", Some("1"));
        if target_os == "linux" {
            println!("cargo:rustc-link-lib=dl");
            println!("cargo:rustc-link-lib=pthread");
            println!("cargo:rustc-link-lib=m");
        }
    }

    build.compile("sqlite3mc");
}
