// In-process stand-ins for the small part of Win32/UIA used by the two
// Windows drivers during navigation and before they write to a composer.
using System;
using System.Collections.Generic;

public class FixtureWindow {
    public const string Target = "00000000-0000-4000-8000-000000000001";
    public const string Other = "00000000-0000-4000-8000-000000000002";
    public const string Title = "Meeting";
    public static bool Codex, Minimized, WrongPage, CannotRestore;
    public static int EditorReads, LinkClicks;
    public static readonly List<int> WindowCommands = new List<int>();
    public static bool IsIconic(IntPtr handle) { return Minimized; }
    public static IntPtr GetForegroundWindow() { return new IntPtr(2); }
    public static bool ShowWindow(IntPtr handle, int command) {
        WindowCommands.Add(command);
        if (command == 4 && !CannotRestore) Minimized = false;
        if (command == 6 || command == 7) Minimized = true;
        return true;
    }
    public static bool ShowWindowAsync(IntPtr handle, int command) { return ShowWindow(handle, command); }
}
public class KhAgWin : FixtureWindow {}
namespace KhLink { public class CodexWindowState : FixtureWindow {} }

namespace System.Windows.Automation {
    public enum ControlType { Document, Hyperlink, Edit, Text, Button }
    public enum TreeScope { Descendants }
    public class PropertyCondition {
        public object Value;
        public PropertyCondition(string property, object value) { Value = value; }
    }
    public class AndCondition { public AndCondition(object left, object right) {} }
    public class InvokePattern { public const string Pattern = "invoke"; }
    public class ValuePattern { public const string Pattern = "value"; }
    public class ScrollItemPattern { public const string Pattern = "scroll"; }

    public class AutomationElement {
        public const string ControlTypeProperty = "type", NameProperty = "name";
        public AutomationElement Current { get { return this; } }
        public int NativeWindowHandle { get { return 1; } }
        public object BoundingRectangle { get { return new { IsEmpty = false, Width = 800, Height = 600 }; } }
        public bool IsOffscreen { get { return false; } }
        public string Name = "", Value = "", ClassName = "";
        public static AutomationElement FromHandle(IntPtr handle) {
            if (handle != new IntPtr(1)) throw new Exception("Unknown fixture handle");
            return new AutomationElement { Name = FixtureWindow.Title + " - Antigravity" };
        }
        public AutomationElement GetCurrentPattern(string pattern) { return this; }
        public void ScrollIntoView() {}
        public void Invoke() { FixtureWindow.LinkClicks++; }
        public AutomationElement FindFirst(TreeScope scope, object condition) {
            var elements = FindAll(scope, condition);
            return elements.Length == 0 ? null : elements[0];
        }
        public AutomationElement[] FindAll(TreeScope scope, object condition) {
            var property = condition as PropertyCondition;
            if (property == null) return new AutomationElement[0];
            if (Equals(property.Value, ControlType.Edit)) FixtureWindow.EditorReads++;
            // A minimized Codex window can still expose the document title.
            if (FixtureWindow.Minimized && !(FixtureWindow.Codex && Equals(property.Value, ControlType.Document)))
                return new AutomationElement[0];
            string url = "https://127.0.0.1:17321/c/";
            if (Equals(property.Value, ControlType.Document)) {
                string id = FixtureWindow.WrongPage ? FixtureWindow.Other : FixtureWindow.Target;
                return new[] { new AutomationElement { Name = FixtureWindow.Title, Value = url + id + "?project=demo#chat" } };
            }
            // Even after this same-title link is pressed the document can
            // still show another conversation (a stalled navigation).
            if (Equals(property.Value, ControlType.Hyperlink) && FixtureWindow.WrongPage)
                return new[] { new AutomationElement { Name = FixtureWindow.Title, Value = url + FixtureWindow.Target } };
            if (Equals(property.Value, ControlType.Edit)) {
                return new[] { new AutomationElement { Name = "Message Codex", ClassName = "ProseMirror", Value = "unfinished desktop draft" } };
            }
            return new AutomationElement[0];
        }
    }
}
