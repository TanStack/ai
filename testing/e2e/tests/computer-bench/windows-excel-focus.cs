using System;
using System.Runtime.InteropServices;
using System.Text;
using H = System.IntPtr;

public static class ExcelFocus
{
    [DllImport("user32.dll")] public static extern H GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(H window, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(H window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(H window);
    [DllImport("user32.dll")] static extern bool IsIconic(H window);
    [DllImport("user32.dll")] static extern bool IsChild(H parent, H child);
    [DllImport("user32.dll")] static extern H GetLastActivePopup(H window);
    [DllImport("user32.dll")] static extern H GetAncestor(H window, int mode);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int thread, ref Gui gui);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput last);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(H window, StringBuilder name, int length);

    [StructLayout(LayoutKind.Sequential)]
    struct Gui
    {
        public int size, flags;
        public H active, focus, capture, menu, move, caret;
        public int left, top, right, bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public int size; public uint time; }

    public static int Owner(H window)
    {
        int pid;
        GetWindowThreadProcessId(window, out pid);
        return pid;
    }

    static string Kind(H window)
    {
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    public class Sample
    {
        public long foreground, focus;
        public int owner;
        public bool child, visible, safe, input;
        public string kind;
        public uint tick;
    }

    public static Sample Read(H window, int pid, H grid, long previous)
    {
        var gui = new Gui { size = Marshal.SizeOf(typeof(Gui)) };
        int owner;
        int thread = GetWindowThreadProcessId(window, out owner);
        if (owner != pid || thread == 0 || !GetGUIThreadInfo(thread, ref gui))
            throw new InvalidOperationException("Lost the Excel window");

        var sample = new Sample {
            focus = gui.focus.ToInt64(),
            owner = Owner(gui.focus),
            kind = Kind(gui.focus),
            child = IsChild(window, gui.focus) && GetAncestor(gui.focus, 2) == window &&
                IsChild(window, grid) && Owner(grid) == pid && Kind(grid) == "EXCEL7",
            visible = IsWindowVisible(window) && !IsIconic(window) &&
                IsWindowVisible(gui.focus) && IsWindowVisible(grid),
            safe = IsWindowEnabled(window) && IsWindowEnabled(gui.focus) &&
                GetLastActivePopup(window) == window && gui.active == window &&
                gui.capture == H.Zero && gui.menu == H.Zero && gui.move == H.Zero &&
                (gui.flags & 30) == 0 && Kind(window) == "XLMAIN"
        };

        // VK_PACKET carries the Unicode character sent by the driver.
        for (int key = 1; key < 255; key++)
            if (key != 231 && GetAsyncKeyState(key) < 0) sample.input = true;

        var last = new LastInput { size = Marshal.SizeOf(typeof(LastInput)) };
        if (!GetLastInputInfo(ref last)) throw new InvalidOperationException("Cannot read input time");
        sample.tick = last.time;
        if (previous >= 0 && previous != last.time) sample.input = true;
        sample.foreground = GetForegroundWindow().ToInt64();
        return sample;
    }
}
