"""Windows Skydive regression suite. With --phone SERIAL, also drive the
official Android app from its disconnected Skydive page over the LAN.
Requires Python 3.9+, Windows PowerShell, Node 22+ with the connector's
dependencies installed, and adb for --phone. Only generated pixels, no
desktop feed, account reconnect or mic actions.
"""
import argparse
import json
import os
from pathlib import Path
import queue
import re
import socket
import subprocess as sp
import threading
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
TEST = ROOT / "fengzhu-connect" / "test"
PACKAGE = "vip.fengzhu.bridge"


def test_env():
    env = os.environ.copy()
    env.pop("KHLINK_TEST_SKY_WINDOW", None)
    # Linked Git worktrees can share the main checkout's installed packages.
    if (ROOT / ".git").is_file() and not (ROOT / "node_modules").is_dir():
        common = sp.check_output(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                 cwd=ROOT, encoding="utf8").strip()
        main = Path(common).parent
        modules = [main / "fengzhu-connect" / "node_modules", main / "node_modules"]
        paths = [str(p) for p in modules if p.is_dir()]
        if env.get("NODE_PATH"):
            paths.append(env["NODE_PATH"])
        if paths:
            env["NODE_PATH"] = os.pathsep.join(paths)
    return env


def windows_tests():
    env = test_env()
    for name in ("displays", "manager", "mic-startup", "mic", "trust", "compiled"):
        script = TEST / "fixtures" / ("skydive-" + name + ".ps1")
        sp.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-File", str(script)],
               cwd=ROOT, check=True, timeout=90, env=env)
    files = sorted(TEST.glob("skydive-*.test.js"))
    if not files:
        raise RuntimeError("Missing connector tests")
    sp.run(["node", "--test", "--test-concurrency=1", *map(str, files)],
           cwd=ROOT, check=True, timeout=240, env=env)


def preview(serial, port):
    def adb(*args, data=None):
        return sp.check_output(["adb", "-P", str(port), "-s", serial, *args],
                               input=data, timeout=20, stderr=sp.DEVNULL).decode("utf8", "replace")

    def guard():
        if PACKAGE + "/" not in adb("shell", "dumpsys window | grep mCurrentFocus"):
            raise RuntimeError("khLink is not in focus")

    def read():
        guard()
        raw = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        start = raw.index("<hierarchy")
        nodes = list(ET.fromstring(raw[start:raw.index("</hierarchy>") + 12]).iter("node"))
        if not nodes or any(n.get("package") != PACKAGE for n in nodes):
            raise RuntimeError("Unexpected app or overlay")
        return nodes

    def find(label):
        return [n for n in nodes if label in (n.get("text"), n.get("content-desc"))]

    def tap(label):
        nonlocal nodes
        target, = find(label) if isinstance(label, str) else [label]
        # Compose text labels can stay enabled inside a disabled button.
        parent = next((n for n in nodes if target in n), None)
        if parent is not None and parent.get("enabled") != "true":
            raise RuntimeError("Inactive button")
        x, y, r, b = map(int, re.findall(r"-?\d+", target.get("bounds")))
        if target.get("enabled") != "true" or not (0 <= x < r and 0 <= y < b):
            raise RuntimeError("Inactive control")
        guard()
        adb("shell", "input", "tap", str((x+r)//2), str((y+b)//2))
        time.sleep(.65)
        nodes = read()

    def field():
        box, = [n for n in nodes if n.get("class") == "android.widget.EditText"]
        if not find("扫码申请共享") or box.get("password") != "true":
            raise RuntimeError("Expected the temporary connection code field")
        return box

    def require(*labels):
        if not all(len(find(label)) == 1 for label in labels):
            raise RuntimeError("Unexpected Skydive page, stopping")

    nodes = read()
    require("Skydive", "远程桌面已断开", "重新连接当前电脑")
    if find("其他连接方式"):
        tap("其他连接方式")
    if find("输入直连码"):
        tap("输入直连码")
    if not find("申请共享屏幕"):
        guard()
        bounds = max((list(map(int, re.findall(r"\d+", n.get("bounds")))) for n in nodes),
                     key=lambda a: (a[2]-a[0])*(a[3]-a[1]))
        x, y, r, b = bounds
        adb("shell", "input", "swipe", str((x+r)//2), str(y+(b-y)*4//5),
            str((x+r)//2), str(y+(b-y)//3), "360")
        time.sleep(.6)
        nodes = read()
    require("扫码申请共享", "申请共享屏幕")
    if field().get("text"):
        raise RuntimeError("Refusing to replace an existing code")
    tap(field())
    fixture = TEST / "fixtures" / "skydive-phone.cjs"
    with sp.Popen(["node", str(fixture), "--temporary", "--view-only"], cwd=ROOT,
                  env=test_env(), stdout=sp.PIPE, text=True, encoding="utf8", errors="replace") as peer:
        lines = queue.Queue()
        def collect():
            for line in peer.stdout:
                lines.put(line.strip())
            lines.put(None)
        threading.Thread(target=collect, daemon=True).start()
        try:
            while True:
                line = lines.get(timeout=25)
                if line is None:
                    raise RuntimeError("Fixture did not start")
                if re.fullmatch(r"fixture port \d+", line):
                    break
            with socket.create_connection(("127.0.0.1", int(line.split()[-1])), timeout=5) as sock:
                offer = sock.makefile("rb").readline(1500).strip()
            if not re.fullmatch(rb"KHLINK://D/[A-Z2-7]{120,1189}", offer):
                raise RuntimeError("Bad fixture offer")
            nodes = read()
            if field().get("focused") != "true" or field().get("text"):
                raise RuntimeError("Connection field changed")
            guard()
            # Only the disposable offer goes into the password field. Avoid
            # command-line arguments, clipboard, device pairing and screenshots.
            adb("shell", "-T", data=b"input text " + offer + b"\nexit\n")
            time.sleep(.5)
            guard()
            if "mInputShown=true" in adb("shell", "dumpsys input_method | grep mInputShown"):
                adb("shell", "input", "keyevent", "KEYCODE_BACK")
            time.sleep(.5)
            nodes = read()
            if len(field().get("text", "")) != len(offer):
                raise RuntimeError("Incomplete fixture code")
            tap("申请共享屏幕")
            for _ in range(5):
                if find("Skydive test") and find("断开共享"):
                    break
                nodes = read()
            require("Skydive test", "断开共享")
            tap("最小化远程桌面")
            time.sleep(2)
            nodes = read()
            tap("恢复 Skydive 远程桌面" if find("恢复 Skydive 远程桌面") else "Skydive 远程桌面")
            require("Skydive test", "断开共享")
            tap("断开共享")
            require("远程桌面已断开", "重新连接当前电脑")
            if find("收起其他连接方式"):
                tap("收起其他连接方式")
            code = peer.wait(timeout=15)
            counts = {}
            while (line := lines.get(timeout=3)) is not None:
                if line.startswith('{"drafts":'):
                    counts = json.loads(line)
            if code or not counts.get("isolated") or counts.get("actions") != []:
                raise RuntimeError("Unexpected fixture result")
            print("ADB official app PASS", counts)
        finally:
            if peer.poll() is None:
                peer.terminate()


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--phone", help="ADB serial of the test phone")
    args.add_argument("--port", type=int, default=5037)
    opts = args.parse_args()
    windows_tests()
    if opts.phone:
        preview(opts.phone, opts.port)
