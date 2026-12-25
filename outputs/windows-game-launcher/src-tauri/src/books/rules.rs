use super::*;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::Instant,
};
use tokio::sync::OnceCell;
use youji_reader_engine::{
    crawler::http_client::HttpClient,
    model::book_source::BookSource,
    parser::{js::JsBookContext, rule_engine::RuleEngine},
    service::book_service::BookService,
    storage::cache::file_cache::FileCache,
    READ_CONTEXT,
};

static ENGINE: OnceCell<Arc<BookService>> = OnceCell::const_new();
type Entry = (Instant, Arc<OnceCell<Value>>);
static CACHE: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);

async fn engine(dir: PathBuf) -> Result<Arc<BookService>> {
    ENGINE
        .get_or_try_init(|| async move {
            let root = dir.join("book-engine");
            fs::create_dir_all(&root).map_err(err)?;
            let service = BookService::new(
                HttpClient::new(9, None).map_err(err)?,
                RuleEngine::new().map_err(err)?,
                FileCache::new(root.join("cache")),
                &root.to_string_lossy(),
            );
            Ok(Arc::new(service))
        })
        .await
        .cloned()
}

pub async fn run(dir: PathBuf, mut args: Value) -> Result<Value> {
    let service = engine(dir).await?;
    let action = args["action"].as_str().unwrap_or_default().to_owned();
    let ttl = match action.as_str() {
        "search" | "discover" => 90,
        "catalog" | "categories" => 300,
        "content" => 60,
        _ => return Err("未知书源操作".into()),
    };
    let refresh =
        args.as_object_mut().and_then(|obj| obj.remove("refresh")) == Some(Value::Bool(true));
    let key = digest(args.to_string().as_bytes());
    let slot = {
        let mut cache = CACHE.lock().map_err(err)?;
        cache.retain(|_, (expires, _)| *expires > Instant::now());
        if refresh {
            cache.remove(&key);
        }
        if cache.len() >= 72 {
            if let Some(old) = cache
                .iter()
                .min_by_key(|(_, entry)| entry.0)
                .map(|(id, _)| id.clone())
            {
                cache.remove(&old);
            }
        }
        cache
            .entry(key)
            .or_insert_with(|| {
                (
                    Instant::now() + Duration::from_secs(ttl),
                    Arc::new(OnceCell::new()),
                )
            })
            .1
            .clone()
    };
    let result = slot
        .get_or_try_init(|| async {
            let seconds = if action == "catalog" { 90 } else { 28 };
            tokio::time::timeout(Duration::from_secs(seconds), execute(service, &args))
                .await
                .map_err(|_| "书源响应超时，请重试或换源")?
        })
        .await?;
    Ok(result.clone())
}

async fn execute(service: Arc<BookService>, args: &Value) -> Result<Value> {
    let source: BookSource =
        serde_json::from_value(args["rule"].clone()).map_err(|_| "书源规则格式错误")?;
    let field = |key: &str| args[key].as_str().unwrap_or_default();
    let user = "default";
    let url = field("url");
    let page = args["page"].as_i64().unwrap_or(1).clamp(1, 10000) as i32;
    let ctx = JsBookContext {
        book: json!({"bookUrl":url,"name":field("title"),"author":field("author"),"origin":source.book_source_url}),
        chapter: args["chapter"].clone(),
    };
    let operation = async {
        match field("action") {
            "categories" => tokio::task::spawn_blocking(move || {
                service
                    .explore_kinds(&source)
                    .map(|v| json!(v))
                    .map_err(err)
            })
            .await
            .map_err(err)?,
            "search" => service
                .search_book(user, &source, field("key"), page)
                .await
                .map(|v| json!(v))
                .map_err(err),
            "discover" => service
                .explore_book(user, &source, url, page)
                .await
                .map(|v| json!(v))
                .map_err(err),
            "catalog" => {
                let (info, rows) = service
                    .details_and_catalog(user, &source, url)
                    .await
                    .map_err(err)?;
                if rows.is_empty() {
                    return Err("书源没有返回有效目录".into());
                }
                let info=info.map(|b|json!({"intro":b.intro,"cover":b.cover_url,"words":b.word_count,"latest":b.latest_chapter_title,"author":b.author}));
                Ok(json!({"rows":rows,"info":info}))
            }
            "content" => {
                let chapter = args["chapter"]["url"].as_str().ok_or("章节链接缺失")?;
                let text = service
                    .get_content_with_stage(
                        user,
                        url,
                        &source,
                        chapter,
                        args["chapter"]["title"].as_str(),
                        None,
                    )
                    .await
                    .map_err(err)?;
                if text.trim().is_empty() {
                    return Err("未找到正文，请重试或换源".into());
                }
                Ok(Value::String(text))
            }
            _ => Err("未知书源操作".into()),
        }
    };
    READ_CONTEXT.scope(ctx, operation).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use youji_reader_engine::{guard::public, parser::js};
    #[test]
    fn engine_evaluates_script_css_json_xpath_and_replacements() {
        for ip in ["127.0.0.1", "192.168.1.1", "169.254.169.254", "::1"] {
            assert!(!public(ip.parse().unwrap()));
        }
        assert_eq!(
            js::eval_js("result.toUpperCase()", "abc", "https://example.org").unwrap(),
            "ABC"
        );
        let source:BookSource=serde_json::from_value(json!({"bookSourceUrl":"https://example.org/","bookSourceName":"测试","ruleSearch":{"bookList":"@css:li","name":"a@text##^书名：##","bookUrl":"a@href","author":"span@text"}})).unwrap();
        let engine = RuleEngine::new().unwrap();
        let books = engine.search_books(
            &source,
            "<ul><li><a href='/c'>书名：山海</a><span>甲</span></li></ul>",
            "https://example.org/",
        );
        assert_eq!(books[0].name, "山海");
        assert_eq!(books[0].book_url, "https://example.org/c");
        assert_eq!(
            RuleEngine::eval_rule_on(
                "$.name",
                r#"{"name":"山海"}"#,
                "https://example.org/",
                false
            )[0],
            "山海"
        );
        assert_eq!(
            RuleEngine::eval_rule_on(
                "@XPath://p/text()",
                "<p>甲</p>",
                "https://example.org/",
                false
            )[0],
            "甲"
        );
    }

    #[test]
    fn source_requests_support_post_headers_and_gbk() {
        use youji_reader_engine::crawler::{fetcher::HttpMethod, url_analyzer::analyze_url};
        let source: BookSource = serde_json::from_value(
            json!({"bookSourceUrl":"https://example.org/","bookSourceName":"示例"}),
        )
        .unwrap();
        let spec=analyze_url(r#"/books,{"method":"POST","body":"q={{key}}&p={{page}}","charset":"gbk","headers":{"X-Reader":"reader"}}"#,"中文",3,&source.book_source_url,&source).unwrap();
        assert_eq!(spec.method, HttpMethod::POST);
        assert_eq!(spec.url, "https://example.org/books");
        assert!(spec
            .headers
            .iter()
            .any(|(key, v)| key.eq_ignore_ascii_case("X-Reader") && v == "reader"));
        assert_eq!(spec.body.unwrap().to_uppercase(), "Q=%D6%D0%CE%C4&P=3");
    }
}
