import AppKit
import WebKit

@MainActor
final class Shelves: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let root = Bundle.main.bundleURL.deletingLastPathComponent()
    let smoke = CommandLine.arguments.contains("--smoke")
    let web = WKWebView()
    var window: NSWindow!
    var server: Process?
    var indexer: Process?
    var lifetime: Pipe?
    var endpoint: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        menu.addItem(withTitle: "Shelves", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "Quit Shelves", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = NSMenu(title: "Library")
        menu.addItem(withTitle: "Library", action: nil, keyEquivalent: "").submenu = file
        file.addItem(withTitle: "Index Folder…", action: #selector(chooseFolder), keyEquivalent: "o").target = self
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = NSMenu(title: "Edit")
        menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        for (name, key) in [("Undo", "z"),("Cut","x"),("Copy","c"),("Paste","v"),("Select All","a")] {
            let selector = NSSelectorFromString(name == "Select All" ? "selectAll:" : name.lowercased() + ":")
            edit.addItem(withTitle: name, action: selector, keyEquivalent: key)
        }
        edit.addItem(withTitle: "Find", action: #selector(find), keyEquivalent: "f").target = self
        NSApp.mainMenu = menu
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Shelves"
        window.minSize = NSSize(width: 850, height: 580)
        window.center()
        window.isReleasedWhenClosed = false
        web.navigationDelegate = self
        window.contentView = web
        if !smoke {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        let demo = smoke || !FileManager.default.fileExists(atPath: root.appendingPathComponent(".shelves/library/books.sqlite").path)
        launch(demo: demo)
        if smoke {
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { self.finishTest(false) }
        }
    }

    func node(_ args: [String]) -> Process {
        let process = Process()
        let binary = Bundle.main.object(forInfoDictionaryKey: "ShelvesNode") as? String ?? "/opt/homebrew/bin/node"
        process.executableURL = URL(fileURLWithPath: binary)
        process.currentDirectoryURL = root
        process.arguments = args
        var env = ProcessInfo.processInfo.environment
        env["PORT"] = "0"
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        process.environment = env
        return process
    }

    func launch(demo: Bool) {
        let child = node(["server/http.ts","--native"] + (demo ? ["--demo"] : []))
        lifetime = Pipe()
        child.standardInput = lifetime
        let output = Pipe()
        child.standardOutput = output
        server = child
        do { try child.run() } catch { failure(error.localizedDescription); return }
        DispatchQueue.global().async {
            let data = output.fileHandleForReading.availableData
            let value = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            DispatchQueue.main.async {
                guard child === self.server else { return }
                guard let url = URL(string: value), url.host == "127.0.0.1" else {
                    self.failure("Couldn’t start the catalog. Keep Shelves.app in the built project folder.")
                    return
                }
                self.endpoint = url
                self.web.load(URLRequest(url: url))
            }
        }
    }

    @objc func chooseFolder() {
        guard indexer == nil else { return }
        let panel = NSOpenPanel()
        panel.message = "Index your library folder in place. Use the same folder to refresh the catalog."
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        guard panel.runModal() == .OK, let dir = panel.url else { return }
        let process = node(["server/index.ts",dir.path])
        process.terminationHandler = { child in
            DispatchQueue.main.async {
                self.indexer = nil
                self.window.title = "Shelves"
                if child.terminationStatus != 0 {
                    self.failure("Some files could not be indexed. Check the drive, the original library folder and the Poppler installation.")
                }
                let db = self.root.appendingPathComponent(".shelves/library/books.sqlite")
                if FileManager.default.fileExists(atPath: db.path) {
                    self.stopServer()
                    self.launch(demo: false)
                }
            }
        }
        do {
            try process.run()
            indexer = process
            window.title = "Shelves — Indexing " + dir.lastPathComponent
        } catch { failure(error.localizedDescription) }
    }

    @objc func find() { web.evaluateJavaScript("document.getElementById('search')?.focus()") }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, url.host == endpoint?.host,
              url.port == endpoint?.port, url.scheme == "http" else { decisionHandler(.cancel); return }
        decisionHandler(url.path.hasPrefix("/original/") ? .download : .allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            completionHandler(nil)
            failure("Original unavailable. Check the drive and refresh the catalog.")
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smoke else { return }
        webView.callAsyncJavaScript("""
            for (let i=0;i<100;i++) {
                if(document.querySelectorAll('.book img').length===18) return true
                await new Promise(r=>setTimeout(r,100))
            }
            return false
            """, arguments: [:], in: nil, in: .page) { result in
                self.finishTest((try? result.get() as? Bool) == true)
            }
    }

    func finishTest(_ success: Bool) {
        print(success ? "WKWebView loaded all 18 demo books" : "WKWebView smoke test failed")
        stopServer()
        exit(success ? 0 : 1)
    }

    func failure(_ message: String) {
        if smoke { print(message); finishTest(false) }
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
    }

    func stopServer() {
        try? lifetime?.fileHandleForWriting.close()
        if let server, server.isRunning { server.terminate() }
        server = nil
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        stopServer()
        if let indexer, indexer.isRunning { indexer.terminate() }
    }
}

@main
struct Main {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = Shelves()
        app.setActivationPolicy(delegate.smoke ? .accessory : .regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
