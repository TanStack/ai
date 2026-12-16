import ApplicationServices
import AppKit
import Foundation

// A failed AX read invalidates this process and all of its element handles.
func attribute(_ item: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  switch AXUIElementCopyAttributeValue(item, key as CFString, &value) {
  case .success: return value
  case .attributeUnsupported, .noValue: return nil
  default: exit(1)
  }
}

func matches(_ item: AXUIElement, _ role: String, _ name: String) -> Bool {
  guard attribute(item, kAXRoleAttribute) as? String == role,
    attribute(item, kAXEnabledAttribute) as? Bool == true
  else { return false }
  let title = attribute(item, kAXTitleAttribute) as? String
  let label = title?.isEmpty == false ? title : attribute(item, kAXDescriptionAttribute) as? String
  return label == name
}

func bounds(_ item: AXUIElement) -> CGRect? {
  bounds(attribute(item, kAXPositionAttribute), attribute(item, kAXSizeAttribute))
}

func bounds(_ position: CFTypeRef?, _ size: CFTypeRef?) -> CGRect? {
  guard let p = position, CFGetTypeID(p) == AXValueGetTypeID(),
    let s = size, CFGetTypeID(s) == AXValueGetTypeID()
  else { return nil }
  var rect = CGRect.zero
  guard AXValueGetValue(p as! AXValue, .cgPoint, &rect.origin),
    AXValueGetValue(s as! AXValue, .cgSize, &rect.size), !rect.isEmpty
  else { return nil }
  return rect
}

func find(_ window: AXUIElement, _ role: String, _ name: String) -> AXUIElement? {
  var pending = [window]
  var found: AXUIElement?
  var budget = 1000
  while let item = pending.popLast() {
    budget -= 1
    if budget < 0 { return nil }
    if matches(item, role, name) {
      if found != nil { return nil }
      found = item
    }
    var value: CFTypeRef?
    switch AXUIElementCopyAttributeValue(item, kAXChildrenAttribute as CFString, &value) {
    case .success:
      guard let children = value as? [AXUIElement], pending.count + children.count <= budget else {
        return nil
      }
      pending.append(contentsOf: children)
    case .attributeUnsupported, .noValue: break
    default: return nil
    }
  }
  return found
}

func locate() -> [String: Int]? {
  guard AXIsProcessTrusted(),
    let data = readLine()?.data(using: .utf8),
    let query = try? JSONDecoder().decode(Query.self, from: data)
  else { return nil }
  let app = AXUIElementCreateApplication(query.pid)
  AXUIElementSetMessagingTimeout(app, 0.15)
  guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement],
    let window = windows.first,
    let target = find(window, query.role, query.name),
    let rect = bounds(target)
  else { return nil }

  let screen = CGDisplayBounds(CGMainDisplayID())
  guard screen.contains(rect) else { return nil }
  let x = (rect.midX * query.width / screen.width).rounded()
  let y = (rect.midY * query.height / screen.height).rounded()
  // Check the physical point the driver will use after rounding.
  let point = CGPoint(
    x: (x * screen.width / query.width).rounded(),
    y: (y * screen.height / query.height).rounded())
  var hit: AXUIElement?
  guard rect.contains(point),
    AXUIElementCopyElementAtPosition(
      AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
    let hit, CFEqual(hit, target), bounds(target) == rect,
    matches(target, query.role, query.name)
  else { return nil }
  return ["x": Int(x), "y": Int(y)]
}

struct Query: Decodable {
  let pid: Int32
  let role, name: String
  let width, height: Double
}

struct Step: Decodable {
  let type: String
  let id: Int?
  let text: String?
  let selected: Bool?
}

struct Control: Encodable {
  let id: Int
  let role, name: String
  let actions: [String]
  let focused: Bool
  let selected: Bool?
  let value: String?
}

func editableRange(_ item: AXUIElement) -> NSRange? {
  guard let raw = attribute(item, kAXSelectedTextRangeAttribute),
    CFGetTypeID(raw) == AXValueGetTypeID()
  else { return nil }
  var range = CFRange()
  guard AXValueGetValue(raw as! AXValue, .cfRange, &range) else { return nil }
  return NSRange(location: range.location, length: range.length)
}

func writable(_ item: AXUIElement, _ key: String) -> Bool {
  var result = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(item, key as CFString, &result) == .success
    && result.boolValue
}

