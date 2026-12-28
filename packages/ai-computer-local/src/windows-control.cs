using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;

// One process owns one session. Only the helper holds UI Automation references.
class WindowsControl
{
    delegate bool WindowCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(NativePoint point);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(NativePoint point, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(
        IntPtr window, uint attribute, out uint value, int size);

    struct NativePoint { public int x, y; }
    struct NativeRect { public int left, top, right, bottom; }
    const uint GA_ROOT = 2;
    const uint MONITOR_DEFAULTTOPRIMARY = 1;
    const uint MONITOR_DEFAULTTONEAREST = 2;
    const uint DWMWA_CLOAKED = 14;

    class Request
    {
        public string type { get; set; }
        public string[] path { get; set; }
        public int pid { get; set; }
        public long hwnd { get; set; }
        public string url { get; set; }
        public bool readText { get; set; }
        public string role { get; set; }
        public string name { get; set; }
        public int width { get; set; }
        public int height { get; set; }
        public int id { get; set; }
        public bool? selected { get; set; }
        public string text { get; set; }
    }

    static string ProcessName(int pid)
    {
        using (var process = Process.GetProcessById(pid)) return process.ProcessName;
    }

    static bool Visible(IntPtr handle)
    {
        if (!IsWindowVisible(handle) || IsIconic(handle)) return false;
        // DWM can hide windows on other desktops while User32 reports them as visible.
        try
        {
            uint cloaked;
            int result = DwmGetWindowAttribute(handle, DWMWA_CLOAKED, out cloaked, sizeof(uint));
            return result < 0 || cloaked == 0;
        }
        catch (DllNotFoundException) { return true; }
        catch (EntryPointNotFoundException) { return true; }
    }

    static object Applications()
    {
        var results = new List<object>();
        IntPtr foreground = GetForegroundWindow();
        EnumWindows(delegate(IntPtr handle, IntPtr data) {
            int pid;
            if (Visible(handle) && GetWindowThreadProcessId(handle, out pid) != 0 && pid > 0)
            {
                try
                {
                    results.Add(new {
                        pid, hwnd = handle.ToInt64(), name = ProcessName(pid),
                        frontmost = handle == foreground
                    });
                }
                catch (ArgumentException) { } // The window closed during enumeration.
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
            return true;
        }, IntPtr.Zero);
        return results;
    }

    // robotjs captures only the main display. Windows counts a window on the
    // monitor that has most of its area.
    static bool OnMainDisplay(IntPtr window)
    {
        return MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST)
            == MonitorFromPoint(new NativePoint(), MONITOR_DEFAULTTOPRIMARY);
    }

    // The taskbar of the main screen, scaled to a width x height display.
    static object Taskbar(int width, int height)
    {
        var rect = new NativeRect();
        IntPtr bar = FindWindow("Shell_TrayWnd", null);
        Require(width > 0 && height > 0 && SetProcessDPIAware()
            && bar != IntPtr.Zero && GetWindowRect(bar, out rect));
        double sx = (double)width / GetSystemMetrics(0);
        double sy = (double)height / GetSystemMetrics(1);
        int left = Math.Max(0, (int)Math.Floor(rect.left * sx));
        int top = Math.Max(0, (int)Math.Floor(rect.top * sy));
        int right = Math.Min(width, (int)Math.Ceiling(rect.right * sx));
        int bottom = Math.Min(height, (int)Math.Ceiling(rect.bottom * sy));
        Require(right > left && bottom > top);
        return new { x = left, y = top, width = right - left, height = bottom - top };
    }

    readonly Request scope;
    readonly IntPtr hwnd;
    readonly AutomationElement window;
    readonly bool web;
    AutomationElement document;
    string url;
    Rect screen;
    int remaining;
    int nextId = 1;
    Dictionary<AutomationElement, Target> targets = new Dictionary<AutomationElement, Target>();

    WindowsControl(Request request)
    {
        scope = request;
        hwnd = new IntPtr(scope.hwnd);
        CheckWindow();
        Require(SetProcessDPIAware());
        window = AutomationElement.FromHandle(hwnd);
        string process = ProcessName(scope.pid);
        web = scope.url != null || process.Equals("chrome", StringComparison.OrdinalIgnoreCase)
            || process.Equals("chromium", StringComparison.OrdinalIgnoreCase);
    }

    static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException();
    }

