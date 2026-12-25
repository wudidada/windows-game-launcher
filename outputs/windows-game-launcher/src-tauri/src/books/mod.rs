use std::fs;
mod collections;
mod dav;
mod format;
mod network;
mod rules;
mod placement;
// 试读和候选书源只随窗口存活，不能进入书库或同步队列。
static WINDOWS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Value>>> =
    std::sync::LazyLock::new(Default::default);
mod shelves;
#[cfg(test)]
mod tests;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Emitter, Manager};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
const LIMIT: u64 = 64 * 1024 * 1024;
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn digest(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
#[derive(Default, Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
struct Book {
    id: String,
    title: String,
    author: String,
    kinds: Vec<String>,
    intro: String,
    cover: String,
    ext: String,
    source: String,
    url: String,
    hash: String,
    added: i64,
    changed: i64,
    removed: String,
    rating: String,
    review: String,
    folders: Vec<String>,
    shelves: Vec<String>,
    latest: String,
    chapter_title: String,
    last_read: i64,
    chapter: usize,
    offset: usize,
    progress: f64,
    seconds: u64,
}
impl Book {
    fn valid(&self) -> bool {
        self.id.len() == 64
            && (self.hash.is_empty()
                || self.hash.len() == 64 && self.hash.bytes().all(|b| b.is_ascii_hexdigit()))
            && (self.removed.is_empty() || self.hash.is_empty())
            && self.changed < i64::MAX - 2
            && self.id.bytes().all(|b| b.is_ascii_hexdigit())
            && matches!(self.ext.as_str(), "txt" | "epub")
            && matches!(self.removed.as_str(), "" | "trash" | "deleted")
    }
    fn attach(&mut self, db: &Connection, target: String) -> Result<()> {
        if !self.shelves.contains(&target) {
            let _guard = dav::SYNC
                .try_lock()
                .map_err(|_| "正在同步，请稍后再添加到其他书架")?;
            self.shelves.push(target);
            shelves::validate(&shelves::list(db)?, &self.shelves)?;
            self.changed = now().max(self.changed + 1);
            store(db, self)?;
        }
        Ok(())
    }
    fn has_file(&self) -> bool {
        self.removed.is_empty() && !self.hash.is_empty()
    }
    fn filename(&self) -> String {
        format!("youji-{}.{}", self.id, self.ext)
    }
    fn remove(&mut self, permanent: bool) {
        self.changed = now().max(self.changed + 1);
        self.url.clear();
        self.source.clear();
        self.hash.clear();
        self.folders.clear();
        self.cover.clear();
        self.intro.clear();
        self.removed = "trash".into();
        if permanent {
            *self = Self {
                id: self.id.clone(),
                shelves: self.shelves.clone(),
                ext: self.ext.clone(),
                changed: self.changed,
                removed: "deleted".into(),
                ..Default::default()
            }
        }
    }
}
mod store;
use store::*;
fn local(root: &Path, op: &str, args: Value) -> Result<Value> {
    let mut db = open(root)?;
    let field = |k: &str| args[k].as_str().unwrap_or("");
    let _guard = if op == "edit" && args.get("shelves").is_some() {
        Some(
            dav::SYNC
                .try_lock()
                .map_err(|_| "正在同步，请稍后再移动图书")?,
        )
    } else {
        None
    };
    match op {
        "folder" => return collections::change(&mut db, &args),
        "shelf" => return shelves::change(&mut db, &args),
        "list" => {
            let shelves = shelves::list(&db)?
                .into_iter()
                .filter(|s| !s.deleted)
                .collect::<Vec<_>>();
            let mut books = all(&db)?;
            books.retain(|b| b.removed != "deleted");
            return Ok(
                json!({"books":books,"folders":collections::list(&db)?,"shelves":shelves,"dav":dav::settings(&db)?,"sources":config(&db,"sources")?,"root":root.join("Books")}),
            );
        }
        "sources" => set(&db, "sources", field("data"))?,
        "sourceFile" => {
            return Ok(json!(format::decode(&read(
                Path::new(field("path")),
                8 * 1024 * 1024
            )?)))
        }
        "configure" => dav::configure(&db, field("url"), field("user"), field("password"))?,
        "import" => {
            let target = shelves::target(&args)?;
            shelves::validate(&shelves::list(&db)?, std::slice::from_ref(&target))?;
            let mut files = vec![];
            for path in
                serde_json::from_value::<Vec<PathBuf>>(args["paths"].clone()).map_err(err)?
            {
                scan(&path, &mut files)?
            }
            let (mut added, mut skipped, mut errors) = (0, 0, vec![]);
            for path in files {
                let name = path.file_stem().unwrap_or_default().to_string_lossy();
                let (title, author) = name.split_once("作者：").unwrap_or((&name, ""));
                let b = Book {
                    ext: ext(&path),
                    shelves: vec![target.clone()],
                    title: title.trim_matches(['《', '》', ' ']).into(),
                    author: author.trim().into(),
                    ..Default::default()
                };
                match read(&path, LIMIT).and_then(|bytes| import(root, &bytes, b)) {
                    Ok(true) => added += 1,
                    Ok(false) => skipped += 1,
                    Err(e) => errors.push(format!("{name}：{e}")),
                }
            }
            return Ok(json!({"added":added,"skipped":skipped,"errors":errors}));
        }
        "online" => {
            let url = field("url");
            let source = field("source");
            let id = digest(format!("online:{source}:{url}").as_bytes());
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let id = all(&tx)?
                .into_iter()
                .find(|b| b.removed.is_empty() && b.url == url && b.source == source)
                .map(|b| b.id)
                .unwrap_or(id);
            let mut b = get(&tx, &id)?.unwrap_or_default();
            if b.added == 0 || !b.removed.is_empty() {
                b.id = id.clone();
                b.shelves = vec![shelves::target(&args)?];
                shelves::validate(&shelves::list(&tx)?, &b.shelves)?;
                b.added = now();
                b.changed = b.added.max(b.changed + 1);
                b.removed.clear();
                b.title = field("title").into();
                b.author = field("author").into();
                b.url = url.into();
                b.source = source.into();
                b.latest = field("latest").into();
                b.intro = field("intro").into();
                b.ext = "txt".into();
                b.kinds = serde_json::from_value(args["kinds"].clone()).map_err(err)?;
                b.cover = field("cover").into();
                store(&tx, &b)?;
            } else if args["addToShelf"] == true {
                b.attach(&tx, shelves::target(&args)?)?;
            }
            tx.commit().map_err(err)?;
            return Ok(json!(id));
        }
        "download" => {
            if !field("id").is_empty() {
                let bytes = field("text").as_bytes();
                if bytes.is_empty() || bytes.len() as u64 > LIMIT {
                    return Err("下载内容为空或超过 64 MiB".into());
                }
                let tx = db
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                    .map_err(err)?;
                let mut b = get(&tx, field("id"))?
                    .filter(|b| b.removed.is_empty() && !b.url.is_empty())
                    .ok_or("在线书籍已移除")?;
                if b.has_file() {
                    return Err("此书已完整归档".into());
                }
                format::parse(bytes, &mut b)?;
                b.hash = digest(bytes);
                b.changed = now().max(b.changed + 1);
                archive(root, &b, bytes)?;
                store(&tx, &b)?;
                tx.commit().map_err(err)?;
                return Ok(json!(true));
            }
            return Err("缺少书籍标识".into());
        }
        "read" => {
            let id = field("id");
            let session = WINDOWS
                .lock()
                .map_err(err)?
                .get(id)
                .cloned()
                .unwrap_or_default();
            let b = if id.starts_with("preview-") {
                serde_json::from_value::<Book>(session["preview"].clone()).map_err(err)?
            } else {
                get(&db, id)?
                    .filter(|b| b.removed.is_empty())
                    .ok_or("图书不在书架")?
            };
            if !b.has_file() {
                let sources: Vec<Value> =
                    serde_json::from_str(&config(&db, "sources")?).unwrap_or_default();
                return Ok(
                    json!({"book":b,"sources":sources,"start":session["start"],"choices":session["choices"],"preview":id.starts_with("preview-"),"shelves":shelves::list(&db)?.into_iter().filter(|s| !s.deleted).collect::<Vec<_>>()}),
                );
            }
            let bytes = read(&file(root, &b), LIMIT)?;
            if digest(&bytes) != b.hash {
                return Err("归档文件已改变，无法按原记录打开".into());
            }
            let chapters = format::parse(&bytes, &mut b.clone())?;
            return Ok(json!({"book":b,"chapters":chapters,"start":session["start"]}));
        }
        "export" => {
            let b = get(&db, field("id"))?
                .filter(|b| b.removed.is_empty())
                .ok_or("图书不在书架")?;
            let path = Path::new(field("path"));
            if ext(path) != b.ext {
                return Err("文件格式不匹配".into());
            }
            if path != file(root, &b) {
                fs::copy(file(root, &b), path).map_err(err)?;
            }
        }
        "edit" | "switch" | "position" | "trash" | "delete" => {
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let mut b = get(&tx, field("id"))?
                .filter(|b| b.removed != "deleted")
                .ok_or("书籍已删除")?;
            match op {
                "edit" => {
                    if field("title").trim().is_empty() {
                        return Err("书名不能为空".into());
                    }
                    b.title = field("title").trim().into();
                    b.author = field("author").trim().into();
                    if b.removed.is_empty() {
                        if !field("cover").is_empty() {
                            b.cover = field("cover").into();
                        }
                        if !field("intro").is_empty() {
                            b.intro = field("intro").into();
                        }
                    }
                    b.kinds = serde_json::from_value(args["kinds"].clone()).map_err(err)?;
                    b.rating = field("rating").into();
                    b.review = field("review").into();
                    if b.removed.is_empty() {
                        b.folders = serde_json::from_value(args["folders"].clone()).map_err(err)?;
                        if let Some(ids) = args.get("shelves") {
                            let ids: Vec<String> =
                                serde_json::from_value(ids.clone()).map_err(err)?;
                            if b.shelves != ids {
                                shelves::validate(&shelves::list(&tx)?, &ids)?;
                                b.shelves = ids;
                            }
                        }
                    }
                }
                "switch" => {
                    if b.has_file()
                        || !b.removed.is_empty()
                        || field("url").is_empty()
                        || field("source").is_empty()
                    {
                        return Err("只能为在架在线书换源".into());
                    }
                    b.source = field("source").into();
                    b.url = field("url").into();
                    b.latest = field("latest").into();
                    b.chapter = args["chapter"].as_u64().unwrap_or_default() as usize;
                    b.chapter_title = field("chapterTitle").into();
                    b.offset = args["offset"].as_u64().unwrap_or_default() as usize;
                    if args["keepReadTime"] != true {
                        b.last_read = now().max(b.last_read.saturating_add(1));
                    }
                    b.progress = args["progress"].as_f64().unwrap_or_default().clamp(0., 1.);
                }
                "position" => {
                    if !b.removed.is_empty() {
                        return Err("书籍已移出书架".into());
                    }
                    if !b.has_file() && args.get("source").is_some() && b.source != field("source")
                    {
                        return Err("书源已更改，请重新打开".into());
                    }
                    b.chapter_title = field("chapterTitle").into();
                    if !field("latest").is_empty() {
                        b.latest = field("latest").into();
                    }
                    b.last_read = now().max(b.last_read.saturating_add(1));
                    b.chapter = args["chapter"].as_u64().unwrap_or_default() as usize;
                    b.offset = args["offset"].as_u64().unwrap_or_default() as usize;
                    b.progress = args["progress"].as_f64().unwrap_or_default().clamp(0., 1.);
                    b.seconds = b
                        .seconds
                        .saturating_add(args["seconds"].as_u64().unwrap_or_default().min(120));
                }
                _ => {
                    b.remove(op == "delete");
                    purge(root, &b)?
                }
            }
            if op != "position" {
                b.changed = now().max(b.changed + 1);
            }
            store(&tx, &b)?;
            tx.commit().map_err(err)?;
        }
        _ => return Err("未知图书操作".into()),
    }
    Ok(Value::Null)
}
#[tauri::command]
pub async fn books_call(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    op: String,
    args: Value,
) -> Result<Value> {
    let root = app.path().app_data_dir().map_err(err)?;
    let preview = &args["preview"];
    let key;
    let id = if op == "open" && preview.is_object() {
        let book: Book = serde_json::from_value(preview.clone()).map_err(err)?;
        if book.title.trim().is_empty()
            || book.source.is_empty()
            || book.url.is_empty()
            || !book.hash.is_empty()
        {
            return Err("试读信息不完整".into());
        }
        key = format!(
            "preview-{}",
            digest(format!("{}:{}", book.source, book.url).as_bytes())
        );
        key.as_str()
    } else {
        args["id"].as_str().unwrap_or("")
    };
    let existing = WINDOWS
        .lock()
        .map_err(err)?
        .iter()
        .find_map(|(k, v)| (v["attached"].as_str() == Some(id)).then(|| k.clone()));
    let label = format!("book-{}", existing.as_deref().unwrap_or(id));
    if window.label() != "main"
        && !(window.label() == label
            && matches!(
                op.as_str(),
                "read" | "position" | "fetch" | "switch" | "online" | "rules" | "rememberWindow"
            ))
    {
        return Err("窗口无权限".into());
    }
    if op == "rememberWindow" {
        if !window.label().starts_with("book-") {return Err("仅阅读窗口可保存位置".into());}
        placement::remember(&window, &root)?;
        return Ok(Value::Null);
    }
    if op == "open" {
        let b = if preview.is_object() {
            serde_json::from_value::<Book>(preview.clone()).map_err(err)?
        } else {
            get(&open(&root)?, id)?
                .filter(|b| b.removed.is_empty() && b.valid())
                .ok_or("书籍不存在")?
        };
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.unminimize();
            w.set_focus().map_err(err)?;
            if args["start"].is_object() {
                let _ = w.emit("reader-chapter", &args["start"]);
            }
        } else {
            let builder = tauri::WebviewWindowBuilder::new(
                &app,
                label,
                tauri::WebviewUrl::App("reader.html".into()),
            )
            .title(format!("{} · 游迹", b.title))
            .visible(false)
            .decorations(false)
            .shadow(true)
            .inner_size(900., 820.)
            .min_inner_size(430., 480.);
            let token = id.to_string();
            WINDOWS
                .lock()
                .map_err(err)?
                .insert(token.clone(), args.clone());
            let w = crate::webview_proxy::configure(&app, builder)
                .build()
                .map_err(|e| {
                    if let Ok(mut map) = WINDOWS.lock() {
                        map.remove(&token);
                    }
                    err(e)
                })?;
            placement::restore(&w, &root);
            w.show().map_err(err)?;
            let _ = w.set_focus();
            w.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Ok(mut map) = WINDOWS.lock() {
                        map.remove(&token);
                    }
                }
            });
        }
        return Ok(Value::Null);
    }
    if matches!(op.as_str(), "trash" | "delete") && app.get_webview_window(&label).is_some() {
        return Err("请先关闭这本书的阅读窗口".into());
    }
    if op == "rules" {
        return rules::run(app.path().app_cache_dir().map_err(err)?, args).await;
    }
    if op == "fetch" {
        return network::fetch(&args).await;
    }
    if op == "sync" {
        return dav::sync(&root).await;
    }
    let source_changed = op == "switch" && window.label() == "main";
    let notify = matches!(op.as_str(), "position" | "switch" | "online");
    let attach = op == "online" && window.label().starts_with("book-preview-");
    let result = tauri::async_runtime::spawn_blocking(move || local(&root, &op, args))
        .await
        .map_err(err)??;
    if attach {
        if let Some(entry) = WINDOWS.lock().map_err(err)?.get_mut(&window.label()[5..]) {
            entry["attached"] = result.clone();
        }
    }
    if source_changed {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.emit("reader-source-updated", ());
        }
    }
    if notify {
        let _ = app.emit_to("main", "books-changed", ());
    }
    Ok(result)
}
