"""Run the isolated Android demo against test pixels and synthetic controls only.

From the repo root with both demo APKs installed, pass one adb device serial.
Requires Windows PowerShell, Node with connector dependencies, adb and scrcpy.
Only the disposable headless Skydive_isolated AVD accepts --isolated-avd.
"""
import re
import subprocess as sp
import sys
from queue import Empty, Queue
from threading import Thread
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "vip.fengzhu.bridge.demo"


def main(serial, isolated_avd=False):
    def adb(*args, timeout=15):
        return sp.check_output(["adb", "-s", serial, *args], timeout=timeout,
                               encoding="utf-8", errors="replace").strip()

    packages = adb("shell", "pm", "list", "packages", PACKAGE).splitlines()
    if any("package:" + package not in packages for package in (PACKAGE, PACKAGE + ".test")):
        raise RuntimeError("Install the isolated demo and its test APK first")

    # A real phone must always use the separate display created by this process.
    # Never fall back to a phone's main screen when scrcpy cannot start.
    reverse = peer = display = None
    display_ids = Queue()

    def find_display(stream):
        for line in stream:
            match = re.search(r"New display: .*?\(id=(\d+)\)", line)
            if match:
                display_ids.put(match.group(1))
        display_ids.put(None)

    rec = None
    try:
        if isolated_avd:
            if (not re.fullmatch(r"emulator-\d+", serial) or
                    adb("shell", "getprop", "ro.kernel.qemu") != "1" or
                    adb("emu", "avd", "name").splitlines()[0] != "Skydive_isolated"):
                raise RuntimeError("Only the disposable Skydive_isolated AVD is allowed")
            display = "0"
        else:
            size = "540x1080/200" if serial.startswith("emulator-") else "1000x2000/360"
            rec = sp.Popen(["scrcpy", "-s", serial, "--new-display=" + size,
                            "--no-vd-system-decorations", "--no-audio", "--no-power-on",
                            "--no-window", "--no-playback", "--no-clipboard-autosync",
                            "--max-fps=2", "--time-limit=150", "--record-format=mkv", "--record=NUL"],
                           stdout=sp.PIPE, stderr=sp.STDOUT, encoding="utf-8", errors="replace")
            Thread(target=find_display, args=(rec.stdout,), daemon=True).start()
            try:
                display = display_ids.get(timeout=40)
            except Empty:
                raise RuntimeError("Isolated display timed out") from None
            if not display or int(display) <= 0 or rec.poll() is not None:
                raise RuntimeError("No isolated display created")
        peer = sp.Popen(["node", "fengzhu-connect/test/fixtures/skydive-phone.cjs", "--controls"],
                        stdout=sp.PIPE, cwd=ROOT, encoding="utf-8", errors="replace")
        port = None
        for line in peer.stdout:
            if line.startswith("fixture port "):
                port = line.strip().split()[-1]
                break
        if not port or not port.isdecimal():
            raise RuntimeError("Fixture startup failed")
        if rec and rec.poll() is not None:
            raise RuntimeError("Isolated display closed during fixture startup")
        dest = "tcp:" + port
        adb("reverse", "--no-rebind", dest, dest)
        reverse = dest
        result = adb("shell", "am", "instrument", "-w", "-r", "-e", "class",
                     "vip.fengzhu.bridge.SkydiveInstrumentedTest", "-e", "displayId", display,
                     "-e", "skyFixturePort", port, "-e", "skyControls", "synthetic",
                     "-e", "isolatedAvd", "yes" if isolated_avd else "no",
                     PACKAGE + ".test/androidx.test.runner.AndroidJUnitRunner", timeout=75)
        if "OK (1 test)" not in result or "INSTRUMENTATION_STATUS_CODE: 0" not in result:
            raise RuntimeError(result[-1800:])
        output = peer.communicate(timeout=8)[0]
        if peer.returncode:
            raise RuntimeError("Fixture checks failed\n" + output[-400:])
        print("Android direct preview passed on isolated display", display)
        print(next(line for line in output.splitlines() if line.startswith('{"drafts":')))
    finally:
        # A slow scrcpy exit must not strand an ADB mapping or mask a failure
        # in the instrumentation runner. Only clean up this test's processes.
        try:
            if reverse:
                adb("reverse", "--remove", reverse)
        finally:
            for proc in (peer, rec):
                if proc and proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except sp.TimeoutExpired:
                        proc.kill()
                        print("Test helper slow to exit:", proc.args[0], file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 2 and not (len(sys.argv) == 3 and sys.argv[2] == "--isolated-avd"):
        sys.exit("Usage: python ops/test-skydive-phone.py SERIAL [--isolated-avd]")
    main(sys.argv[1], isolated_avd=len(sys.argv) == 3)
