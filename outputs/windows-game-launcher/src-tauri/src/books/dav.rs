use super::*;
use reqwest::{Client, Method, RequestBuilder, StatusCode, Url};
use std::collections::{BTreeSet, HashMap};

pub(super) static SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub fn settings(db: &Connection) -> Result<Value> {
    Ok(json!({"url":config(db,"url")?,"user":config(db,"user")?}))
}
fn base(raw: &str) -> Result<Url> {
    let mut u = Url::parse(raw.trim()).map_err(|_| "WebDAV 地址无效")?;
    if !matches!(u.scheme(), "https" | "http")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("请填写不含账号、密码或参数的 WebDAV 目录地址".into());
    }
    u.path_segments_mut()
        .map_err(|_| "WebDAV 路径无效")?
        .pop_if_empty()
        .push("YoujiBooks")
        .push("");
    Ok(u)
}
fn credential(url: &str, user: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(&format!("youji-books-{}", digest(url.as_bytes())), user)
        .map_err(|_| "无法打开凭据管理器".into())
}
pub fn configure(db: &Connection, url: &str, user: &str, password: &str) -> Result<()> {
    let _guard = SYNC.try_lock().map_err(|_| "请等同步完成再修改")?;
    let url = url.trim();
    let user = user.trim();
    let old = config(db, "url")?;
    let prev = config(db, "user")?;
    if !url.is_empty() {
        base(url)?;
        if user.is_empty() {
            return Err("请输入 WebDAV 用户名".into());
        }
        if password.is_empty() && (old != url || prev != user) {
            return Err("请输入 WebDAV 密码".into());
        }
        if !password.is_empty() {
            credential(url, user)?
                .set_password(password)
                .map_err(|_| "密码保存失败")?
        }
    }
    let tx = db.unchecked_transaction().map_err(err)?;
    set(&tx, "url", url)?;
    set(&tx, "user", user)?;
    tx.commit().map_err(err)?;
    if !old.is_empty() && (old != url || prev != user) {
        let _ = credential(&old, &prev)?.delete_credential();
    }
    Ok(())
}
struct Dav {
    client: Client,
    base: Url,
    user: String,
    password: String,
}
impl Dav {
    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.client
            .request(method, self.base.join(path).expect("managed ASCII path"))
            .basic_auth(&self.user, Some(&self.password))
    }
    async fn send(&self, request: RequestBuilder) -> Result<reqwest::Response> {
        let r = request
            .send()
            .await
            .map_err(|_| "WebDAV 无法连接或请求超时")?;
        if !r.status().is_success() {
            return Err(format!("WebDAV 请求失败：{}", r.status()));
        }
        Ok(r)
    }
    async fn list(&self) -> Result<HashMap<String, String>> {
        let list = || {
            self.request(Method::from_bytes(b"PROPFIND").unwrap(), "")
                .header("Depth", "1")
                .header("Content-Type", "application/xml")
                .body(r#"<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>"#)
        };
        let mut r = list().send().await.map_err(|_| "WebDAV 连接失败")?;
        if r.status() == StatusCode::NOT_FOUND {
            self.send(self.request(Method::from_bytes(b"MKCOL").unwrap(), ""))
                .await?;
            r = self.send(list()).await?;
        }
        if r.status() != StatusCode::MULTI_STATUS {
            return Err(format!("无法读取 WebDAV 目录：{}", r.status()));
        }
        let xml = network::bounded(r, 16 * 1024 * 1024).await?;
        let doc = roxmltree::Document::parse(std::str::from_utf8(&xml).map_err(err)?)
            .map_err(|_| "WebDAV 目录清单无效")?;
        let mut files = HashMap::new();
        for node in doc.descendants().filter(|n| n.has_tag_name("response")) {
            let get = |key: &str| {
                node.descendants()
                    .find(|n| n.has_tag_name(key))
                    .and_then(|n| n.text())
                    .unwrap_or("")
            };
            let name = get("href").rsplit('/').next().unwrap_or("");
            files.insert(name.to_owned(), get("getetag").to_string());
        }
        Ok(files)
    }
    async fn get(&self, name: &str, max: usize) -> Result<Vec<u8>> {
        let r = self.send(self.request(Method::GET, name)).await?;
        network::bounded(r, max).await
    }
}
fn remote_id(name: &str) -> Option<&str> {
    name.strip_prefix("youji-")?
        .strip_suffix(".json")
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn newer(a: &Book, b: &Book) -> Book {
    let mut item = if (a.changed, !a.removed.is_empty(), a.removed == "deleted")
        >= (b.changed, !b.removed.is_empty(), b.removed == "deleted")
    {
        a.clone()
    } else {
        b.clone()
    };
    if item.removed.is_empty() && a.removed.is_empty() && b.removed.is_empty() {
        let pos = if a.last_read > b.last_read { a } else { b };
        item.chapter = pos.chapter;
        item.chapter_title = pos.chapter_title.clone();
        if !pos.latest.is_empty() {
            item.latest = pos.latest.clone();
        }
        item.offset = pos.offset;
        item.last_read = pos.last_read;
        item.progress = pos.progress;
        item.seconds = a.seconds.max(b.seconds);
        // 一端完成下载，另一端只修改了书评时仍需保留完整文件。
        if item.hash.is_empty() {
            item.hash = if a.has_file() {
                a.hash.clone()
            } else {
                b.hash.clone()
            };
        }
    }
    item
}
pub async fn sync(root: &Path) -> Result<Value> {
    let _guard = SYNC.try_lock().map_err(|_| "正在同步")?;
    let db = open(root)?;
    let url = config(&db, "url")?;
    let user = config(&db, "user")?;
    if url.is_empty() {
        return Err("请设置 WebDAV 地址".into());
    }
    let password = credential(&url, &user)?
        .get_password()
        .map_err(|_| "请重新填写 WebDAV 密码")?;
    let dav = Dav {
        base: base(&url)?,
        user,
        password,
        client: Client::builder()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5
                    || attempt.url().scheme() == "http"
                        && attempt.previous().iter().any(|u| u.scheme() == "https")
                {
                    attempt.error("拒绝 WebDAV 重定向")
                } else {
                    attempt.follow()
                }
            }))
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(err)?,
    };
    reconcile(root, &dav).await
}
// 每个同步书架单独存放定义，空架也能跨设备出现。同步开关与排列顺序只属于本机。
async fn sync_shelves(
    db: &mut Connection,
    dav: &Dav,
    files: &HashMap<String, String>,
) -> Result<(Vec<shelves::Shelf>, usize)> {
    let mut items = shelves::list(db)?;
    let mut pending = BTreeSet::new();
    for s in &items {
        if s.sync && s.id != shelves::DEFAULT {
            pending.insert(s.id.clone());
        }
    }
    for key in files.keys() {
        if let Some(id) = key
            .strip_prefix("shelf-")
            .and_then(|s| s.strip_suffix(".json"))
        {
            if uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id) {
                pending.insert(id.to_string());
            }
        }
    }
    let mut changes = 0;
    for id in pending {
        let key = format!("shelf-{id}.json");
        let index = items.iter().position(|s| s.id == id);
        if index.is_some_and(|i| !items[i].sync) {
            continue;
        }
        let tag = files.get(&key);
        let remote = if tag.is_some() {
            let item: shelves::Shelf = serde_json::from_slice(&dav.get(&key, 8192).await?)
                .map_err(|_| "书架定义无法解析")?;
            if item.id != id || !item.valid() || !item.sync {
                return Err("远端书架定义无效".into());
            }
            Some(item)
        } else {
            None
        };
        if let Some(ref incoming) = remote {
            if index.is_none_or(|i| {
                (items[i].changed, items[i].deleted) < (incoming.changed, incoming.deleted)
            }) {
                let tx = db
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                    .map_err(err)?;
                if incoming.deleted {
                    shelves::detach(&tx, &id, incoming.changed)?;
                }
                if let Some(i) = index {
                    items[i] = incoming.clone()
                } else {
                    items.push(incoming.clone())
                }
                shelves::save(&tx, &items)?;
                tx.commit().map_err(err)?;
                changes += 1;
                continue;
            }
        }
        if let Some(i) = index {
            let row = &items[i];
            if remote
                .as_ref()
                .is_some_and(|r| r.changed == row.changed && r.deleted == row.deleted)
            {
                continue;
            }
            let mut req = dav
                .request(Method::PUT, &key)
                .header("Content-Type", "application/json");
            match tag {
                Some(t) if t.starts_with('"') => req = req.header("If-Match", t),
                None => req = req.header("If-None-Match", "*"),
                _ => {}
            }
            dav.send(req.json(row)).await?;
        }
    }
    Ok((items, changes))
}
async fn reconcile(root: &Path, dav: &Dav) -> Result<Value> {
    let files = dav.list().await?;
    let mut db = open(root)?;
    let (shelves, mut count) = sync_shelves(&mut db, dav, &files).await?;
    let mut ids = db
        .prepare("SELECT id FROM library")
        .map_err(err)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(err)?
        .collect::<std::result::Result<BTreeSet<_>, _>>()
        .map_err(err)?;
    ids.extend(files.keys().filter_map(|s| remote_id(s)).map(str::to_owned));
    for id in ids {
        let key = format!("youji-{id}.json");
        let local = get(&db, &id)?;
        if local
            .as_ref()
            .is_some_and(|b| !shelves::allowed(&shelves, b))
        {
            continue;
        }
        let etag = files.get(&key);
        let cache = format!("etag:{}:{id}", dav.base);
        if let (Some(tag), Some(b)) = (etag, &local) {
            if !tag.is_empty()
                && config(&db, &cache)? == format!("{tag}:{}:{}", b.changed, b.last_read)
                && files.contains_key(&b.filename()) == b.has_file()
                && (!b.has_file() || file(root, b).exists())
            {
                continue;
            }
        }
        let remote = if etag.is_some() {
            let item: Book = serde_json::from_slice(&dav.get(&key, 4 * 1024 * 1024).await?)
                .map_err(|_| "远端图书记录损坏")?;
            if !item.valid() || item.id != id || local.as_ref().is_some_and(|b| b.ext != item.ext) {
                return Err("远端归档标识不匹配".into());
            }
            // 关闭的书架禁止双向同步，删除的旧书架则以本地已转移记录修复远端。
            if item
                .shelves
                .iter()
                .any(|id| shelves.iter().any(|s| s.id == *id && !s.sync))
            {
                continue;
            }
            Some(item)
        } else {
            None
        };
        let b = match (&local, &remote) {
            (Some(l), Some(r)) => newer(l, r),
            (Some(l), None) => l.clone(),
            (None, Some(r)) => r.clone(),
            _ => continue,
        };
        if !shelves::allowed(&shelves, &b) {
            continue;
        }
        let name = b.filename();
        let path = file(root, &b);
        let mut download = None;
        if b.has_file() {
            if !files.contains_key(&name) {
                let bytes = read(&path, LIMIT)?;
                if digest(&bytes) != b.hash {
                    return Err("本地文件校验失败".into());
                }
                dav.send(
                    dav.request(Method::PUT, &name)
                        .header("If-None-Match", "*")
                        .body(bytes),
                )
                .await?;
            } else if remote
                .as_ref()
                .is_some_and(|r| r.has_file() && r.hash != b.hash)
            {
                return Err(format!("《{}》两端归档内容不同，请保留副本后处理", b.title));
            } else if !path.exists() || local.as_ref().is_none_or(|l| l.hash != b.hash) {
                let bytes = dav.get(&name, LIMIT as usize).await?;
                if digest(&bytes) != b.hash {
                    return Err("远端书籍校验失败".into());
                }
                download = Some(bytes);
            }
        }
        let encoded = serde_json::to_vec(&b).map_err(err)?;
        if encoded.len() > 4 * 1024 * 1024 {
            return Err("书目数据过大".into());
        }
        let different = |v: &Option<Book>| {
            v.as_ref()
                .is_none_or(|v| serde_json::to_vec(v).ok().as_ref() != Some(&encoded))
        };
        let writing = different(&remote);
        if writing {
            let mut request = dav
                .request(Method::PUT, &key)
                .header("Content-Type", "application/json");
            match etag {
                Some(tag) if tag.starts_with('"') => request = request.header("If-Match", tag),
                None => request = request.header("If-None-Match", "*"),
                _ => {}
            }
            dav.send(request.body(encoded.clone())).await?;
        }
        if !b.removed.is_empty() && files.contains_key(&name) && remote.is_some() {
            dav.send(dav.request(Method::DELETE, &name)).await?;
        }
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        // 网络等待期间发生的阅读、评价或移除，留到下次合并，不能用旧快照覆盖。
        if get(&tx, &id)?.map(|x| (x.changed, x.last_read))
            != local.as_ref().map(|x| (x.changed, x.last_read))
        {
            continue;
        }
        if let Some(bytes) = download {
            archive(root, &b, &bytes)?
        }
        if different(&local) {
            if !b.removed.is_empty() {
                purge(root, &b)?
            }
            store(&tx, &b)?;
        }
        if !writing {
            if let Some(tag) = etag {
                set(&tx, &cache, &format!("{tag}:{}:{}", b.changed, b.last_read))?;
            }
        }
        tx.commit().map_err(err)?;
        count += 1;
    }
    Ok(json!(count))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_folder_sync_between_two_devices() {
        use std::io::{BufRead, BufReader, Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let mut files = HashMap::<String, Vec<u8>>::new();
            for connection in server.incoming() {
                let mut s = connection.unwrap();
                let mut reader = BufReader::new(&s);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.is_empty() {
                    break;
                }
                let mut tokens = line.split_whitespace();
                let verb = tokens.next().unwrap();
                let path = tokens.next().unwrap().to_string();
                assert!(path.starts_with("/dav/YoujiBooks/"));
                let mut len = 0;
                loop {
                    let mut h = String::new();
                    reader.read_line(&mut h).unwrap();
                    if h.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap()
                    }
                }
                let mut data = vec![0; len];
                reader.read_exact(&mut data).unwrap();
                let (code, out) = match verb {
                    "PROPFIND" => (
                        "207 Multi-Status",
                        format!(
                            "<multistatus>{}</multistatus>",
                            files
                                .keys()
                                .map(|name| format!("<response><href>{name}</href></response>"))
                                .collect::<String>()
                        )
                        .into_bytes(),
                    ),
                    "GET" => ("200 OK", files.get(&path).unwrap().clone()),
                    "PUT" => {
                        files.insert(path, data);
                        ("201 Created", vec![])
                    }
                    "DELETE" => {
                        files.remove(&path).unwrap();
                        ("204 No Content", vec![])
                    }
                    _ => panic!(),
                };
                write!(
                    s,
                    "HTTP/1.1 {code}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    out.len()
                )
                .unwrap();
                s.write_all(&out).unwrap();
            }
            files
        });
        let dav = Dav {
            base: base(&format!("http://{address}/dav")).unwrap(),
            client: Client::builder().no_proxy().build().unwrap(),
            user: "test".into(),
            password: "test".into(),
        };
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        import(
            a.path(),
            "序章\n测试文件".as_bytes(),
            Book {
                title: "书".into(),
                ext: "txt".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let sync = |path: &Path| rt.block_on(reconcile(path, &dav)).unwrap();
        sync(a.path());
        sync(b.path());
        let id = all(&open(b.path()).unwrap()).unwrap()[0].id.clone();
        local(
            b.path(),
            "edit",
            json!({"id":id,"title":"新书名","review":"评价","folders":[],"kinds":[]}),
        )
        .unwrap();
        sync(b.path());
        sync(a.path());
        assert_eq!(
            local(a.path(), "read", json!({"id":id})).unwrap()["book"]["title"],
            "新书名"
        );
        local(
            a.path(),
            "position",
            json!({"id":id,"offset":33,"chapter":1,"seconds":12}),
        )
        .unwrap();
        local(b.path(),"edit",json!({"id":id,"title":"新书名","rating":"粮草","review":"新评价","folders":["收藏"],"kinds":["散文"]})).unwrap();
        sync(a.path());
        sync(b.path());
        let result = local(b.path(), "read", json!({"id":id})).unwrap();
        assert_eq!(result["book"]["offset"], 33);
        assert_eq!(result["book"]["rating"], "粮草");
        sync(a.path());
        local(a.path(), "trash", json!({"id":id})).unwrap();
        sync(a.path());
        sync(b.path());
        assert_eq!(fs::read_dir(b.path().join("Books")).unwrap().count(), 0);
        local(b.path(), "delete", json!({"id":id})).unwrap();
        sync(b.path());
        sync(a.path());
        assert_eq!(
            local(a.path(), "list", json!({})).unwrap()["books"],
            json!([])
        );
        let private = local(
            a.path(),
            "shelf",
            json!({"action":"create","name":"扫书","sync":false}),
        )
        .unwrap();
        let data = json!({"shelfId":private,"source":"https://example.org","url":"https://example.org/2","title":"本机试读","kinds":[]});
        let local_id = local(a.path(), "online", data).unwrap();
        local(
            a.path(),
            "download",
            json!({"id":local_id,"text":"第一章\n试读文本"}),
        )
        .unwrap();
        local(a.path(),"edit",json!({"id":local_id,"title":"本机试读","shelves":["default",private],"review":"本机评价","kinds":[],"folders":[]})).unwrap();
        sync(a.path());
        sync(b.path());
        assert_eq!(
            local(b.path(), "list", json!({})).unwrap()["books"],
            json!([])
        );
        local(a.path(), "trash", json!({"id":local_id})).unwrap();
        sync(a.path());
        local(a.path(), "delete", json!({"id":local_id})).unwrap();
        sync(a.path());
        let custom = local(
            a.path(),
            "shelf",
            json!({"action":"create","name":"经典","sync":true}),
        )
        .unwrap();
        sync(a.path());
        sync(b.path());
        assert_eq!(
            local(b.path(), "list", json!({})).unwrap()["shelves"][1]["id"],
            custom
        );
        local(
            b.path(),
            "shelf",
            json!({"action":"update","id":custom,"name":"新名字","sync":true}),
        )
        .unwrap();
        sync(b.path());
        sync(a.path());
        assert_eq!(
            local(a.path(), "list", json!({})).unwrap()["shelves"][2]["name"],
            "新名字"
        );
        drop(std::net::TcpStream::connect(address).unwrap());
        let remaining = handle.join().unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(!remaining.keys().any(
            |k| k.contains(local_id.as_str().unwrap()) || k.contains(private.as_str().unwrap())
        ));
        assert!(!String::from_utf8_lossy(remaining.values().next().unwrap()).contains("评价"));
    }
}
