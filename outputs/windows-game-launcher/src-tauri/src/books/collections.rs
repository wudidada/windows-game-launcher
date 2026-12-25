use super::*;

pub(super) fn list(db: &Connection) -> Result<Vec<String>> {
    let value = config(db, "folders")?;
    if value.is_empty() {
        return Ok(vec![]);
    }
    serde_json::from_str(&value).map_err(err)
}

pub(super) fn change(db: &mut Connection, args: &Value) -> Result<Value> {
    let _guard = dav::SYNC
        .try_lock()
        .map_err(|_| "正在同步，请稍后再管理收藏夹")?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let old = args["old"].as_str().unwrap_or("");
    let name = args["name"].as_str().unwrap_or("").trim();
    let mut names = list(&tx)?;
    let books = all(&tx)?;
    for folder in books.iter().flat_map(|b| &b.folders) {
        if !names.contains(folder) {
            names.push(folder.clone());
        }
    }
    if let Some(order) = args.get("order") {
        let order: Vec<String> = serde_json::from_value(order.clone()).map_err(err)?;
        if order.len() != names.len() || !names.iter().all(|name| order.contains(name)) {
            return Err("收藏夹已变化，请重新打开管理窗口".into());
        }
        set(&tx, "folders", &serde_json::to_string(&order).map_err(err)?)?;
        tx.commit().map_err(err)?;
        return Ok(Value::Null);
    }
    let index = names.iter().position(|n| n == old).unwrap_or(names.len());
    if !name.is_empty()
        && (name.chars().count() > 32
            || name.contains([',', '，', '、', '\n'])
            || names.iter().any(|n| n == name)
            || books.iter().any(|b| b.folders.iter().any(|n| n == name)))
    {
        return Err("名称重复、过长或含分隔符".into());
    }
    if !old.is_empty() {
        names.retain(|n| n != old);
        for mut b in books {
            if b.folders.iter().any(|n| n == old) {
                b.folders.retain(|n| n != old);
                if !name.is_empty() {
                    b.folders.push(name.into());
                }
                b.changed = now().max(b.changed + 1);
                store(&tx, &b)?;
            }
        }
    }
    if !name.is_empty() {
        names.insert(index, name.into());
    }
    set(&tx, "folders", &serde_json::to_string(&names).map_err(err)?)?;
    tx.commit().map_err(err)?;
    Ok(Value::Null)
}