// Chrome can acknowledge AXSelectedText without editing a contenteditable.
// Send one Unicode string to the owning process, without using the clipboard.
func insertUnicode(_ text: String, into pid: pid_t) -> Bool {
  // An unmapped key avoids sending a physical key like A or Return.
  guard text.contains(where: { $0 != "\n" }),
    text.unicodeScalars.allSatisfy({ $0 == "\n" || $0.properties.generalCategory != .control }),
    let down = CGEvent(keyboardEventSource: nil, virtualKey: .max, keyDown: true),
    let up = CGEvent(keyboardEventSource: nil, virtualKey: .max, keyDown: false)
  else { return false }
  let units = Array(text.utf16)
  for event in [down, up] {
    event.flags = []
    event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    event.postToPid(pid)
  }
  return true
}

// Chrome reports a placeholder newline for one empty block and can omit
// blank lines from AXValue. Check the contents of each paragraph.
func matchesBlocks(_ item: AXUIElement, _ text: String) -> Bool {
  let lines = text.components(separatedBy: "\n")
  guard let blocks = attribute(item, kAXChildrenAttribute) as? [AXUIElement],
    blocks.count == lines.count, blocks.count <= 256
  else { return false }
  for (block, line) in zip(blocks, lines) {
    guard attribute(block, kAXRoleAttribute) as? String == "AXGroup",
      let children = attribute(block, kAXChildrenAttribute) as? [AXUIElement]
    else { return false }
    if children.isEmpty && line.isEmpty { continue }
    guard children.count == 1, attribute(children[0], kAXRoleAttribute) as? String == "AXStaticText",
      attribute(children[0], kAXValueAttribute) as? String == line
    else { return false }
  }
  return true
}

// One round trip per node for metadata. Read values only after checking the role and protection.
let metadataKeys = [
  kAXRoleAttribute, "AXProtectedContent", kAXEnabledAttribute,
  kAXPositionAttribute, kAXSizeAttribute, kAXTitleAttribute,
  kAXFocusedAttribute, kAXChildrenAttribute,
]
func metadata(_ item: AXUIElement) -> [String: CFTypeRef] {
  var raw: CFArray?
  guard AXUIElementCopyMultipleAttributeValues(item, metadataKeys as CFArray, [], &raw) == .success,
    let values = raw as? [CFTypeRef], values.count == metadataKeys.count
  else { exit(1) }
  var result: [String: CFTypeRef] = [:]
  for (key, value) in zip(metadataKeys, values) {
    if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
      var error = AXError.success
      guard AXValueGetValue(value as! AXValue, .axError, &error) else { exit(1) }
      if error == .failure {
        result[key] = attribute(item, key)
      } else if error != .attributeUnsupported && error != .noValue {
        exit(1)
      }
    } else if CFGetTypeID(value) != CFNullGetTypeID() {
      result[key] = value
    }
  }
  return result
}

// Keep native references and private values here. Never resolve an old id by position or name.
struct Target {
  let item: AXUIElement
  let control: Control
  let text: String?
  let range: NSRange?

  init?(_ item: AXUIElement, _ id: Int, _ readText: Bool, _ info: [String: CFTypeRef]) {
    guard let role = info[kAXRoleAttribute] as? String,
      [
        "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXTextField",
        "AXTextArea", "AXStaticText",
      ].contains(role),
      role != "AXStaticText" || readText,
      info["AXProtectedContent"] as? Bool != true,
      info[kAXEnabledAttribute] as? Bool
        ?? (role == "AXTextArea" || role == "AXStaticText"),
      let frame = bounds(info[kAXPositionAttribute], info[kAXSizeAttribute]), CGDisplayBounds(CGMainDisplayID()).contains(frame)
    else { return nil }
    self.item = item
    let title = info[kAXTitleAttribute] as? String ?? ""
    let name =
      title.isEmpty && role != "AXTextArea" && role != "AXStaticText"
      ? (attribute(item, kAXDescriptionAttribute) as? String ?? "") : title
    guard name.utf8.count <= 512 else { return nil }
    var actions: [String] = []
    var selected: Bool?
    var text: String?
    var range: NSRange?
    let focused = info[kAXFocusedAttribute] as? Bool == true
    switch role {
    case "AXStaticText":
      guard let value = attribute(item, kAXValueAttribute) as? String
        ?? attribute(item, kAXDescriptionAttribute) as? String, value.utf16.count <= 16384
      else { return nil }
      text = value
    case "AXTextField", "AXTextArea":
      guard attribute(item, kAXSubroleAttribute) as? String != "AXSecureTextField",
        let value = attribute(item, kAXValueAttribute) as? String, value.utf16.count <= 16384
      else { return nil }
      text = value
      range = editableRange(item)
      if writable(item, kAXFocusedAttribute) { actions.append("focus") }
      if writable(item, kAXValueAttribute) { actions.append("fill") }
      if range != nil && writable(item, kAXSelectedTextAttribute) { actions.append("insert") }
      if role == "AXTextField" && focused {
        var names: CFArray?
        if AXUIElementCopyActionNames(item, &names) == .success,
          (names as? [String])?.contains(kAXConfirmAction) == true
        {
          actions.append("confirm")
        }
      }
    case "AXCheckBox", "AXRadioButton":
      guard let state = attribute(item, kAXValueAttribute) as? Int, state == 0 || state == 1 else {
        return nil
      }
      selected = state == 1
      actions.append("select")
    default: actions.append("press")
    }
    self.text = text
    self.range = range
    control = Control(
      id: id, role: role, name: name, actions: actions, focused: focused, selected: selected,
      value: readText ? text : nil)
  }

