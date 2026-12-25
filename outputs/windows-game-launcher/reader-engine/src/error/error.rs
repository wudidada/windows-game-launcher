use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("not found: {0}")]
    NotFound(String),
    #[error("bad request: {0}")]
    BadRequest(String),
    /// 内部错误。**保留 anyhow 的原始描述**：早先这里只写 `internal error`，
    /// 于是搜不到书时前端只看到「internal error」，分不清是网络不通、站点改版
    /// 还是脚本异常 —— 排查时只能反复加日志重跑。`{0:#}` 会把 anyhow 的
    /// context 链一并打印（`{0}` 只给最外层）。
    #[error("internal error: {0:#}")]
    Internal(#[from] anyhow::Error),
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),
}

/// Tauri requires command error types to be `Serialize`. We serialize to the
/// message string so the JS side rejects with a readable error (the old axum
/// layer returned an `{isSuccess:false, errorMsg}` JSON body; the IPC client
/// turns this into `new Error(message)`).
impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Serialize)]
pub struct ApiResponse<T> {
    #[serde(rename = "isSuccess")]
    pub is_success: bool,
    #[serde(rename = "errorMsg")]
    pub error_msg: String,
    pub data: Option<T>,
}

impl<T> ApiResponse<T> {
    pub fn ok(data: T) -> Self {
        Self {
            is_success: true,
            error_msg: "".to_string(),
            data: Some(data),
        }
    }
    pub fn err(message: impl Into<String>) -> Self {
        Self {
            is_success: false,
            error_msg: message.into(),
            data: None,
        }
    }
    pub fn err_with_data(message: impl Into<String>, data: T) -> Self {
        Self {
            is_success: false,
            error_msg: message.into(),
            data: Some(data),
        }
    }
}
