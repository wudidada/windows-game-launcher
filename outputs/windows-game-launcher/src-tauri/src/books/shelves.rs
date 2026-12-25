use super::*;
use std::collections::HashSet;

pub(super) const DEFAULT: &str = "default";
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Shelf {
    pub id: String,
    pub name: String,
    pub sync: bool,
    pub changed: i64,
    pub deleted: bool,
}
impl Shelf {
    pub fn valid(&self) -> bool {
        (self.id == DEFAULT
            || uuid::Uuid::parse_str(&self.id).is_ok_and(|id| id.to_string() == self.id))
            && self.changed >= 0
            && self.changed < i64::MAX - 1
            && (self.deleted || !self.name.trim().is_empty() && self.name.chars().count() <= 32)
    }
}
pub(super) fn list(db: &Connection) -> Result<Vec<Shelf>> {
    let data = config(db, "shelves")?;
    if data.is_empty() {
        return Ok(vec![Shelf {
            id: DEFAULT.into(),
            name: "默认书架".into(),
            sync: true,
            changed: 0,
            deleted: false,
        }]);
    }
    serde_json::from_str(&data).map_err(err)
}
pub(super) fn save(db: &Connection, items: &[Shelf]) -> Result<()> {
    set(db, "shelves", &serde_json::to_string(items).map_err(err)?)
}
pub(super) fn target(args: &Value) -> Result<String> {
    match args.get("shelfId") {
        None => Ok(DEFAULT.into()),
        Some(v) => v
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "请选择目标书架".into()),
    }
}
pub(super) fn validate(items: &[Shelf], ids: &[String]) -> Result<()> {
    let mut seen = HashSet::new();
    if ids.is_empty()
        || !ids
            .iter()
            .all(|id| seen.insert(id) && items.iter().any(|s| s.id == *id && !s.deleted))
    {
        return Err("请选择有效的书架".into());
    }
    Ok(())
}
// 书籍、阅读记录、垃圾站和删除标记采用相同的同步边界。
pub(super) fn allowed(items: &[Shelf], book: &Book) -> bool {
    !book.shelves.is_empty()
        && book
            .shelves
            .iter()
            .all(|id| items.iter().any(|s| s.id == *id && s.sync && !s.deleted))
}
pub(super) fn detach(db: &Connection, id: &str, changed: i64) -> Result<()> {
    let paused = list(db)?.iter().any(|s| s.id == id && !s.sync);
    for mut book in all(db)? {
        if paused && !book.removed.is_empty() {
            continue;
        }
        if !book.shelves.iter().any(|s| s == id) {
            continue;
        }
        book.shelves.retain(|s| s != id);
        if book.shelves.is_empty() {
            book.shelves.push(DEFAULT.into())
        }
        book.changed = changed.max(book.changed + 1);
        store(db, &book)?;
    }
    Ok(())
}
pub(super) fn change(db: &mut Connection, args: &Value) -> Result<Value> {
    let _guard = dav::SYNC
        .try_lock()
        .map_err(|_| "正在同步，完成后再修改书架")?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut items = list(&tx)?;
    let op = args["action"].as_str().ok_or("缺少操作")?;
    let id = if op == "create" {
        uuid::Uuid::new_v4().to_string()
    } else {
        args["id"].as_str().ok_or("请选择书架")?.to_owned()
    };
    let pos = items.iter().position(|s| s.id == id && !s.deleted);
    match op {
        "create" | "update" => {
            let name = args["name"].as_str().unwrap_or("").trim().to_owned();
            if items
                .iter()
                .any(|s| !s.deleted && s.id != id && s.name.to_lowercase() == name.to_lowercase())
                || name == "全部图书"
            {
                return Err("书架名称已被使用".into());
            }
            if id == DEFAULT && name != "默认书架" {
                return Err("默认书架不能重命名".into());
            }
            let mut row = Shelf {
                id: id.clone(),
                name,
                sync: args["sync"].as_bool().ok_or("请选择同步方式")?,
                changed: now(),
                deleted: false,
            };
            if !row.valid() {
                return Err("书架名称应为 1 至 32 个字符".into());
            }
            if op == "create" {
                items.push(row)
            } else {
                let i = pos.ok_or("书架已移除")?;
                row.changed = row.changed.max(items[i].changed + 1);
                items[i] = row;
            }
        }
        "delete" if id != DEFAULT => {
            let row = &mut items[pos.ok_or("书架不存在")?];
            row.deleted = true;
            row.name.clear();
            row.changed = now().max(row.changed + 1);
            detach(&tx, &id, row.changed)?;
        }
        "move" if id != DEFAULT => {
            let i = pos.ok_or("书架不存在")?;
            let dir = args["direction"].as_i64().ok_or("缺少方向")?;
            let other = if dir < 0 {
                (1..i).rev().find(|&j| !items[j].deleted)
            } else {
                (i + 1..items.len()).find(|&j| !items[j].deleted)
            };
            if let Some(j) = other {
                items.swap(i, j)
            }
        }
        _ => return Err("书架操作无效".into()),
    }
    save(&tx, &items)?;
    tx.commit().map_err(err)?;
    Ok(json!(id))
}