  func stillMatches(_ old: Target) -> Bool {
    CFEqual(item, old.item) && control.role == old.control.role && control.name == old.control.name
      && control.selected == old.control.selected && control.focused == old.control.focused
      && text == old.text && range == old.range
  }
}

final class Session {
  let app: AXUIElement
  let window: AXUIElement
  let document: String?
  let readText: Bool
  var observer: AXObserver?
  var targets: [Int: Target] = [:]
  var nextId = 1

  init?(_ pid: Int32, _ readText: Bool, _ requiredDocument: String?) {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.15)
    guard AXIsProcessTrusted(), let w = attribute(app, kAXFocusedWindowAttribute),
      CFGetTypeID(w) == AXUIElementGetTypeID()
    else { return nil }
    self.app = app
    window = w as! AXUIElement
    document = attribute(window, kAXDocumentAttribute) as? String
    self.readText = readText
    guard requiredDocument == nil || requiredDocument == document, active() else { return nil }
    if AXObserverCreate(pid, { _, _, _, _ in }, &observer) == .success, let observer {
      CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
      for event in [
        kAXValueChangedNotification, kAXFocusedUIElementChangedNotification,
        kAXFocusedWindowChangedNotification, kAXSelectedTextChangedNotification,
      ] {
        AXObserverAddNotification(observer, app, event as CFString, nil)
      }
    }
  }

  func active() -> Bool {
    guard attribute(app, kAXFrontmostAttribute) as? Bool == true,
      let w = attribute(app, kAXFocusedWindowAttribute), CFEqual(w, window),
      attribute(window, kAXDocumentAttribute) as? String == document,
      (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool
        != true
    else { return false }
    return true
  }

  func observe() -> [Control]? {
    guard active() else { return nil }
    var pending = [window]
    var fresh: [Int: Target] = [:]
    var budget = 1000
    var bytes = 0
    while let item = pending.popLast() {
      budget -= 1
      guard budget >= 0 else { return nil }
      let info = metadata(item)
      // Never walk through a secure field to its children.
      if info["AXProtectedContent"] as? Bool == true
        || (info[kAXRoleAttribute] as? String == "AXTextField"
          && attribute(item, kAXSubroleAttribute) as? String == "AXSecureTextField")
      {
        continue
      }
      let old = targets.values.first { CFEqual($0.item, item) }
      let id = old?.control.id ?? nextId
      if let candidate = Target(item, id, readText, info) {
        if old == nil { nextId += 1 }
        bytes += candidate.text?.utf8.count ?? 0
        guard bytes <= 262144, fresh.count < 256, fresh[id] == nil else { return nil }
        fresh[id] = candidate
      }
      if let children = info[kAXChildrenAttribute] as? [AXUIElement] {
        guard pending.count + children.count <= budget else { return nil }
        pending.append(contentsOf: children.reversed())
      }
    }
    guard active() else { return nil }
    targets = fresh
    return fresh.values.map { $0.control }.sorted { $0.id < $1.id }
  }

  func perform(_ step: Step) -> Bool {
    guard active(), let id = step.id, let old = targets[id],
      let owner = attribute(old.item, kAXWindowAttribute), CFEqual(owner, window),
      let current = Target(old.item, id, readText, metadata(old.item)), current.stillMatches(old),
      current.control.actions.contains(step.type),
      let frame = bounds(old.item)
    else { return false }
    let item = old.item
    let chromiumInsert = step.type == "insert" && current.control.role == "AXTextArea"
      && attribute(item, "ChromeAXNodeId") != nil
    var hit: AXUIElement?
    guard
      AXUIElementCopyElementAtPosition(
        AXUIElementCreateSystemWide(), Float(frame.midX), Float(frame.midY), &hit) == .success,
      let hit, active()
    else { return false }
    if !CFEqual(hit, item) {
      // Chromium can hit the editor's own empty paragraph.
      guard chromiumInsert, attribute(hit, kAXSubroleAttribute) as? String == "AXEmptyGroup",
        let parent = attribute(hit, kAXParentAttribute), CFEqual(parent, item),
        let editor = attribute(hit, "AXEditableAncestor"), CFEqual(editor, item)
      else { return false }
    }
    func set(_ key: String, _ value: CFTypeRef) -> Bool {
      AXUIElementSetAttributeValue(item, key as CFString, value) == .success
    }
    func press() -> Bool { AXUIElementPerformAction(item, kAXPressAction as CFString) == .success }
    let confirmed: () -> Bool
    switch step.type {
    case "press": return press() && active()
    case "confirm":
      return AXUIElementPerformAction(item, kAXConfirmAction as CFString) == .success && active()
    case "select":
      guard let selected = step.selected else { return false }
      if selected == current.control.selected { return true }
      guard press() else { return false }
      confirmed = { attribute(item, kAXValueAttribute) as? Int == (selected ? 1 : 0) }
    case "focus":
      guard current.control.focused || set(kAXFocusedAttribute, kCFBooleanTrue) else {
        return false
      }
      confirmed = { attribute(item, kAXFocusedAttribute) as? Bool == true }
    case "fill", "insert":
      guard let text = step.text, text.utf16.count <= 16384, let before = current.text else {
        return false
      }
      let expected: String
      if step.type == "insert" {
        guard current.control.focused, let range = current.range, range.location >= 0,
          range.length >= 0,
          range.location <= before.utf16.count, range.length <= before.utf16.count - range.location,
          let span = Range(range, in: before)
        else { return false }
        let placeholder = chromiumInsert && before == "\n" && range == NSRange(location: 0, length: 0)
          && matchesBlocks(item, "")
        expected = placeholder ? text : before.replacingCharacters(in: span, with: text)
        guard expected.utf16.count <= 16384 else { return false }
        if chromiumInsert {
          var pid: pid_t = 0
          guard AXUIElementGetPid(app, &pid) == .success, pid > 0,
            let editor = attribute(item, "AXEditableAncestor"), CFEqual(editor, item),
            active(), let focus = attribute(app, kAXFocusedUIElementAttribute), CFEqual(focus, item),
            insertUnicode(text, into: pid)
          else { return false }
        } else if !set(kAXSelectedTextAttribute, text as CFString) {
          return false
        }
      } else {
        expected = text
        guard set(kAXValueAttribute, text as CFString) else { return false }
      }
      confirmed = {
        attribute(item, kAXValueAttribute) as? String == expected
          || (chromiumInsert && expected.contains("\n\n") && matchesBlocks(item, expected))
      }
    default: return false
    }
    // Most apps update synchronously. Wake early on AX events and bound the
    // wait for apps that do not publish notifications.
    let deadline = ProcessInfo.processInfo.systemUptime + 0.4
    while active() {
      if confirmed() { return true }
      if ProcessInfo.processInfo.systemUptime >= deadline { break }
      CFRunLoopRunInMode(.defaultMode, 0.04, true)
    }
    return false
  }
}

