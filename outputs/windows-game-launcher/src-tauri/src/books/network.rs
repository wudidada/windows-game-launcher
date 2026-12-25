use super::*;
use reqwest::Url;
pub(super) async fn bounded(mut response: reqwest::Response, max: usize) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "文件传输中断")? {
        if buf.len() + chunk.len() > max {
            return Err("远端内容超出大小限制".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}
// 书源只允许公开 HTTP(S) 页面。显式解析并固定地址，每次重定向重新检查。
use youji_reader_engine::guard::public;
pub async fn fetch(args: &Value) -> Result<Value> {
    let mut url = Url::parse(args["url"].as_str().unwrap_or("")).map_err(|_| "无效的书源地址")?;
    for _ in 0..5 {
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || !matches!(url.port_or_known_default(), Some(80 | 443))
        {
            return Err("仅支持公开网页".into());
        }
        let host = url.host_str().ok_or("缺少域名")?.to_owned();
        let u = url.clone();
        let addresses = tauri::async_runtime::spawn_blocking(move || u.socket_addrs(|| None))
            .await
            .map_err(err)?
            .map_err(|_| "解析书源域名失败")?;
        if addresses.is_empty() || !addresses.iter().all(|a| public(a.ip())) {
            return Err("书源不能访问本地网络".into());
        }
        let client=reqwest::Client::builder()
           .timeout(Duration::from_secs(22))
           .redirect(reqwest::redirect::Policy::none())
           .no_proxy()
           .resolve_to_addrs(&host,&addresses)
           .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
           .build().map_err(err)?;
        let response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| "无法连接书源")?;
        if response.status().is_redirection() {
            let target = response
                .headers()
                .get("Location")
                .and_then(|s| s.to_str().ok())
                .ok_or("重定向无地址")?;
            url = url.join(target).map_err(|_| "重定向无效")?;
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("书源返回 {}", response.status()));
        }
        let bytes = bounded(response, 8 * 1024 * 1024).await?;
        return Ok(json!({"url":url.as_str(),"text":format::decode(&bytes)}));
    }
    Err("书源重定向次数过多".into())
}
