//! Export to PDF without the print dialog: WebKit prints the page of the
//! window that asks (the UI has put the note alone on it, under the print
//! style sheet) straight to a PDF file, on A4 paper.

use std::path::Path;

/// Prints the calling window's page to `path` as PDF; returns when the file is
/// written. The path must be absolute and end in `.pdf`.
pub async fn export<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    path: String,
) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.is_absolute()
        || target
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            != Some(true)
    {
        return Err(format!("not an absolute path to a .pdf file: {path}"));
    }
    if let Some(dir) = target.parent() {
        if !dir.is_dir() {
            return Err(format!("no such folder: {}", dir.display()));
        }
    }
    print_to(window, target).await
}

#[cfg(target_os = "linux")]
async fn print_to<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    target: &Path,
) -> Result<(), String> {
    use std::cell::RefCell;
    use std::rc::Rc;
    let uri = webkit2gtk::glib::filename_to_uri(target, None)
        .map_err(|e| e.to_string())?
        .to_string();
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    window
        .with_webview(move |wv| {
            use webkit2gtk::{PrintOperation, PrintOperationExt};
            let op = PrintOperation::new(&wv.inner());
            let settings = gtk::PrintSettings::new();
            // GTK names its file printer in the user's language.
            settings.set_printer(&webkit2gtk::glib::dgettext(Some("gtk30"), "Print to File"));
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT, Some("pdf"));
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI, Some(uri.as_str()));
            op.set_print_settings(&settings);
            let setup = gtk::PageSetup::new();
            setup.set_paper_size(&gtk::PaperSize::new(Some(gtk::PAPER_NAME_A4)));
            setup.set_top_margin(18.0, gtk::Unit::Mm);
            setup.set_bottom_margin(18.0, gtk::Unit::Mm);
            setup.set_left_margin(20.0, gtk::Unit::Mm);
            setup.set_right_margin(20.0, gtk::Unit::Mm);
            op.set_page_setup(&setup);
            // The operation must live until it reports; it drops itself then.
            let keep: Rc<RefCell<Option<PrintOperation>>> = Rc::new(RefCell::new(Some(op.clone())));
            let (done, failed) = (tx.clone(), tx);
            let (k1, k2) = (keep.clone(), keep);
            op.connect_failed(move |_, e| {
                let _ = failed.send(Err(e.to_string()));
                k1.borrow_mut().take();
            });
            op.connect_finished(move |_| {
                let _ = done.send(Ok(()));
                k2.borrow_mut().take();
            });
            op.print();
        })
        .map_err(|e| e.to_string())?;
    let target = target.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        // "finished" also follows "failed": the first message decides.
        let r = rx
            .recv_timeout(std::time::Duration::from_secs(120))
            .map_err(|_| "the PDF export did not finish".to_string())?;
        r?;
        match std::fs::metadata(&target) {
            Ok(m) if m.len() > 0 => Ok(()),
            _ => Err(format!("no PDF was written to {}", target.display())),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "linux"))]
async fn print_to<R: tauri::Runtime>(
    _window: tauri::WebviewWindow<R>,
    _target: &Path,
) -> Result<(), String> {
    Err("PDF export is only available on Linux".into())
}