func reply<T: Encodable>(_ response: T) throws {
  print(String(decoding: try JSONEncoder().encode(response), as: UTF8.self))
  fflush(stdout)
}
struct Scope: Decodable {
  let pid: Int32
  let readText: Bool
  let document: String?
}

struct Application: Encodable {
  let pid: Int32
  let bundleId: String
  let name: String
  let frontmost: Bool
}

if CommandLine.arguments.dropFirst().first == "applications" {
  let workspace = NSWorkspace.shared
  let frontmost = workspace.frontmostApplication?.processIdentifier
  try reply(workspace.runningApplications.compactMap { app -> Application? in
    guard app.activationPolicy == .regular, !app.isTerminated,
      let id = app.bundleIdentifier, let name = app.localizedName else { return nil }
    return Application(pid: app.processIdentifier, bundleId: id, name: name,
                       frontmost: app.processIdentifier == frontmost)
  })
} else if CommandLine.arguments.count == 1 {
  try reply(locate())
} else {
  guard let line = readLine(),
    let scope = try? JSONDecoder().decode(Scope.self, from: Data(line.utf8)),
    let session = Session(scope.pid, scope.readText, scope.document)
  else { exit(1) }
  while let line = readLine() {
    let step = try JSONDecoder().decode(Step.self, from: Data(line.utf8))
    if step.type == "observe" {
      guard let controls = session.observe() else { exit(1) }
      try reply(controls)
    } else {
      let ok = session.perform(step)
      try reply(ok)
      if !ok { break }
    }
  }
}