    void CheckWindow()
    {
        int pid;
        Require(scope.pid > 0 && scope.hwnd > 0 && hwnd == GetForegroundWindow()
            && GetAncestor(hwnd, GA_ROOT) == hwnd && Visible(hwnd)
            && GetWindowThreadProcessId(hwnd, out pid) != 0 && pid == scope.pid
            && OnMainDisplay(hwnd));
    }

    // Fetch metadata with each tree step. Never ask for names or values in bulk.
    static readonly TreeWalker walker = TreeWalker.RawViewWalker;
    static readonly CacheRequest metadata = Metadata();

    static CacheRequest Metadata()
    {
        var request = new CacheRequest { TreeFilter = Automation.RawViewCondition };
        request.Add(AutomationElement.IsPasswordProperty);
        request.Add(AutomationElement.IsOffscreenProperty);
        request.Add(AutomationElement.ControlTypeProperty);
        request.Add(AutomationElement.IsEnabledProperty);
        request.Add(AutomationElement.BoundingRectangleProperty);
        request.Add(AutomationElement.HasKeyboardFocusProperty);
        request.Add(AutomationElement.IsKeyboardFocusableProperty);
        return request;
    }

    // Prune before descending. FindAll(Subtree) would visit password children
    // and materialize an unbounded tree before we could check the limit.
    IEnumerable<AutomationElement> Descendants(AutomationElement root, bool countDocuments)
    {
        var parents = new Stack<AutomationElement>();
        parents.Push(root);
        while (parents.Count != 0)
        {
            for (var item = walker.GetFirstChild(parents.Pop(), metadata);
                 item != null; item = walker.GetNextSibling(item, metadata))
            {
                Require(--remaining >= 0);
                var info = item.Cached;
                if (info.IsPassword || (!countDocuments && !info.IsEnabled)) continue;
                if (web && info.ControlType == ControlType.Document)
                {
                    // Cross browser wrappers only during discovery. Stop at every
                    // web root, even a hidden one, and never enter an iframe.
                    if (!countDocuments) continue;
                    if (item.Current.AutomationId == "RootWebArea")
                    {
                        if (!info.IsOffscreen) yield return item;
                        continue;
                    }
                }
                if (!countDocuments) yield return item;
                parents.Push(item);
            }
        }
    }

    void CheckScope()
    {
        if (web)
        {
            var info = document.Current;
            Require(!info.IsPassword && !info.IsOffscreen && info.ControlType == ControlType.Document
                && info.AutomationId == "RootWebArea" && info.IsEnabled);
            var pattern = (ValuePattern)document.GetCurrentPattern(ValuePattern.Pattern);
            string current = pattern.Current.Value;
            Require(!String.IsNullOrWhiteSpace(current) && (url == null || url == current)
                && (scope.url == null || scope.url == current));
            url = current;
        }
        CheckWindow();
    }

    AutomationElement Root()
    {
        CheckWindow();
        Require(window == AutomationElement.FromHandle(hwnd) && window.Current.ProcessId == scope.pid
            && !window.Current.IsPassword && window.Current.IsEnabled);
        remaining = 999;
        screen = new Rect(0, 0, GetSystemMetrics(0), GetSystemMetrics(1));
        if (!web) return window;

        // Chrome also reports browser views as visible Documents. Count only
        // outer web roots, before checking the URL, so two pages stay ambiguous.
        var active = Descendants(window, countDocuments: true).Single();
        var parent = active;
        for (int depth = 0; parent != window; depth++)
        {
            Require(depth < 1000);
            parent = walker.GetParent(parent, metadata);
            Require(parent != null && parent.Cached.IsEnabled && !parent.Cached.IsPassword);
        }
        if (document == null) document = active;
        Require(active == document);
        CheckScope();
        return document;
    }

    class Target
    {
        public AutomationElement item;
        public int id;
        public string role, name, value;
        // A virtualized list can reuse the same element for another row.
        public string automationId;
        // Never return a link destination or a button's form value in Describe.
        public string invokeValue;
        public bool focused;
        public bool? selected;
        public Rect bounds;
        public List<string> actions = new List<string>();

