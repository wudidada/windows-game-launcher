use super::*;
use rusqlite::{params, OptionalExtension};
use std::{fs, path::PathBuf};
pub(super) fn open(root: &Path) -> Result<Connection> {
    let db = Connection::open(root.join("books.sqlite")).map_err(err)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    db.execute_batch(
        "PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY, item TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT NOT NULL);",
    )
    .map_err(err)?;
    Ok(db)
}
pub(super) fn config(db: &Connection, k: &str) -> Result<String> {
    Ok(db
        .query_row("SELECT v FROM config WHERE k=?1", [k], |row| row.get(0))
        .optional()
        .map_err(err)?
        .unwrap_or_default())
}
pub(super) fn set(db: &Connection, k: &str, v: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO config VALUES(?1,?2)", [k, v])
        .map_err(err)?;
    Ok(())
}
pub(super) fn all(db: &Connection) -> Result<Vec<Book>> {
    let mut stmt = db.prepare("SELECT item FROM library").map_err(err)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    rows.map(|s| serde_json::from_str(&s.map_err(err)?).map_err(err))
        .collect()
}
pub(super) fn get(db: &Connection, id: &str) -> Result<Option<Book>> {
    let raw: Option<String> = db
        .query_row("SELECT item FROM library WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(err)?;
    raw.map(|s| serde_json::from_str(&s).map_err(err))
        .transpose()
}
pub(super) fn store(db: &Connection, b: &Book) -> Result<()> {
    if !b.valid() {
        return Err("书籍记录无效".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO library VALUES(?1,?2)",
        params![b.id, serde_json::to_string(b).map_err(err)?],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn file(root: &Path, b: &Book) -> PathBuf {
    root.join("Books").join(b.filename())
}
pub(super) fn archive(root: &Path, b: &Book, bytes: &[u8]) -> Result<()> {
    if !b.valid() || digest(bytes) != b.hash {
        return Err("书籍文件校验失败".into());
    }
    let dir = root.join("Books");
    fs::create_dir_all(&dir).map_err(err)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(err)?;
    std::io::Write::write_all(&mut tmp, bytes).map_err(err)?;
    tmp.persist(file(root, b)).map_err(err)?;
    Ok(())
}
pub(super) fn purge(root: &Path, b: &Book) -> Result<()> {
    if !b.valid() {
        return Err("无效归档".into());
    }
    match fs::remove_file(file(root, b)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(err(e)),
    }
}
pub(super) fn import(root: &Path, bytes: &[u8], mut b: Book) -> Result<bool> {
    if bytes.len() as u64 > LIMIT {
        return Err("单本不能超过 64 MiB".into());
    }
    b.id = digest(bytes);
    b.hash = b.id.clone();
    format::parse(bytes, &mut b)?;
    let mut db = open(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if b.shelves.is_empty() {
        b.shelves.push(shelves::DEFAULT.into())
    }
    shelves::validate(&shelves::list(&tx)?, &b.shelves)?;
    if let Some(mut old) = get(&tx, &b.id)? {
        if old.removed.is_empty() {
            if !file(root, &old).exists() {
                archive(root, &old, bytes)?
            }
            old.attach(&tx, b.shelves[0].clone())?;
            tx.commit().map_err(err)?;
            return Ok(false);
        }
        if old.removed == "trash" {
            b.rating = old.rating;
            b.review = old.review;
            b.last_read = old.last_read;
            b.chapter = old.chapter;
            b.offset = old.offset;
            b.progress = old.progress;
            b.seconds = old.seconds;
            b.title = old.title;
            b.author = old.author;
            b.kinds = old.kinds;
        }
        b.changed = old.changed + 1;
    }
    b.added = now();
    b.changed = b.changed.max(b.added);
    archive(root, &b, bytes)?;
    store(&tx, &b)?;
    tx.commit().map_err(err)?;
    Ok(true)
}
pub(super) fn scan(path: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    let meta = path.symlink_metadata().map_err(err)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Ok(());
        }
    }
    if meta.is_dir() {
        for e in fs::read_dir(path).map_err(err)? {
            scan(&e.map_err(err)?.path(), paths)?
        }
    } else if meta.is_file() && matches!(ext(path).as_str(), "txt" | "epub") {
        paths.push(path.to_owned())
    }
    Ok(())
}
pub(super) fn ext(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}
pub(super) fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    use std::io::Read;
    let f = fs::File::open(path).map_err(err)?;
    let mut buf = Vec::new();
    f.take(max + 1).read_to_end(&mut buf).map_err(err)?;
    if buf.len() as u64 > max {
        return Err("文件超出大小限制".into());
    }
    Ok(buf)
}
