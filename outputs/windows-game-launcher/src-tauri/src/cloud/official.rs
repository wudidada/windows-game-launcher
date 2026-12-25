use rusqlite::{params,OptionalExtension,Connection};
use serde_json::json;
use tauri::Manager;
use super::store::{self,err};
use youji_cloud_protocol::ResourceType as K;

pub struct Capture {game:String,provider:String,account:String,namespace:String,revision:i64}
pub async fn begin(app:&tauri::AppHandle,game:&crate::model::Game,provider:&str,account:&str)->Result<Option<Capture>,String>{
    let cloud_id={
        let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
        if !c.query_row("SELECT EXISTS(SELECT 1 FROM account_binding)",[],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(None);}
        c.query_row("SELECT cloud_id FROM sync_game_links WHERE local_id=?1",[&game.id],|r|r.get::<_,String>(0)).optional().map_err(err)?
    };
    let Some(cloud_id)=cloud_id else{return Ok(None);};
    // 在平台网络请求之前取得云端版本，不能给旧官方响应改版本重传。
    super::worker::synchronize(app).await?;
    {
        let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
        let existing:Option<String>=c.query_row("SELECT resource FROM sync_shadow WHERE kind='platform_account' AND id=?1",[provider],|r|r.get(0)).optional().map_err(err)?;
        if let Some(raw)=existing {
            let r:youji_cloud_protocol::Resource=serde_json::from_str(&raw).map_err(err)?;
            if r.payload["accountId"].as_str()!=Some(account){return Err("当前平台账号与游迹云绑定的身份不一致".into());}
        }else{store::enqueue(&c,K::PlatformAccount,provider,json!({"provider":provider,"accountId":account}))?;}
    }
    super::worker::synchronize(app).await?;
    let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
    let revision=c.query_row("SELECT revision FROM sync_shadow WHERE kind='official_snapshot' AND id=?1",[&cloud_id],|r|r.get(0)).optional().map_err(err)?.unwrap_or(0);
    let namespace=crate::achievement_platform::namespace(&c,game)?;
    Ok(Some(Capture{game:cloud_id,provider:provider.into(),account:account.into(),namespace,revision}))
}
pub fn save(c:&Connection,capture:Option<&Capture>,items:&[(String,String)])->Result<(),String>{
    let Some(cap)=capture else{return Ok(());};
    let unlocks:std::collections::BTreeMap<_,_>=items.iter().map(|(api,time)|(api.clone(),if chrono::DateTime::parse_from_rfc3339(time).is_ok(){Some(time.clone())}else{None})).collect();
    let payload=json!({"gameId":cap.game,"provider":cap.provider,"accountId":cap.account,"namespace":cap.namespace,"unlocks":unlocks});
    queue_official(c, K::OfficialSnapshot, &cap.game, cap.revision, payload)
}

