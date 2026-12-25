use super::*;
use tauri::WebviewWindow;

const KEY: &str = "readerWindow";

#[derive(Serialize, Deserialize)]
struct Placement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

fn load(root: &Path) -> Option<Placement> {
    serde_json::from_str(&config(&open(root).ok()?, KEY).ok()?).ok()
}

// 只在关闭阅读窗口时落盘，不把拖动窗口的事件写进书库或 WebDAV。
pub(super) fn remember(w: &WebviewWindow, root: &Path) -> Result<()> {
    if w.is_minimized().map_err(err)? {
        return Ok(());
    }
    let maximized = w.is_maximized().map_err(err)?;
    let pos = w.outer_position().map_err(err)?;
    let size = w.outer_size().map_err(err)?;
    let mut saved = Placement {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized,
    };
    if maximized {
        saved = load(root).unwrap_or(saved);
        saved.maximized = true;
    }
    set(
        &open(root)?,
        KEY,
        &serde_json::to_string(&saved).map_err(err)?,
    )
}

pub(super) fn restore(w: &WebviewWindow, root: &Path) {
    let saved = load(root);
    let monitor = saved
        .as_ref()
        .and_then(|p| {
            w.available_monitors().ok()?.into_iter().find(|m| {
                let a = m.work_area();
                let x = i64::from(p.x) + i64::from(p.width) / 2;
                let y = i64::from(p.y) + i64::from(p.height) / 2;
                let left = i64::from(a.position.x);
                let top = i64::from(a.position.y);
                (left..left + i64::from(a.size.width)).contains(&x)
                    && (top..top + i64::from(a.size.height)).contains(&y)
            })
        })
        .or_else(|| w.current_monitor().ok().flatten());
    let Some(m) = monitor else {
        let _ = w.center();
        return;
    };
    let a = m.work_area();
    let Ok(outer) = w.outer_size() else {
        return;
    };
    let width = saved
        .as_ref()
        .map_or(outer.width, |p| p.width)
        .min(a.size.width);
    let height = saved
        .as_ref()
        .map_or(outer.height, |p| p.height)
        .min(a.size.height);
    let dx = a.size.width.saturating_sub(width) as i32;
    let dy = a.size.height.saturating_sub(height) as i32;
    let x = a.position.x;
    let y = a.position.y;
    let (left, top) = saved
        .as_ref()
        .map(|p| (p.x.clamp(x, x + dx), p.y.clamp(y, y + dy)))
        .unwrap_or((x + dx / 2, y + dy / 2));
    // 无边框窗口带阴影时，按客户区设置尺寸会重复计入标题栏高度。
    // 保存与恢复均使用物理外框，一次完成定位与缩放。
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
        };
        // SAFETY: hwnd 属于刚创建且尚未显示的阅读窗口，NOZORDER 忽略第二个参数。
        unsafe {
            SetWindowPos(
                hwnd.0 as _,
                std::ptr::null_mut(),
                left,
                top,
                width as i32,
                height as i32,
                SWP_NOACTIVATE | SWP_NOZORDER,
            );
        }
    }
    if saved.is_some_and(|p| p.maximized) {
        let _ = w.maximize();
    }
}