        public object Describe(bool readText)
        {
            var result = new Dictionary<string, object> {
                { "id", id }, { "role", role }, { "name", name },
                { "focused", focused }, { "actions", actions }
            };
            if (selected.HasValue || role == "CheckBox") result.Add("selected", selected);
            if (readText && value != null) result.Add("value", value);
            return result;
        }

        public bool SameTarget(Target other)
        {
            return other != null && item == other.item && role == other.role
                && automationId == other.automationId
                && invokeValue == other.invokeValue && actions.SequenceEqual(other.actions);
        }

        public bool Matches(Target other)
        {
            return SameTarget(other) && bounds == other.bounds && name == other.name
                && focused == other.focused && selected == other.selected && value == other.value;
        }
    }

    IEnumerable<AutomationElement> Controls()
    {
        int count = 0;
        foreach (var item in Descendants(Root(), countDocuments: false))
        {
            var type = item.Cached.ControlType;
            if (item.Cached.IsOffscreen) continue;
            if (type != ControlType.Button && type != ControlType.Hyperlink && type != ControlType.Edit
                && type != ControlType.CheckBox && type != ControlType.RadioButton
                && !(scope.readText && type == ControlType.Text)) continue;
            Require(++count <= 256);
            yield return item;
        }
    }

    Target Read(AutomationElement item)
    {
        var info = item.Cached;
        var type = info.ControlType;
        Rect bounds = info.BoundingRectangle;
        if (info.IsPassword || info.IsOffscreen || !info.IsEnabled || bounds.Width <= 0
            || bounds.Height <= 0 || !screen.Contains(bounds)) return null;

        var target = new Target {
            item = item, role = type.ProgrammaticName.Substring("ControlType.".Length),
            automationId = item.Current.AutomationId,
            name = item.Current.Name, focused = info.HasKeyboardFocus, bounds = bounds
        };
        object pattern;
        if (type == ControlType.Text)
        {
            target.value = target.name;
        }
        else if (type == ControlType.Edit)
        {
            if (!item.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return null;
            var edit = ((ValuePattern)pattern).Current;
            target.value = edit.Value;
            if (target.value == null) return null;
            if (info.IsKeyboardFocusable) target.actions.Add("focus");
            if (!edit.IsReadOnly) target.actions.Add("fill");
        }
        else if (type == ControlType.CheckBox)
        {
            if (!item.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) return null;
            var state = ((TogglePattern)pattern).Current.ToggleState;
            // A toggle can leave a three-state checkbox mixed. Report it
            // without offering another write or retrying the first one.
            if (state != ToggleState.Indeterminate)
            {
                target.selected = state == ToggleState.On;
                target.actions.Add("select");
            }
        }
        else if (type == ControlType.RadioButton)
        {
            if (!item.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) return null;
            target.selected = ((SelectionItemPattern)pattern).Current.IsSelected;
            target.actions.Add("select");
        }
        else if (type == ControlType.Button || type == ControlType.Hyperlink)
        {
            if (item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) target.actions.Add("press");
            if (item.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
            {
                // Null means that the provider does not expose ValuePattern.
                target.invokeValue = ((ValuePattern)pattern).Current.Value;
                Require(target.invokeValue != null && target.invokeValue.Length <= 16384);
            }
            if (web && type == ControlType.Hyperlink && String.IsNullOrWhiteSpace(target.invokeValue)) return null;
        }
        else return null;
        Require(target.name.Length <= 512 && (target.value == null || target.value.Length <= 16384));
        return target;
    }

    Dictionary<AutomationElement, Target> ReadTargets()
    {
        var fresh = new Dictionary<AutomationElement, Target>();
        int bytes = 0;
        foreach (var item in Controls())
        {
            var target = Read(item);
            if (target == null) continue;
            bytes += Encoding.UTF8.GetByteCount(target.value ?? target.invokeValue ?? "");
            Require(bytes <= 262144);
            Target old;
            // UIA compares runtime IDs. Keep the original live reference too,
            // since a provider can recycle an ID after a control disappears.
            if (targets.TryGetValue(item, out old) && target.SameTarget(old)
                && old.item.Current.ControlType == item.Cached.ControlType)
            {
                target.item = old.item;
                target.id = old.id;
            }
            else target.id = checked(nextId++);
            fresh.Add(item, target);
        }
        CheckScope();
        return fresh;
    }

    List<object> Observe()
    {
        targets = ReadTargets();
        return targets.Values.Select(t => t.Describe(scope.readText)).ToList();
    }

    // UIA can return the text inside a button. Never accept another control
    // or a label that has its own action.
    void CheckHit(Target target, AutomationElement hit)
    {
        bool found = false, inDocument = !web;
        for (int depth = 0; depth < 1000 && hit != null; depth++)
        {
            var info = hit.Current;
            Require(!info.IsPassword && info.IsEnabled);
            if (hit == window)
            {
                Require(found && inDocument);
                return;
            }
            if (hit == document) inDocument = found;
            else if (hit == target.item) found = true;
            else if (!found)
            {
                // Chromium also exposes ScrollItem on passive labels.
                Require((info.ControlType == ControlType.Text || info.ControlType == ControlType.Group)
                    && !info.IsKeyboardFocusable && hit.GetSupportedPatterns().All(pattern =>
                        pattern == TextPattern.Pattern || pattern == ScrollItemPattern.Pattern));
            }
            else if (web && info.ControlType == ControlType.Document)
            {
                // Only browser wrappers above the pinned web root are in scope.
                Require(inDocument && info.AutomationId != "RootWebArea");
            }
            hit = walker.GetParent(hit);
        }
        throw new InvalidOperationException();
    }

    static double Round(double n)
    {
        return Math.Round(n, MidpointRounding.AwayFromZero);
    }

    object CheckPoint(Target target, double width, double height)
    {
        Rect rect = target.bounds;
        double x = Round((rect.Left + rect.Width / 2) * width / screen.Width);
        double y = Round((rect.Top + rect.Height / 2) * height / screen.Height);
        Require(x >= 0 && x < width && y >= 0 && y < height);
        var point = new Point(Round(x * screen.Width / width), Round(y * screen.Height / height));
        Require(rect.Contains(point) && point.X < rect.Right && point.Y < rect.Bottom);
        var pixel = new NativePoint { x = (int)point.X, y = (int)point.Y };

        // Chrome can return a cached hit while it updates the result.
        // Use the first web read only as a probe. Both later hits must match.
        int samples = web ? 3 : 1;
        for (int i = 0; i < samples; i++)
        {
            CheckWindow();
            Require(GetAncestor(WindowFromPoint(pixel), GA_ROOT) == hwnd);
            var hit = AutomationElement.FromPoint(point);
            Require(hit != null);
            if (!web || i > 0) CheckHit(target, hit);
            Require(target.Matches(Read(target.item.GetUpdatedCache(metadata))));
            CheckScope();
        }
        return new { x, y };
    }

    object Find()
    {
        // A clipped control or a control without an action can still duplicate a label.
        var match = Controls().Single(item => item.Cached.ControlType.ProgrammaticName == "ControlType." + scope.role
            && item.Current.Name == scope.name);
        var target = Read(match);
        Require(target != null && target.name == scope.name
            && (target.role != "CheckBox" || target.selected.HasValue));
        return CheckPoint(target, scope.width, scope.height);
    }

    bool Menu(string[] path)
    {
        Require(path != null && path.Length >= 2 && path.Length <= 8);
        CheckWindow();
        var parent = window.FindAll(TreeScope.Children,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuBar))
            .Cast<AutomationElement>().Single();
        for (int i = 0; i < path.Length; ++i)
        {
            CheckWindow();
            var item = parent.FindAll(TreeScope.Children,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem))
                .Cast<AutomationElement>().Single(x => x.Current.Name == path[i]);
            Require(item.Current.IsEnabled && item.Current.ProcessId == scope.pid);
            CheckWindow();
            if (i == path.Length - 1)
            {
                ((InvokePattern)item.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
                return true;
            }
            var expand = (ExpandCollapsePattern)item.GetCurrentPattern(ExpandCollapsePattern.Pattern);
            if (expand.Current.ExpandCollapseState != ExpandCollapseState.Expanded) expand.Expand();
            parent = item;
        }
        return false;
    }

    bool Perform(Request step)
    {
        // Approval can depend on sibling fields, even when their values stay private.
        var live = ReadTargets();
        Require(live.Count == targets.Count);
        foreach (var pair in targets)
        {
            Target current;
            Require(live.TryGetValue(pair.Key, out current) && pair.Value.id == current.id
                && pair.Value.Matches(current));
        }
        if (step.type == "menu") return Menu(step.path);
        var target = targets.Values.Single(t => t.id == step.id);
        Require(target.actions.Contains(step.type));
        var item = target.item;
        CheckPoint(target, screen.Width, screen.Height);
        Func<Target, bool> confirmed;
        switch (step.type)
        {
            case "press":
                ((InvokePattern)item.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
                // Invoke has no result state. The host checks the application effect.
                Root();
                return true;
            case "focus":
                if (!target.focused) item.SetFocus();
                confirmed = current => current.focused && AutomationElement.FocusedElement == item;
                break;
            case "fill":
                Require(step.text != null && step.text.Length <= 16384 && !step.text.Contains('\0'));
                ((ValuePattern)item.GetCurrentPattern(ValuePattern.Pattern)).SetValue(step.text);
                confirmed = current => current.value == step.text;
                break;
            case "select":
                Require(step.selected.HasValue);
                if (target.selected != step.selected)
                {
                    if (target.role == "CheckBox")
                        ((TogglePattern)item.GetCurrentPattern(TogglePattern.Pattern)).Toggle();
                    else
                    {
                        Require(step.selected.Value);
                        ((SelectionItemPattern)item.GetCurrentPattern(SelectionItemPattern.Pattern)).Select();
                    }
                }
                confirmed = current => current.selected == step.selected;
                break;
            default:
                return false;
        }

        // Providers can publish the new state later. Repeat only the read.
        var timer = Stopwatch.StartNew();
        do
        {
            CheckScope();
            var current = Read(item.GetUpdatedCache(metadata));
            Require(target.SameTarget(current) && current.name == target.name);
            if (confirmed(current))
            {
                Root();
                return true;
            }
            Thread.Sleep(25);
        } while (timer.ElapsedMilliseconds < 400);
        return false;
    }

    static void Main()
    {
        var utf8 = new UTF8Encoding(false, true);
        var input = new System.IO.StreamReader(Console.OpenStandardInput(), utf8);
        var output = new System.IO.StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
        var json = new JavaScriptSerializer();
        object failure = null;
        try
        {
            var request = json.Deserialize<Request>(input.ReadLine());
            if (request.type == "applications")
            {
                failure = new object[0];
                output.WriteLine(json.Serialize(Applications()));
                return;
            }

            if (request.type == "focus")
            {
                IntPtr focused = GetForegroundWindow();
                output.WriteLine(json.Serialize(focused == IntPtr.Zero || OnMainDisplay(focused)));
                return;
            }

            if (request.type == "screen")
            {
                Require(SetProcessDPIAware());
                output.WriteLine(json.Serialize(new { width = GetSystemMetrics(0), height = GetSystemMetrics(1) }));
                return;
            }

            if (request.type == "taskbar")
            {
                output.WriteLine(json.Serialize(Taskbar(request.width, request.height)));
                return;
            }

            if (request.type == "find")
            {
                output.WriteLine(json.Serialize(new WindowsControl(request).Find()));
                return;
            }
            Require(request.type == "session");
            WindowsControl session = null;
            bool observed = false;
            string line;
            while ((line = input.ReadLine()) != null)
            {
                failure = null;
                var step = json.Deserialize<Request>(line);
                if (step.type == "observe")
                {
                    if (session == null) session = new WindowsControl(request);
                    output.WriteLine(json.Serialize(session.Observe()));
                    observed = true;
                }
                else
                {
                    failure = false;
                    bool ok = observed && session.Perform(step);
                    output.WriteLine(json.Serialize(ok));
                    if (!ok) return;
                    observed = false;
                }
            }
        }
        catch (Exception)
        {
            // A provider error can include private text. Discard all handles.
            try { output.WriteLine(json.Serialize(failure)); }
            catch (System.IO.IOException) { }
        }
    }
}
