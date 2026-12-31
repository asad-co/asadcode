// Runs inside Windows PowerShell 5.1, so this is C# 5. Reads one base64 JSON request per line and answers the same way.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace AsadCode
{
    public class Problem : Exception { public Problem(string message) : base(message) { } }

    public static class Desktop
    {
        const int MaxLines = 600;
        const int MaxPicture = 1568;
        static readonly Dictionary<string, AutomationElement> refs = new Dictionary<string, AutomationElement>();
        static readonly Dictionary<string, object> none = new Dictionary<string, object>();
        static int nextRef = 1;
        static HashSet<int> allowed = new HashSet<int>();
        static Dictionary<string, object> args = none;
        static IntPtr shotWindow;
        static double shotScale = 1;

        public static void Run()
        {
            // Real pixels everywhere, whatever the display scaling is.
            SetThreadDpiAwarenessContext(new IntPtr(-4));
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
            var output = new StreamWriter(Console.OpenStandardOutput(), Encoding.ASCII) { AutoFlush = true };
            string line;
            while ((line = input.ReadLine()) != null)
            {
                var reply = new Dictionary<string, object>();
                try
                {
                    args = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(Convert.FromBase64String(line)));
                    allowed = new HashSet<int>(((System.Collections.IEnumerable)args["allowed"]).Cast<object>().Select(Convert.ToInt32));
                    Handle((string)args["command"], reply);
                }
                catch (Problem e) { reply["error"] = e.Message; }
                catch (ElementNotAvailableException) { reply["error"] = "That element is gone. Take a new app_snapshot."; }
                catch (ElementNotEnabledException) { reply["error"] = "That element is disabled."; }
                catch (Exception e) { reply["error"] = e.GetType().Name + ": " + e.Message; }
                reply["allowed"] = allowed.ToArray();
                output.WriteLine(">" + Convert.ToBase64String(Encoding.UTF8.GetBytes(json.Serialize(reply))));
            }
        }

        static string Text(string key) { object value; return args.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : null; }
        static bool Flag(string key) { object value; return args.TryGetValue(key, out value) && value is bool && (bool)value; }
        static double? Number(string key) { object value; return args.TryGetValue(key, out value) && value != null ? (double?)Convert.ToDouble(value) : null; }

        static void Handle(string command, Dictionary<string, object> reply)
        {
            switch (command)
            {
                case "app_launch": reply["text"] = Launch(); break;
                case "app_attach": reply["text"] = Attach(); break;
                case "app_snapshot": reply["text"] = Snapshot(); break;
                case "app_screenshot": Screenshot(reply); break;
                case "app_click": reply["text"] = Click(); break;
                case "app_type": reply["text"] = Type(); break;
                case "app_key": reply["text"] = Key(); break;
                case "app_scroll": reply["text"] = Scroll(); break;
                case "app_close": reply["text"] = Close(); break;
                default: throw new Problem("Unknown command " + command);
            }
        }

        // ---- Which apps ----

        static string Launch()
        {
            // Through the shell, so the app does not share this helper's input and output.
            var start = new ProcessStartInfo(Text("path"), Text("arguments") ?? "") { UseShellExecute = true };
            start.WorkingDirectory = Text("folder") ?? (Path.IsPathRooted(start.FileName) ? Path.GetDirectoryName(start.FileName) : "");
            Process process;
            try { process = Process.Start(start); }
            catch (System.ComponentModel.Win32Exception e) { throw new Problem("Could not start it: " + e.Message); }
            if (process == null) throw new Problem("It handed over to an app that was already running. Use app_attach.");
            allowed = new HashSet<int> { process.Id };
            var end = DateTime.Now.AddSeconds(Math.Min(Number("seconds") ?? 30, 100));
            while (DateTime.Now < end)
            {
                Thread.Sleep(500);
                // A console window is the command that starts the app, not the app.
                if (Windows().Any(w => ClassOf(w) != "ConsoleWindowClass" && ClassOf(w) != "CASCADIA_HOSTING_WINDOW_CLASS"))
                {
                    Thread.Sleep(700);
                    return "Started.\n" + Snapshot();
                }
                if (process.HasExited && process.ExitCode != 0) throw new Problem("It exited with code " + process.ExitCode + " before showing a window.");
            }
            throw new Problem("It is running, but no window has appeared yet. Try app_snapshot in a while.");
        }

        static string Attach()
        {
            var name = Path.GetFileNameWithoutExtension(Text("process") ?? "");
            var title = Text("title");
            var found = Process.GetProcessesByName(name)
                .Where(p => title == null || AllWindows().Any(w => PidOf(w) == p.Id && TitleOf(w).IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0)).ToList();
            if (found.Count == 0) throw new Problem("No such app is running: " + name + (title == null ? "" : " with \"" + title + "\" in its title") + ".");
            var withWindow = found.Where(p => AllWindows().Any(w => PidOf(w) == p.Id)).ToList();
            if (withWindow.Count > 1) throw new Problem("Several are running. Give a title: " + string.Join(", ", AllWindows().Where(w => withWindow.Any(p => p.Id == PidOf(w))).Select(w => "\"" + TitleOf(w) + "\"")));
            allowed = new HashSet<int> { (withWindow.FirstOrDefault() ?? found[0]).Id };
            return "Attached.\n" + Snapshot();
        }

        static string Close()
        {
            NeedApp();
            foreach (var process in Process.GetProcesses().Where(p => allowed.Contains(p.Id)))
                if (browsers.Contains(process.ProcessName + ".exe")) throw new Problem("This is the user's own browser, with all their tabs, so it stays open. To close one tab you opened, press Ctrl+W in it.");
            if (Flag("force"))
            {
                foreach (var pid in Family()) { try { Process.GetProcessById(pid).Kill(); } catch (ArgumentException) { } catch (InvalidOperationException) { } }
                allowed.Clear();
                return "Ended.";
            }
            foreach (var window in Windows()) PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
            Thread.Sleep(1500);
            if (Windows().Count > 0) return "It is still open, perhaps with a question:\n" + Snapshot();
            allowed.Clear();
            return "Closed.";
        }

        static void NeedApp() { if (allowed.Count == 0) throw new Problem("No app is being tested. Use app_launch or app_attach first."); }

        /// <summary>A link in the tested app can start one of these. It is the user's own browser, so it must be attached by name.</summary>
        static readonly HashSet<string> browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "brave.exe", "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "vivaldi.exe", "arc.exe", "zen.exe", "chromium.exe", "iexplore.exe"
        };

        /// <summary>The tested process and everything it started.</summary>
        static HashSet<int> Family()
        {
            var family = new HashSet<int>(allowed);
            var started = new Dictionary<int, string>();
            var children = new List<Tuple<int, int, string>>();
            using (var search = new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId, CreationDate, Name FROM Win32_Process"))
                foreach (ManagementObject row in search.Get())
                {
                    var pid = Convert.ToInt32(row["ProcessId"]);
                    var date = Convert.ToString(row["CreationDate"]);
                    started[pid] = date;
                    if (!browsers.Contains(Convert.ToString(row["Name"]))) children.Add(Tuple.Create(pid, Convert.ToInt32(row["ParentProcessId"]), date));
                }
            bool grew;
            do
            {
                grew = false;
                foreach (var child in children)
                {
                    string parentDate;
                    // Windows reuses process ids: a real parent is older than its child.
                    if (family.Contains(child.Item2) && (!started.TryGetValue(child.Item2, out parentDate) || string.CompareOrdinal(parentDate, child.Item3) <= 0))
                        grew |= family.Add(child.Item1);
                }
            } while (grew);
            return family;
        }

        static List<IntPtr> AllWindows()
        {
            var windows = new List<IntPtr>();
            EnumWindows((window, _) =>
            {
                int cloaked; Rect box;
                if (IsWindowVisible(window) && GetWindowRect(window, out box) && box.Right - box.Left > 1 && box.Bottom - box.Top > 1
                    && (DwmGetWindowAttribute(window, 14, out cloaked, 4) != 0 || cloaked == 0)) windows.Add(window);
                return true;
            }, IntPtr.Zero);
            return windows; // front to back
        }

        static List<IntPtr> Windows() { var family = Family(); return AllWindows().Where(w => family.Contains(PidOf(w))).ToList(); }
        static int PidOf(IntPtr window) { int pid; GetWindowThreadProcessId(window, out pid); return pid; }
        static string TitleOf(IntPtr window) { var text = new StringBuilder(512); GetWindowText(window, text, 512); return text.ToString(); }
        static string ClassOf(IntPtr window) { var text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }

        // ---- Reading ----

        static string Snapshot()
        {
            NeedApp();
            if (refs.Count > 20000) refs.Clear();
            var request = new CacheRequest { TreeScope = TreeScope.Subtree, TreeFilter = Automation.ControlViewCondition };
            foreach (var property in new[] {
                AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.AutomationIdProperty, AutomationElement.IsEnabledProperty,
                AutomationElement.IsOffscreenProperty, AutomationElement.IsPasswordProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.HelpTextProperty,
                AutomationElement.IsValuePatternAvailableProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, RangeValuePattern.ValueProperty })
                request.Add(property);
            var roots = Text("ref") != null ? new List<AutomationElement> { Find(Text("ref")) } : Windows().Select(AutomationElement.FromHandle).ToList();
            if (roots.Count == 0) throw new Problem("The app has no open window.");
            var lines = new List<string>();
            foreach (var root in roots) Describe(root.GetUpdatedCache(request), 0, "", lines);
            return string.Join("\n", lines.Take(MaxLines)) + (lines.Count > MaxLines ? "\n(" + (lines.Count - MaxLines) + " more lines. Give the ref of a part to see all of it.)" : "");
        }

        static void Describe(AutomationElement element, int depth, string above, List<string> lines)
        {
            var info = element.Cached;
            var type = info.ControlType == null ? "element" : info.ControlType.ProgrammaticName.Replace("ControlType.", "");
            if (info.IsOffscreen && type != "Window") return;
            var name = Short(info.Name);
            var repeated = type == "Text" && (name == "" || name == above);
            if (!repeated)
            {
                var id = "a" + nextRef++;
                refs[id] = element;
                var line = new StringBuilder(new string(' ', depth * 2)).Append(type);
                if (name != "") line.Append(" \"").Append(name).Append('"');
                line.Append(" [").Append(id).Append(']');
                // The only handle a developer has on an unnamed button.
                if (!string.IsNullOrEmpty(info.AutomationId) && info.AutomationId.Length < 60) line.Append(" id=").Append(info.AutomationId);
                if (name == "" && !string.IsNullOrEmpty(info.HelpText)) line.Append(" help=\"").Append(Short(info.HelpText)).Append('"');
                var value = Value(element) ?? Cached(element, RangeValuePattern.ValueProperty);
                if (value != null && Short(value.ToString()) != "" && Short(value.ToString()) != name) line.Append(" value=\"").Append(Short(value.ToString())).Append('"');
                var states = new List<string>();
                var toggle = Cached(element, TogglePattern.ToggleStateProperty);
                if (toggle != null) states.Add(toggle.ToString().ToLowerInvariant());
                if (true.Equals(Cached(element, SelectionItemPattern.IsSelectedProperty))) states.Add("selected");
                var expand = Cached(element, ExpandCollapsePattern.ExpandCollapseStateProperty);
                if (expand != null && expand.ToString() != "LeafNode") states.Add(expand.ToString().ToLowerInvariant());
                if (!info.IsEnabled) states.Add("disabled");
                if (info.HasKeyboardFocus) states.Add("focused");
                if (states.Count > 0) line.Append(" (").Append(string.Join(", ", states)).Append(')');
                lines.Add(line.ToString());
            }
            foreach (AutomationElement child in element.CachedChildren) Describe(child, repeated ? depth : depth + 1, repeated ? above : name, lines);
        }

        static object Cached(AutomationElement element, AutomationProperty property)
        {
            var value = element.GetCachedPropertyValue(property, true);
            return value == AutomationElement.NotSupported ? null : value;
        }

        /// <summary>Asked for one by one: a password box refuses, and would make a request for the whole window fail.</summary>
        static object Value(AutomationElement element)
        {
            if (element.Cached.IsPassword) return null;
            try
            {
                if (true.Equals(Cached(element, AutomationElement.IsValuePatternAvailableProperty))) return element.GetCurrentPropertyValue(ValuePattern.ValueProperty);
                object pattern;
                if (element.Cached.ControlType != ControlType.ComboBox || !element.TryGetCurrentPattern(SelectionPattern.Pattern, out pattern)) return null;
                return string.Join(", ", ((SelectionPattern)pattern).Current.GetSelection().Select(item => item.Current.Name));
            }
            catch (ElementNotAvailableException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        static string Short(string text)
        {
            text = System.Text.RegularExpressions.Regex.Replace(text ?? "", @"\s+", " ").Trim();
            return text.Length > 300 ? text.Substring(0, 300) + "..." : text;
        }

        static AutomationElement Find(string id)
        {
            NeedApp();
            AutomationElement element;
            if (id == null || !refs.TryGetValue(id, out element)) throw new Problem("There is no element " + id + ". Take a new app_snapshot.");
            if (!Family().Contains(element.Current.ProcessId)) throw new Problem("That element is not part of the tested app.");
            return element;
        }

        static void Screenshot(Dictionary<string, object> reply)
        {
            NeedApp();
            IntPtr window;
            if (Text("ref") != null) window = WindowOf(Find(Text("ref")));
            else
            {
                var windows = Windows();
                if (windows.Count == 0) throw new Problem("The app has no open window.");
                window = windows[0];
            }
            if (IsIconic(window)) { ShowWindow(window, 9); Thread.Sleep(500); }
            Rect box, frame = Frame(window);
            GetWindowRect(window, out box);
            int width = box.Right - box.Left, height = box.Bottom - box.Top;
            using (var picture = new Bitmap(width, height))
            {
                using (var graphics = Graphics.FromImage(picture))
                {
                    var context = graphics.GetHdc();
                    var drawn = PrintWindow(window, context, 2); // even if other windows cover it
                    graphics.ReleaseHdc(context);
                    if (!drawn) throw new Problem("Windows could not capture that window.");
                }
                shotWindow = window;
                width = frame.Right - frame.Left;
                height = frame.Bottom - frame.Top;
                shotScale = Math.Min(1.0, (double)MaxPicture / Math.Max(width, height));
                using (var small = new Bitmap(Math.Max(1, (int)(width * shotScale)), Math.Max(1, (int)(height * shotScale))))
                using (var stream = new MemoryStream())
                {
                    using (var graphics = Graphics.FromImage(small))
                    {
                        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        graphics.DrawImage(picture, new Rectangle(0, 0, small.Width, small.Height), new Rectangle(frame.Left - box.Left, frame.Top - box.Top, width, height), GraphicsUnit.Pixel);
                    }
                    small.Save(stream, ImageFormat.Png);
                    reply["image"] = Convert.ToBase64String(stream.ToArray());
                }
            }
            reply["text"] = "Window \"" + TitleOf(window) + "\"";
        }

        /// <summary>What the user sees of a window. Its full rectangle also has invisible borders for resizing.</summary>
        static Rect Frame(IntPtr window)
        {
            Rect box;
            if (DwmGetWindowAttribute(window, 9, out box, 16) != 0) GetWindowRect(window, out box);
            return box;
        }

        static IntPtr WindowOf(AutomationElement element)
        {
            for (var at = element; at != null; at = TreeWalker.RawViewWalker.GetParent(at))
                if (at.Current.NativeWindowHandle != 0) return GetAncestor(new IntPtr(at.Current.NativeWindowHandle), 2);
            throw new Problem("That element has no window.");
        }

        // ---- Acting ----

        static string Click()
        {
            var right = Text("button") == "right";
            if (Text("ref") == null)
            {
                NeedApp();
                if (Number("x") == null || Number("y") == null) throw new Problem("Give a ref, or both x and y.");
                if (shotWindow == IntPtr.Zero || !IsWindow(shotWindow)) throw new Problem("Take an app_screenshot first: x and y are positions in it.");
                var box = Frame(shotWindow);
                return Mouse(shotWindow, box.Left + (int)(Number("x").Value / shotScale), box.Top + (int)(Number("y").Value / shotScale), right, Flag("double"));
            }
            var element = Find(Text("ref"));
            if (!element.Current.IsEnabled) throw new Problem("That element is disabled.");
            object pattern;
            if (!right && !Flag("double") && !Flag("mouse"))
            {
                string how = null;
                Action act = null;
                if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { act = ((InvokePattern)pattern).Invoke; how = "Pressed."; }
                else if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) { act = ((TogglePattern)pattern).Toggle; how = "Toggled."; }
                else if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) { act = ((SelectionItemPattern)pattern).Select; how = "Selected."; }
                else if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
                {
                    var expand = (ExpandCollapsePattern)pattern;
                    if (expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) { act = expand.Expand; how = "Expanded."; }
                    else { act = expand.Collapse; how = "Collapsed."; }
                }
                if (act != null)
                {
                    // Some apps don't return from a press until the dialog it opened is closed.
                    var task = Task.Run(act);
                    try { if (!task.Wait(3000)) return how + " The app is still busy with it, or it opened a dialog."; }
                    catch (AggregateException e) { throw e.InnerException; }
                    Thread.Sleep(400);
                    return how;
                }
            }
            if (element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) ((ScrollItemPattern)pattern).ScrollIntoView();
            var point = Middle(element);
            return Mouse(WindowOf(element), point.X, point.Y, right, Flag("double"));
        }

        static Point Middle(AutomationElement element)
        {
            var box = element.Current.BoundingRectangle;
            if (box.IsEmpty || box.Width < 1 || box.Height < 1) throw new Problem("That element is not visible.");
            return new Point((int)(box.X + box.Width / 2), (int)(box.Y + box.Height / 2));
        }

        static void Aim(IntPtr window, int x, int y)
        {
            Activate(window);
            // Never click whatever else happens to be on top.
            if (!Family().Contains(PidOf(WindowFromPoint(new Pixel { X = x, Y = y })))) throw new Problem("Another window covers that spot.");
            SetCursorPos(x, y);
            Thread.Sleep(80);
        }

        static string Mouse(IntPtr window, int x, int y, bool right, bool twice)
        {
            Aim(window, x, y);
            for (var i = 0; i < (twice ? 2 : 1); i++)
            {
                mouse_event(right ? 0x08u : 0x02u, 0, 0, 0, IntPtr.Zero);
                Thread.Sleep(30);
                mouse_event(right ? 0x10u : 0x04u, 0, 0, 0, IntPtr.Zero);
                Thread.Sleep(50);
            }
            Thread.Sleep(400);
            return "Clicked with the mouse.";
        }

        static string Scroll()
        {
            var element = Find(Text("ref"));
            var point = Middle(element);
            Aim(WindowOf(element), point.X, point.Y);
            var clicks = Math.Max(-50, Math.Min(50, (int)(Number("clicks") ?? 0)));
            for (var i = 0; i < Math.Abs(clicks); i++) { mouse_event(0x0800, 0, 0, clicks > 0 ? -120 : 120, IntPtr.Zero); Thread.Sleep(20); }
            Thread.Sleep(300);
            return "Scrolled.";
        }

        static void Activate(IntPtr window)
        {
            if (IsIconic(window)) ShowWindow(window, 9);
            if (GetAncestor(GetForegroundWindow(), 2) != window)
            {
                // Windows only lets the program in front hand over the front, so join it for a moment.
                int ignored;
                uint front = GetWindowThreadProcessId(GetForegroundWindow(), out ignored), self = GetCurrentThreadId();
                AttachThreadInput(self, front, true);
                BringWindowToTop(window);
                SetForegroundWindow(window);
                AttachThreadInput(self, front, false);
                Thread.Sleep(250);
            }
            if (!Family().Contains(PidOf(GetForegroundWindow()))) throw new Problem("Windows did not let the app come to the front. Ask the user to click on it.");
        }

        static string Type()
        {
            var element = Find(Text("ref"));
            if (!element.Current.IsEnabled) throw new Problem("That field is disabled.");
            var text = Text("text") ?? "";
            object pattern;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
            {
                var value = (ValuePattern)pattern;
                if (value.Current.IsReadOnly) throw new Problem("That field is read-only.");
                if (element.Current.IsKeyboardFocusable) try { element.SetFocus(); } catch (InvalidOperationException) { }
                value.SetValue(text);
                Thread.Sleep(200);
                return "Typed.";
            }
            Activate(WindowOf(element));
            element.SetFocus();
            Thread.Sleep(100);
            Press("Ctrl+A");
            if (text == "") Press("Delete");
            foreach (var letter in text)
            {
                if (letter == '\n') Press("Enter");
                else if (letter != '\r') Send(Unicode(letter, false), Unicode(letter, true));
                Thread.Sleep(5);
            }
            Thread.Sleep(200);
            return "Typed.";
        }

        static string Key()
        {
            NeedApp();
            if (Text("ref") != null)
            {
                var element = Find(Text("ref"));
                Activate(WindowOf(element));
                element.SetFocus();
            }
            else
            {
                var windows = Windows();
                if (windows.Count == 0) throw new Problem("The app has no open window.");
                Activate(windows[0]);
            }
            Press(Text("key"));
            Thread.Sleep(300);
            return "Pressed " + Text("key") + ".";
        }

        static readonly Dictionary<string, ushort> keys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
            { "Enter", 13 }, { "Tab", 9 }, { "Escape", 27 }, { "Esc", 27 }, { "Backspace", 8 }, { "Delete", 46 }, { "Insert", 45 }, { "Space", 32 },
            { "Left", 37 }, { "Up", 38 }, { "Right", 39 }, { "Down", 40 }, { "ArrowLeft", 37 }, { "ArrowUp", 38 }, { "ArrowRight", 39 }, { "ArrowDown", 40 },
            { "Home", 36 }, { "End", 35 }, { "PageUp", 33 }, { "PageDown", 34 }, { "Ctrl", 17 }, { "Control", 17 }, { "Shift", 16 }, { "Alt", 18 }
        };

        static void Press(string combination)
        {
            if (!Family().Contains(PidOf(GetForegroundWindow()))) throw new Problem("The app is no longer in front, so nothing was typed.");
            var codes = combination.Split('+').Select(part => part.Trim()).Select(part =>
            {
                ushort code; int number;
                if (keys.TryGetValue(part, out code)) return code;
                if (part.Length > 1 && char.ToUpperInvariant(part[0]) == 'F' && int.TryParse(part.Substring(1), out number) && number >= 1 && number <= 24) return (ushort)(111 + number);
                if (part.Length == 1 && char.IsLetterOrDigit(part[0]) && part[0] < 128) return (ushort)char.ToUpperInvariant(part[0]);
                throw new Problem("Unknown key \"" + part + "\".");
            }).ToList();
            Send(codes.Select(code => Virtual(code, false)).Concat(Enumerable.Reverse(codes).Select(code => Virtual(code, true))).ToArray());
        }

        static Input Virtual(ushort code, bool up)
        {
            // Arrows and the block above them are "extended" keys. Without this they act as the number pad.
            var extended = code >= 33 && code <= 46 && code != 44;
            return new Input { Type = 1, Key = new KeyInput { Code = code, Flags = (up ? 2u : 0u) | (extended ? 1u : 0u) } };
        }
        static Input Unicode(char letter, bool up) { return new Input { Type = 1, Key = new KeyInput { Scan = letter, Flags = 4u | (up ? 2u : 0u) } }; }
        static void Send(params Input[] input) { SendInput((uint)input.Length, input, Marshal.SizeOf(typeof(Input))); }

        // ---- Windows ----

        [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] struct Pixel { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort Code, Scan; public uint Flags, Time; public IntPtr Extra; }
        // 40 bytes in a 64-bit process: the native union is as large as its mouse member.
        [StructLayout(LayoutKind.Explicit, Size = 40)] struct Input { [FieldOffset(0)] public uint Type; [FieldOffset(8)] public KeyInput Key; }
        delegate bool WindowVisitor(IntPtr window, IntPtr data);

        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern bool EnumWindows(WindowVisitor visitor, IntPtr data);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect box);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr context, uint flags);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint kind);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pixel point);
        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, int data, IntPtr extra);
        [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    }
}
