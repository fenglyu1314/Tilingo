//! D-070. 主线程创建 WebView2 时，独立窗口线程继续处理绘制与消息。
use std::sync::{mpsc, Arc, Mutex};
use tauri::{State, WebviewWindow};

#[cfg(windows)]
#[path = "splash.rs"]
mod splash;

type ProgressSender = mpsc::Sender<(usize, String)>;

#[derive(Clone)]
pub struct Startup(Arc<Mutex<Option<ProgressSender>>>);

impl Startup {
    pub fn begin() -> Self {
        let (tx, rx) = mpsc::channel();
        let startup = Self(Arc::new(Mutex::new(Some(tx))));
        #[cfg(windows)]
        {
            let guard = startup.clone();
            if std::thread::Builder::new()
                .name("splash".into())
                .spawn(move || {
                    splash::run(rx, guard);
                })
                .is_err()
            {
                fail("无法创建启动窗口线程，请重新启动 Tilingo。");
            }
        }
        #[cfg(not(windows))]
        drop(rx);
        startup
    }

    fn update(&self, completed: usize, status: &str) {
        if let Some(tx) = self.0.lock().unwrap().as_ref() {
            let _ = tx.send((completed, status.to_owned()));
        }
    }

    pub fn page(&self) {
        self.update(1, "正在加载工作区…");
    }

    pub fn finish(&self) -> bool {
        self.0.lock().unwrap().take().is_some()
    }
}

pub fn fail(message: &str) -> ! {
    #[cfg(windows)]
    splash::alert(message);
    eprintln!("{message}");
    std::process::exit(1)
}

// 1 个原生初始化阶段、1 次工作区挂载、6 项异步任务。
pub const STEPS: usize = 8;

#[tauri::command]
pub fn startup_progress(
    window: WebviewWindow,
    state: State<'_, Startup>,
    remaining: usize,
    status: String,
) -> Result<(), String> {
    if window.label() != "main" || remaining > STEPS - 2 {
        return Err("启动状态无效".into());
    }
    state.update(STEPS - remaining, &status);
    if remaining > 0 {
        return Ok(());
    }
    // 重载或重复通知不能把已经最小化的窗口再次弹出。
    if state.0.lock().unwrap().is_some() {
        if let Err(err) = window.show() {
            state.finish();
            fail(&format!("无法显示工作区。\n{err}"));
        }
        if state.finish() {
            let _ = window.set_focus();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn startup_handoff_is_one_shot() {
        let (tx, rx) = mpsc::channel();
        let startup = Startup(Arc::new(Mutex::new(Some(tx))));
        startup.page();
        assert_eq!(rx.recv().unwrap().0, 1);
        assert!(startup.finish());
        startup.page();
        assert!(!startup.finish());
        assert!(rx.recv().is_err());
    }
}
