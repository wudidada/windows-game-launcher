//! 从独立登录/验证窗口读回 Cookie、localStorage 与页面状态，并同步回书源会话。

#[derive(Debug, Clone)]
pub struct CookieRecord {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
}