// 同一版本、同一账号且内容未变时，不把定时检查本身变为一条云端修改。
// 存在未决操作或请求期间版本变化时仍沿用原来的替换与冲突处理。
fn queue_official(
    c: &Connection, kind: K, id: &str, revision: i64, payload: serde_json::Value,
) -> Result<(), String> {
    let key = kind.key();
    let previous: Option<String> = c.query_row(
        "SELECT resource FROM sync_shadow WHERE kind=?1 AND id=?2 AND revision=?3
         AND NOT EXISTS(SELECT 1 FROM sync_outbox WHERE kind=?1 AND id=?2
                        AND status IN ('pending','conflict'))",
        params![key,id,revision], |r| r.get(0),
    ).optional().map_err(err)?;
    if let Some(mut resource) = previous.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()) {
        if kind == K::OfficialPlaytime && resource["payload"].get("checkedAt").is_some() {
            resource["payload"]["checkedAt"] = payload["checkedAt"].clone();
        }
        if resource["deleted"] == false && resource["payload"] == payload {
            return Ok(());
        }
    }
    // 官方快照不能依赖旧待发送快照自动抬高 revision。
    store::supersede(c, &key, id)?;
    c.execute(
        "INSERT INTO sync_outbox(operation_id,kind,id,payload,base_revision) VALUES(?1,?2,?3,?4,?5)",
        params![uuid::Uuid::new_v4().to_string(),key,id,payload.to_string(),revision],
    ).map_err(err)?;
    Ok(())
}
pub fn record_facts(c:&Connection,game:&str,namespace:&str,provider:&str,items:&[(String,String)])->Result<(),String>{
    c.execute("UPDATE achievement_facts SET present=0 WHERE game_id=?1 AND namespace=?2 AND source=?3",params![game,namespace,provider]).map_err(err)?;
    for(api,time)in items{
        let time=if chrono::DateTime::parse_from_rfc3339(time).is_ok(){Some(time)}else{None};
        c.execute("INSERT INTO achievement_facts VALUES(?1,?2,?3,?4,?5,1) ON CONFLICT(game_id,namespace,api_name,source) DO UPDATE SET unlocked_at=excluded.unlocked_at,present=1",params![game,namespace,api,provider,time]).map_err(err)?;
    }
    let current=crate::db::game(c,game)?.ok_or("成就游戏不存在")?;
    if crate::achievement_platform::namespace(c,&current)?!=namespace{return Ok(());}
    let mut q=c.prepare("SELECT DISTINCT api_name FROM achievement_facts WHERE game_id=?1 AND namespace=?2 UNION SELECT api_name FROM unlocks WHERE game_id=?1").map_err(err)?;
    let names=q.query_map(params![game,namespace],|r|r.get::<_,String>(0)).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    for api in names{super::projection::project_unlock(c,game,namespace,&api)?;}Ok(())
}
pub fn seed_facts(c:&Connection)->Result<(),String>{
    for game in crate::db::games(c)?{
        let namespace=crate::achievement_platform::namespace(c,&game)?;
        c.execute("INSERT OR IGNORE INTO achievement_facts(game_id,namespace,api_name,source,unlocked_at,present) SELECT game_id,?1,api_name,source,NULLIF(unlocked_at,''),1 FROM unlocks WHERE game_id=?2",params![namespace,game.id]).map_err(err)?;
    }Ok(())
}
pub fn account_guard(c:&Connection,provider:&str,account:&str)->Result<(),String>{
    let raw:Option<String>=c.query_row("SELECT resource FROM sync_shadow WHERE kind='platform_account' AND id=?1",[provider],|r|r.get(0)).optional().map_err(err)?;
    if let Some(raw)=raw{let resource:youji_cloud_protocol::Resource=serde_json::from_str(&raw).map_err(err)?;
        if resource.payload["accountId"].as_str()!=Some(account){return Err("当前平台账号与游迹云绑定身份不同，已停止替换官方成就和时长".into());}}
    Ok(())
}
fn guard_app(app:&tauri::AppHandle,provider:&str,account:&str)->Result<(),String>{
    let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;account_guard(&c,provider,account)
}
pub async fn capture(app:&tauri::AppHandle,game:&crate::model::Game,provider:&str,account:&str)->Result<Option<Capture>,String>{
    guard_app(app,provider,account)?;
    let result=begin(app,game,provider,account).await;
    guard_app(app,provider,account)?;
    match result{
        Ok(value)=>Ok(value),
        Err(error)=>{*app.state::<super::Cloud>().last_error.lock().await=Some(format!("官方云同步已暂停：{error}"));Ok(None)}
    }
}
pub struct PlaytimeCapture { account:String,revisions:std::collections::HashMap<String,i64> }
pub async fn playtime_begin(app:&tauri::AppHandle,account:&str)->Result<Option<PlaytimeCapture>,String>{
    guard_app(app,"steam",account)?;
    let result=async{
        {let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
         if !c.query_row("SELECT EXISTS(SELECT 1 FROM account_binding)",[],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(None);}}
        super::worker::synchronize(app).await?;
        {let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
            let existing:Option<String>=c.query_row("SELECT resource FROM sync_shadow WHERE kind='platform_account' AND id='steam'",[],|r|r.get(0)).optional().map_err(err)?;
            if let Some(raw)=existing{
                let r:youji_cloud_protocol::Resource=serde_json::from_str(&raw).map_err(err)?;
                if r.payload["accountId"].as_str()!=Some(account){return Err("Steam 时长账号与云账号绑定不一致".into());}
            }else{store::enqueue(&c,K::PlatformAccount,"steam",json!({"provider":"steam","accountId":account}))?;}
        }
        super::worker::synchronize(app).await?;
        let state=app.state::<crate::AppState>();let c=crate::lock_db(&state)?;
        let mut q=c.prepare("SELECT id,revision FROM sync_shadow WHERE kind='official_playtime'").map_err(err)?;
        let revisions=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).map_err(err)?.collect::<Result<_,_>>().map_err(err)?;
        Ok::<_,String>(Some(PlaytimeCapture{account:account.into(),revisions}))
    }.await;
    guard_app(app,"steam",account)?;
    match result{Ok(v)=>Ok(v),Err(e)=>{*app.state::<super::Cloud>().last_error.lock().await=Some(e);Ok(None)}}
}
pub fn playtime_save(c:&Connection,capture:Option<&PlaytimeCapture>,games:&[crate::model::Game])->Result<(),String>{
    let Some(cap)=capture else{return Ok(());};
    for game in games{
        let meta:serde_json::Value=serde_json::from_str(&game.metadata_json).map_err(err)?;
        let Some(seconds)=meta["steamPlayedSeconds"].as_u64() else{continue;};
        let id:Option<String>=c.query_row("SELECT cloud_id FROM sync_game_links WHERE local_id=?1",[&game.id],|r|r.get(0)).optional().map_err(err)?;
        let Some(id)=id else{continue;};
        let payload = json!({"gameId":id,"provider":"steam","accountId":cap.account,
                             "seconds":seconds,"checkedAt":chrono::Utc::now().to_rfc3339()});
        queue_official(c, K::OfficialPlaytime, &id, cap.revisions.get(&id).copied().unwrap_or(0), payload)?;
    }Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn official_results_keep_request_start_revision(){
        let dir=tempfile::tempdir().unwrap();
        let c=crate::db::open(&dir.path().join("official.sqlite")).unwrap();
        let local="steam-480";let game=uuid::Uuid::new_v4().to_string();
        c.execute("INSERT INTO games(id,source,appid,title) VALUES(?1,'steam','480','游戏')",[local]).unwrap();
        c.execute("INSERT INTO sync_game_links VALUES(?1,?2)",params![local,game]).unwrap();
        c.execute("INSERT INTO account_binding VALUES(1,?1,?2,?3)",params![uuid::Uuid::new_v4().to_string(),uuid::Uuid::new_v4().to_string(),uuid::Uuid::new_v4().to_string()]).unwrap();
        let cap=Capture{game:game.clone(),provider:"steam".into(),account:"100".into(),namespace:"480".into(),revision:3};
        let time=PlaytimeCapture{account:"100".into(),revisions:[(game.clone(),4)].into()};
        for kind in [K::OfficialSnapshot,K::OfficialPlaytime]{
            c.execute("INSERT INTO sync_shadow VALUES(?1,?2,9,'{}')",params![kind.key(),game]).unwrap();
        }
        save(&c,Some(&cap),&[("A".into(),"2026-10-21T00:00:00Z".into())]).unwrap();
        let g=crate::model::Game{id:local.into(),metadata_json:json!({"steamPlayedSeconds":100}).to_string(),..Default::default()};
        playtime_save(&c,Some(&time),&[g]).unwrap();
        let ops=store::pending(&c).unwrap();
        assert_eq!(ops.iter().find(|o|o.resource_type==K::OfficialSnapshot).unwrap().base_revision,3);
        assert_eq!(ops.iter().find(|o|o.resource_type==K::OfficialPlaytime).unwrap().base_revision,4);
    }

    #[test]
    fn unchanged_official_data_skips_queue_but_changed_and_unresolved_still_send() {
        let dir = tempfile::tempdir().unwrap();
        let c = crate::db::open(&dir.path().join("game.sqlite")).unwrap();
        c.execute("INSERT INTO account_binding VALUES(1,'u','d','l')", []).unwrap();
        let old = json!({"gameId":"g","provider":"steam","accountId":"a","seconds":42,"checkedAt":"old"});
        let resource = json!({"deleted":false,"payload":old});
        c.execute("INSERT INTO sync_shadow VALUES('official_playtime','g',3,?1)",[resource.to_string()]).unwrap();
        let mut current = old.clone();
        current["checkedAt"] = json!("new");
        let save = |payload| queue_official(&c,K::OfficialPlaytime,"g",3,payload).unwrap();
        save(current.clone());
        assert!(!store::should_sync(&c, 2).unwrap());
        assert!(store::should_sync(&c, 60).unwrap());
        assert_eq!(store::pending_count(&c).unwrap(), 0);
        current["seconds"] = json!(43);
        save(current);
        assert!(store::should_sync(&c, 2).unwrap());
        assert_eq!(store::pending_count(&c).unwrap(), 1);
        c.execute_batch("UPDATE sync_outbox SET status='conflict';
            INSERT INTO sync_conflicts SELECT operation_id,'{}' FROM sync_outbox;
            INSERT INTO sync_outbox(operation_id,kind,id,payload,base_revision,status)
            VALUES('other','official_snapshot','g','{}',0,'conflict');
            INSERT INTO sync_conflicts VALUES('other','{}');").unwrap();
        assert!(!store::should_sync(&c, 2).unwrap());
        save(old.clone());
        assert_eq!(store::pending(&c).unwrap()[0].payload,old);
        let remaining:Vec<String> = c.prepare("SELECT operation_id FROM sync_conflicts").unwrap()
            .query_map([],|r|r.get(0)).unwrap().collect::<Result<_,_>>().unwrap();
        assert_eq!(remaining,["other"]);
    }
}
