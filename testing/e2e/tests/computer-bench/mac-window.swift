import AppKit

let app = NSApplication.shared
let previous = NSWorkspace.shared.frontmostApplication
app.setActivationPolicy(.accessory)
let window = NSWindow(
  contentRect: NSRect(x: 160, y: 200, width: 520, height: 210),
  styleMask: [.titled], backing: .buffered, defer: false)
window.title = "TanStack AX test"
window.level = .floating
final class SaveCounter: NSObject {
  var count = 0
  @objc func save() { count += 1 }
}
let counter = SaveCounter()
let save = NSButton(title: "Save", target: counter, action: #selector(SaveCounter.save))
save.frame = NSRect(x: 10, y: 145, width: 120, height: 40)
window.contentView!.addSubview(save)
for (i, title) in ["Cascade", "Review", "Review", "Unavailable"].enumerated() {
  let b = NSButton(title: title, target: nil, action: nil)
  b.frame = NSRect(x: 10 + i * 124, y: 90, width: 120, height: 40)
  b.isEnabled = i != 3
  window.contentView!.addSubview(b)
}
let field = NSTextField(frame: NSRect(x: 20, y: 25, width: 180, height: 32))
let password = NSSecureTextField(frame: NSRect(x: 220, y: 25, width: 160, height: 32))
password.stringValue = "redacted"
let toggle = NSButton(checkboxWithTitle: "Wrap", target: nil, action: nil)
toggle.frame = NSRect(x: 390, y: 25, width: 110, height: 32)
for view in [field, password, toggle] { window.contentView!.addSubview(view) }
window.orderFrontRegardless()
let size = CGDisplayBounds(CGMainDisplayID()).size
print("\(Int(size.width)) \(Int(size.height))")
fflush(stdout)
DispatchQueue.global().async {
  while let command = readLine() {
    DispatchQueue.main.async {
      if command == "focus" {
        app.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
      } else if command == "change" {
        field.stringValue = "external edit"
      } else if command == "revise" {
        field.stringValue = "different draft"
      }
      print(counter.count)
      fflush(stdout)
    }
  }
  DispatchQueue.main.async {
    if app.isActive { previous?.activate() }
    app.terminate(nil)
  }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 40) { app.terminate(nil) }
app.run()
