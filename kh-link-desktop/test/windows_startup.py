"""Exercise Windows startup with the built desktop executable and native Win32 fixtures.

Run with khLink Desktop closed. The connector can remain running.
"""

import argparse
from pathlib import Path
import subprocess
import threading
import time

import win32api
import win32con
import win32event
import win32gui
import win32process


INSTANCE_MUTEX = "vip.khlink.desktop-sim"
INSTANCE_CLASS = "vip.khlink.desktop-sic"
INSTANCE_WINDOW = "vip.khlink.desktop-siw"


def window_handles(pid):
    handles = []

    def collect(hwnd, _):
        if win32process.GetWindowThreadProcessId(hwnd)[1] == pid:
            handles.append(hwnd)

    win32gui.EnumWindows(collect, None)
    return handles


def expect_startup_notice(exe, expected, timeout):
    started = time.monotonic()
    labels = []
    with subprocess.Popen([str(exe)], cwd=exe.parent) as process:
        try:
            while process.poll() is None and time.monotonic() - started < timeout:
                for hwnd in window_handles(process.pid):
                    kind = win32gui.GetClassName(hwnd)
                    assert kind != "Tauri Window", "The launcher created a second main window"
                    if kind != "#32770":
                        continue
                    labels = []
                    win32gui.EnumChildWindows(
                        hwnd, lambda child, _: labels.append(win32gui.GetWindowText(child)), None,
                    )
                    # EnumWindows can see the dialog before Windows has created
                    # its static text. Keep the same deadline for the full notice.
                    if not any(expected in label for label in labels):
                        continue
                    win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
                    assert process.wait(timeout=3) == 0
                    return round(time.monotonic() - started, 2)
                time.sleep(0.05)
            raise AssertionError(f"Expected {expected!r} within {timeout}s, got {labels!r}")
        finally:
            if process.poll() is None:
                process.kill()


def simulate_faults(exe):
    mutex = win32event.CreateMutex(None, True, INSTANCE_MUTEX)
    try:
        assert win32api.GetLastError() != 183, "Close khLink Desktop before running --faults"
        elapsed = expect_startup_notice(exe, "找不到它的窗口", 4)
        print(f"PASS: stale instance lock shows a notice in {elapsed}s", flush=True)

        created = threading.Event()
        release = threading.Event()

        def unresponsive_window():
            window_class = win32gui.WNDCLASS()
            window_class.lpszClassName = INSTANCE_CLASS
            window_class.hInstance = win32api.GetModuleHandle(None)
            window_class.lpfnWndProc = win32gui.DefWindowProc
            atom = win32gui.RegisterClass(window_class)
            try:
                hwnd = win32gui.CreateWindow(
                    atom, INSTANCE_WINDOW, 0, 0, 0, 0, 0, 0, 0, window_class.hInstance, None,
                )
                try:
                    created.set()
                    release.wait(timeout=12)
                finally:
                    win32gui.DestroyWindow(hwnd)
            finally:
                win32gui.UnregisterClass(atom, window_class.hInstance)

        fixture = threading.Thread(target=unresponsive_window)
        fixture.start()
        try:
            assert created.wait(timeout=3)
            elapsed = expect_startup_notice(exe, "窗口暂时无响应", 5)
            print(f"PASS: unresponsive window shows a notice in {elapsed}s", flush=True)
        finally:
            release.set()
            fixture.join(timeout=4)
    finally:
        mutex.Close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    args = parser.parse_args()
    executable = args.exe.resolve(strict=True)
    simulate_faults(executable)
