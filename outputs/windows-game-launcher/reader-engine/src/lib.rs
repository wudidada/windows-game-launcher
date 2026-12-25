pub mod guard;
pub mod parser {
 pub mod html;
 pub mod js;
 pub mod js_binary;
 pub mod jsonpath;
 pub mod rule_analyzer;
 pub mod rule_engine;
 pub mod special_content_protector;
}
pub mod crawler {
 pub mod http_client;
 pub mod fetcher;
 pub mod source_session;
 pub mod url_analyzer;
}
pub mod storage {
 pub mod cache { pub mod file_cache; }
}
pub mod model {
 pub mod book;
 pub mod book_chapter;
 pub mod book_source;
 pub mod rule;
 pub mod search;
 pub mod cache_manifest;
}
pub mod service {
 pub mod book_service;
 pub mod source_browser;
 pub mod source_login;
 pub mod webview_cookies;
}
pub mod error {
 pub mod error;
}
pub mod util {
 pub mod text;
 pub mod hash;
}
pub mod api {
 pub mod protocol;
}

tokio::task_local! {pub static READ_CONTEXT: parser::js::JsBookContext;}
