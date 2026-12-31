import ApplicationServices
import AppKit
import Foundation
import ScreenCaptureKit
import CoreImage

// A disappearing child invalidates the snapshot. Only a read-only
// observation may start again, never the check that authorizes an action.
enum SnapshotError: Error { case changed }

func readAttribute(_ item: AXUIElement, _ key: String) throws -> CFTypeRef? {
  var value: CFTypeRef?
  switch AXUIElementCopyAttributeValue(item, key as CFString, &value) {
  case .success: return value
  case .attributeUnsupported, .noValue: return nil
  case .invalidUIElement, .cannotComplete, .failure: throw SnapshotError.changed
  default: exit(1)
  }
}

func attribute(_ item: AXUIElement, _ key: String) -> CFTypeRef? {
  do { return try readAttribute(item, key) } catch { exit(1) }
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

// Chromium may hit the label inside a button or a link. Never cross another control.
func hitsControl(_ hit: AXUIElement, _ target: AXUIElement, _ role: String) -> Bool {
  if CFEqual(hit, target) { return true }
  guard ["AXButton", "AXLink", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXStaticText"]
    .contains(role) else { return false }
  var node = hit
  for _ in 0..<8 {
    var names: CFArray?
    guard let childRole = attribute(node, kAXRoleAttribute) as? String,
      childRole == "AXStaticText" || childRole == "AXGroup",
      !writable(node, kAXFocusedAttribute),
      AXUIElementCopyActionNames(node, &names) == .success,
      let actions = names as? [String], !actions.contains(kAXPressAction),
      let parent = attribute(node, kAXParentAttribute),
      CFGetTypeID(parent) == AXUIElementGetTypeID()
    else { return false }
    if CFEqual(parent, target) { return true }
    node = parent as! AXUIElement
  }
  return false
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
    let hit, hitsControl(hit, target, query.role), bounds(target) == rect,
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
  let tab: Int?
  let app: String?
  let path: [String]?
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

func editableRange(_ item: AXUIElement) throws -> NSRange? {
  guard let raw = try readAttribute(item, kAXSelectedTextRangeAttribute),
    CFGetTypeID(raw) == AXValueGetTypeID()
  else { return nil }
  var range = CFRange()
  guard AXValueGetValue(raw as! AXValue, .cfRange, &range) else { return nil }
  return NSRange(location: range.location, length: range.length)
}

// Chrome reads a line break in a rich text editor back as "\n" + U+200B.
func chromiumText(_ text: String) -> String {
  text.replacingOccurrences(of: "\n\u{200B}", with: "\n")
}

func writable(_ item: AXUIElement, _ key: String) -> Bool {
  var result = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(item, key as CFString, &result) == .success
    && result.boolValue
}

// One round trip per node for metadata. Read values only after checking the role and protection.
let metadataKeys = [
  kAXRoleAttribute, "AXProtectedContent", kAXEnabledAttribute,
  kAXPositionAttribute, kAXSizeAttribute, kAXTitleAttribute,
  kAXFocusedAttribute, kAXChildrenAttribute, kAXSubroleAttribute,
]
func metadata(_ item: AXUIElement) throws -> [String: CFTypeRef] {
  var raw: CFArray?
  guard AXUIElementCopyMultipleAttributeValues(item, metadataKeys as CFArray, [], &raw) == .success,
    let values = raw as? [CFTypeRef], values.count == metadataKeys.count
  else { throw SnapshotError.changed }
  var result: [String: CFTypeRef] = [:]
  for (key, value) in zip(metadataKeys, values) {
    if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
      var error = AXError.success
      guard AXValueGetValue(value as! AXValue, .axError, &error) else { exit(1) }
      if error == .failure {
        result[key] = try readAttribute(item, key)
      } else if error == .invalidUIElement || error == .cannotComplete {
        throw SnapshotError.changed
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
  let chromium: Bool

  init?(_ item: AXUIElement, _ id: Int, _ readText: Bool, _ info: [String: CFTypeRef]) throws {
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
      ? (try readAttribute(item, kAXDescriptionAttribute) as? String ?? "") : title
    guard name.utf8.count <= 512 else { return nil }
    var actions: [String] = []
    var selected: Bool?
    var text: String?
    var range: NSRange?
    var chromium = false
    let focused = info[kAXFocusedAttribute] as? Bool == true
    switch role {
    case "AXStaticText":
      guard let value = try readAttribute(item, kAXValueAttribute) as? String
        ?? readAttribute(item, kAXDescriptionAttribute) as? String, value.utf16.count <= 16384
      else { return nil }
      text = value
      // Chromium exposes some ARIA options as pressable text in a list.
      if try readAttribute(item, "ChromeAXNodeId") != nil {
        var names: CFArray?
        if AXUIElementCopyActionNames(item, &names) == .success,
          (names as? [String])?.contains("AXPress") == true {
          var parent = item
          for _ in 0..<6 {
            guard let raw = try readAttribute(parent, kAXParentAttribute),
              CFGetTypeID(raw) == AXUIElementGetTypeID() else { break }
            parent = raw as! AXUIElement
            let role = try readAttribute(parent, kAXRoleAttribute) as? String
            if role == "AXList" { actions.append("press"); break }
            if role != "AXGroup" { break }
          }
        }
      }
    case "AXTextField", "AXTextArea":
      guard try readAttribute(item, kAXSubroleAttribute) as? String != "AXSecureTextField",
        let value = try readAttribute(item, kAXValueAttribute) as? String, value.utf16.count <= 16384
      else { return nil }
      text = value
      range = try editableRange(item)
      if writable(item, kAXFocusedAttribute) { actions.append("focus") }
      if writable(item, kAXValueAttribute) { actions.append("fill") }
      chromium = try readAttribute(item, "ChromeAXNodeId") != nil
      if let range {
        if chromium {
          // Chrome can acknowledge AXSelectedText without editing. AXValue
          // writes to this element, but replaces the entire value. Only use
          // it for a leaf text area when that is exactly the selected range.
          if focused && role == "AXTextArea" && actions.contains("fill"),
            range == NSRange(location: 0, length: value.utf16.count),
            (info[kAXChildrenAttribute] as? [AXUIElement])?.isEmpty == true
          {
            actions.append("insert")
          }
        } else if writable(item, kAXSelectedTextAttribute) {
          actions.append("insert")
        }
      }
      if role == "AXTextField" && focused {
        var names: CFArray?
        if AXUIElementCopyActionNames(item, &names) == .success,
          (names as? [String])?.contains(kAXConfirmAction) == true
        {
          actions.append("confirm")
        }
      }
    case "AXCheckBox", "AXRadioButton":
      guard let state = try readAttribute(item, kAXValueAttribute) as? Int, state == 0 || state == 1 else {
        return nil
      }
      selected = state == 1
      actions.append("select")
    default: actions.append("press")
    }
    self.text = text
    self.range = range
    self.chromium = chromium
    control = Control(
      id: id, role: role, name: name, actions: actions, focused: focused, selected: selected,
      value: readText ? (chromium ? text.map(chromiumText) : text) : nil)
  }

  func stillMatches(_ old: Target) -> Bool {
    CFEqual(item, old.item) && control.role == old.control.role && control.name == old.control.name
      && control.selected == old.control.selected && control.focused == old.control.focused
      && text == old.text && range == old.range && chromium == old.chromium
      && control.actions == old.control.actions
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

  // A web dialog can sit above hundreds of unrelated controls. Stay inside
  // the focused dialog and recheck its identity before every action.
  private func focusedDialog() throws -> AXUIElement? {
    guard let focus = try readAttribute(app, kAXFocusedUIElementAttribute),
      CFGetTypeID(focus) == AXUIElementGetTypeID() else { return nil }
    var node = focus as! AXUIElement
    for _ in 0..<32 {
      if CFEqual(node, window) { break }
      if try readAttribute(node, kAXSubroleAttribute) as? String == "AXApplicationDialog",
        let owner = try readAttribute(node, kAXWindowAttribute), CFEqual(owner, window) {
        return node
      }
      guard let parent = try readAttribute(node, kAXParentAttribute),
        CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
      node = parent as! AXUIElement
    }
    return nil
  }

  private func readTargets() throws -> (controls: [Int: Target], announcing: Bool)? {
    var announcing = false
    guard active() else { return nil }
    var pending = [(try focusedDialog() ?? window, false)]
    var fresh: [Int: Target] = [:]
    var budget = 1000
    var bytes = 0
    while let (item, status) = pending.popLast() {
      budget -= 1
      guard budget >= 0 else { return nil }
      let info = try metadata(item)
      // Never walk through a secure field to its children.
      if info["AXProtectedContent"] as? Bool == true
        || (info[kAXRoleAttribute] as? String == "AXTextField"
          && info[kAXSubroleAttribute] as? String == "AXSecureTextField")
      {
        continue
      }
      let old = targets.values.first { CFEqual($0.item, item) }
      let id = old?.control.id ?? nextId
      if let candidate = try Target(item, id, readText, info) {
        if old == nil { nextId += 1 }
        if status && candidate.text?.isEmpty == false { announcing = true }
        bytes += candidate.text?.utf8.count ?? 0
        guard bytes <= 262144, fresh.count < 256, fresh[id] == nil else { return nil }
        fresh[id] = candidate
      }
      // Chromium repeats editor contents as static text below the field.
      if let role = info[kAXRoleAttribute] as? String,
        role == "AXTextField" || role == "AXTextArea" { continue }
      if let children = info[kAXChildrenAttribute] as? [AXUIElement] {
        let inStatus = status || info[kAXSubroleAttribute] as? String == "AXApplicationStatus"
        guard pending.count + children.count <= budget else { return nil }
        pending.append(contentsOf: children.reversed().map { ($0, inStatus) })
      }
    }
    guard active() else { return nil }
    return (fresh, announcing)
  }

  func observe() -> [Control]? {
    // Chromium briefly announces the result count above a newly opened list.
    // Wait for that row to clear before handing out handles. Persistent status
    // messages still participate in the same full observation check.
    let deadline = ProcessInfo.processInfo.systemUptime + 0.4
    repeat {
      let fresh: [Int: Target]
      let announcing: Bool
      do {
        guard let snapshot = try readTargets() else { return nil }
        (fresh, announcing) = snapshot
      } catch {
        guard active() && ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        CFRunLoopRunInMode(.defaultMode, 0.02, true)
        continue
      }
      if announcing && ProcessInfo.processInfo.systemUptime < deadline
        && fresh.values.contains(where: {
          $0.control.role == "AXStaticText" && $0.control.actions.contains("press")
        })
      {
        CFRunLoopRunInMode(.defaultMode, 0.02, true)
        continue
      }
      targets = fresh
      return fresh.values.map { $0.control }.sorted { $0.id < $1.id }
    } while true
  }

  func menu(_ path: [String]) -> Bool {
    guard (2...8).contains(path.count), active(),
      let bar = attribute(app, kAXMenuBarAttribute),
      CFGetTypeID(bar) == AXUIElementGetTypeID() else { return false }
    var parent = bar as! AXUIElement
    for (index, label) in path.enumerated() {
      guard !label.isEmpty, active(),
        let children = attribute(parent, kAXChildrenAttribute) as? [AXUIElement]
      else { return false }
      let matches = children.filter { item in
        guard let title = attribute(item, kAXTitleAttribute) as? String else { return false }
        return title == label || title == label + "…" || title == label + "..."
      }
      guard matches.count == 1, let item = matches.first,
        attribute(item, kAXEnabledAttribute) as? Bool == true else { return false }
      let sub = attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
      if index == path.count - 1 {
        guard sub.isEmpty, active() else { return false }
        return AXUIElementPerformAction(item, kAXPressAction as CFString) == .success
      }
      guard sub.count == 1, let next = sub.first,
        attribute(next, kAXRoleAttribute) as? String == "AXMenu" else { return false }
      parent = next
    }
    return false
  }

  private func switchTo(_ step: Step) -> Bool {
    let deadline = ProcessInfo.processInfo.systemUptime + 0.8
    if let name = step.app, !name.isEmpty, step.tab == nil {
      let matches = NSWorkspace.shared.runningApplications.filter {
        $0.activationPolicy == .regular && $0.localizedName == name && !$0.isTerminated
      }
      guard matches.count == 1, let target = matches.first, active(),
        target.activate(options: []) else { return false }
      while ProcessInfo.processInfo.systemUptime < deadline {
        if target.isActive { return true }
        CFRunLoopRunInMode(.defaultMode, 0.015, true)
      }
      return false
    }
    guard let number = step.tab, number > 0 else { return false }
    var stack = [window], tabs: [AXUIElement] = []
    var budget = 500
    while let item = stack.popLast() {
      budget -= 1
      guard budget >= 0 else { return false }
      // Only the browser chrome can supply tab targets.
      if attribute(item, kAXRoleAttribute) as? String == "AXWebArea" { continue }
      if attribute(item, kAXSubroleAttribute) as? String == "AXTabButton" {
        tabs.append(item)
      } else if let children = attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
        stack.append(contentsOf: children.reversed())
      }
    }
    guard number <= tabs.count, active() else { return false }
    let target = tabs[number-1]
    guard attribute(target,kAXEnabledAttribute) as? Bool == true,
      AXUIElementPerformAction(target, kAXPressAction as CFString) == .success else { return false }
    while ProcessInfo.processInfo.systemUptime < deadline {
      guard attribute(app,kAXFrontmostAttribute) as? Bool == true,
        let w = attribute(app,kAXFocusedWindowAttribute), CFEqual(w,window) else { return false }
      if attribute(target,kAXValueAttribute) as? Int == 1 { return true }
      CFRunLoopRunInMode(.defaultMode, 0.015, true)
    }
    return false
  }

  func perform(_ step: Step) -> Bool {
    // Approval can depend on another field or on a control being absent.
    // Compare the whole observation, including private values, before acting.
    guard let live = try? readTargets()?.controls, live.count == targets.count,
      targets.allSatisfy({ live[$0.key]?.stillMatches($0.value) == true }) else { return false }
    if step.type == "switch" { return switchTo(step) }
    if step.type == "menu", let path = step.path { return menu(path) }
    guard let id = step.id, let old = targets[id],
      let owner = attribute(old.item, kAXWindowAttribute), CFEqual(owner, window),
      let current = try? Target(old.item, id, readText, metadata(old.item)), current.stillMatches(old),
      current.control.actions.contains(step.type),
      let frame = bounds(old.item)
    else { return false }
    let item = old.item
    var hit: AXUIElement?
    guard
      AXUIElementCopyElementAtPosition(
        AXUIElementCreateSystemWide(), Float(frame.midX), Float(frame.midY), &hit) == .success,
      let hit
    else { return false }
    if !hitsControl(hit, item, current.control.role) {
      // Chromium can hit the editor's own empty paragraph.
      guard current.chromium, step.type == "fill", current.control.role == "AXTextArea",
        attribute(hit, kAXSubroleAttribute) as? String == "AXEmptyGroup",
        let parent = attribute(hit, kAXParentAttribute), CFEqual(parent, item),
        let editor = attribute(hit, "AXEditableAncestor"), CFEqual(editor, item)
      else { return false }
    }
    guard active() else { return false }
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
        expected = before.replacingCharacters(in: span, with: text)
        guard expected.utf16.count <= 16384, active(),
          let focus = attribute(app, kAXFocusedUIElementAttribute), CFEqual(focus, item),
          set(current.chromium ? kAXValueAttribute : kAXSelectedTextAttribute, text as CFString)
        else { return false }
      } else {
        expected = text
        guard set(kAXValueAttribute, text as CFString) else { return false }
      }
      confirmed = {
        guard let now = attribute(item, kAXValueAttribute) as? String else { return false }
        return now == expected || (current.chromium && chromiumText(now) == chromiumText(expected))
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

// Keys go to the focused element of any process, also Spotlight, which does
// not become the frontmost app. nil when macOS cannot tell.
func focusOnMainDisplay() -> Bool? {
  guard AXIsProcessTrusted() else { return nil }
  let system = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(system, 0.15)
  guard let focused = try? readAttribute(system, kAXFocusedUIElementAttribute),
    CFGetTypeID(focused) == AXUIElementGetTypeID()
  else { return nil }
  let element = focused as! AXUIElement
  let frame = { (item: AXUIElement) in
    bounds(try? readAttribute(item, kAXPositionAttribute), try? readAttribute(item, kAXSizeAttribute))
  }
  var area = frame(element)
  if area == nil, let window = try? readAttribute(element, kAXWindowAttribute),
    CFGetTypeID(window) == AXUIElementGetTypeID() {
    area = frame(window as! AXUIElement)
  }
  guard let area else { return nil }
  return CGDisplayBounds(CGMainDisplayID()).contains(CGPoint(x: area.midX, y: area.midY))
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

// The capture queue owns the latest complete image. Encode only on demand.
@available(macOS 14.0, *)
final class Frames: NSObject, SCStreamOutput, SCStreamDelegate {
  let queue = DispatchQueue(label: "tanstack.frames")
  let context = CIContext()
  var latest: CVPixelBuffer?
  var png: String?
  func stream(_ stream: SCStream, didStopWithError error: Error) { exit(1) }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
              of type: SCStreamOutputType) {
    guard sample.isValid,
      let metadata = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let status = metadata.first?[.status] as? Int else { return }
    if status == SCFrameStatus.idle.rawValue { return }
    latest = status == SCFrameStatus.complete.rawValue ? sample.imageBuffer : nil
    png = nil
  }

  func serve() {
    while readLine() != nil {
      // Allow the compositor to publish the effect of the preceding input.
      Thread.sleep(forTimeInterval: 0.04)
      var encoded: String?
      for _ in 0..<100 {
        encoded = queue.sync {
          guard let frame = latest else { return nil }
          if let png { return png }
          let image = CIImage(cvPixelBuffer: frame)
          guard let cg = context.createCGImage(image, from: image.extent),
            let bytes = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
          else { return nil }
          png = bytes.base64EncodedString()
          return png
        }
        if encoded != nil { break }
        Thread.sleep(forTimeInterval: 0.01)
      }
      guard let encoded,
        (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool != true
      else { exit(1) }
      print(encoded)
      fflush(stdout)
    }
  }
}

// Capture outside Node. RobotJS can crash the process when CoreGraphics
// returns a null image. ScreenCaptureKit reports a failure instead.
@available(macOS 14.0, *)
func capture(_ args: [String]) async throws {
  let dimensions = args.compactMap { Int($0) }
  guard dimensions.count == args.count, dimensions.count == 2 || dimensions.count == 4,
    dimensions[0] > 0, dimensions[1] > 0 else { exit(1) }
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
    else { exit(1) }
  let filter = SCContentFilter(display: display, excludingWindows: [])
  let config = SCStreamConfiguration()
  config.showsCursor = false
  config.width = dimensions[0]
  config.height = dimensions[1]
  if dimensions.count == 4 {
    config.sourceRect = CGRect(x: dimensions[2], y: dimensions[3], width: config.width, height: config.height)
    let scale = Int(filter.pointPixelScale)
    config.width *= scale
    config.height *= scale
  }
  if CommandLine.arguments[1] == "stream" {
    config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    config.queueDepth = 4
    let frames = Frames()
    let stream = SCStream(filter: filter, configuration: config, delegate: frames)
    try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: frames.queue)
    try await stream.startCapture()
    frames.serve()
    try await stream.stopCapture()
    return
  }
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
  guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { exit(1) }
  FileHandle.standardOutput.write(png)
}

if let mode = CommandLine.arguments.dropFirst().first, mode == "capture" || mode == "stream" {
  guard #available(macOS 14.0, *) else { exit(1) }
  Task {
    do { try await capture(Array(CommandLine.arguments.dropFirst(2))) }
    catch { exit(1) }
    exit(0)
  }
  dispatchMain()
} else if CommandLine.arguments.dropFirst().first == "applications" {
  let workspace = NSWorkspace.shared
  let frontmost = workspace.frontmostApplication?.processIdentifier
  try reply(workspace.runningApplications.compactMap { app -> Application? in
    guard app.activationPolicy == .regular, !app.isTerminated,
      let id = app.bundleIdentifier, let name = app.localizedName else { return nil }
    return Application(pid: app.processIdentifier, bundleId: id, name: name,
                       frontmost: app.processIdentifier == frontmost)
  })
} else if CommandLine.arguments.dropFirst().first == "focus" {
  try reply(focusOnMainDisplay())
} else if CommandLine.arguments.count == 1 {
  try reply(locate())
} else {
  // Node warns once for this code. Each other failure exits with 1.
  guard AXIsProcessTrusted() else { exit(2) }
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
