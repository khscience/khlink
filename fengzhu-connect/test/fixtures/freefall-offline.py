"""Run the native Freefall Windows client against its bundled offline test brain.

Usage: python freefall-offline.py PATH_TO_FREEFALL [phone|literal|speech|continuous|speech-gap|local|refusal|background|reply]
       python freefall-offline.py PATH_TO_FREEFALL adb-results --serial DEVICE [--pcm SAMPLE]
Use a verified Windows distribution. No user profile, camera, screen, real
account or online model is needed. The test client always passes --fake.
The speech, continuous and speech-gap cases also require a local Whisper server on 127.0.0.1:8178.
Use only synthetic test audio with the Android fixture.
"""
import argparse
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time


def run(root, case, home, serial=None, pcm=None):
    exe = root / "bin/freefall-windows.exe"
    brain = root / "brain/python/python.exe"
    node = shutil.which("node")
    if not exe.is_file() or not brain.is_file() or not node:
        raise RuntimeError("Freefall Windows distribution and Node are required")
    env = {key: val for key, val in os.environ.items() if key.upper() in (
        "PATH", "WINDIR", "SYSTEMROOT", "PATHEXT", "SYSTEMDRIVE", "OS", "PROCESSOR_ARCHITECTURE")}
    env.update(HOME=home, USERPROFILE=home, APPDATA=home, LOCALAPPDATA=home,
               TEMP=home, TMP=home, PYTHONUTF8="1")
    provider = "fake:demo"
    if case == "reply":
        script = Path(home) / "question.txt"
        script.write_text('say "下一步往哪里滚动？"\n', encoding="utf8")
        env["FREEFALL_FAKE_SCRIPT_FILE"] = str(script)
        provider = "fake:fixture"
    if case == "background":
        script = Path(home) / "offline.txt"
        script.write_text('click 100 100\ndone "completed"\n', encoding="utf8")
        env["FREEFALL_FAKE_SCRIPT_FILE"] = str(script)
        provider = "fake:fixture"
    if case == "adb-results":
        if not serial:
            raise ValueError("Supply --serial with an explicit test device")
        env["FREEFALL_FAKE_SCRIPT_FILE"] = str(Path(home) / "results.txt")
        env["FREEFALL_MAX_TURNS"] = "6"
        provider = "fake:fixture"
    endpoint = ("127.0.0.1", 28769)
    with socket.socket() as check:
        check.bind(endpoint)
    args = [brain, "-I", "-B", "-m", "freefall.cli", "serve", "--provider", provider,
            "--decider", "local", "--host", endpoint[0], "--port", str(endpoint[1])]
    with subprocess.Popen(args, env=env, cwd=home) as proc:
        try:
            deadline = time.monotonic() + 75
            while proc.poll() is None:
                try:
                    socket.create_connection(endpoint, timeout=0.5).close()
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("offline brain is not ready")
                    time.sleep(0.25)
            else:
                raise RuntimeError("offline brain exited during startup")
            fixture = Path(__file__).resolve().with_name("freefall-loopback.cjs")
            if case == "adb-results":
                fixture = fixture.parents[3] / "android/qa/freefall-adb/run.cjs"
                adb_env = env.copy()
                for key in ("ANDROID_ADB_SERVER_PORT", "KHLINK_QA_CONNECTOR_DIR"):
                    if key in os.environ:
                        adb_env[key] = os.environ[key]
                cmd = [node, fixture, serial, "--results", exe]
                if pcm is not None:
                    cmd.append(pcm.resolve(strict=True))
                subprocess.run(cmd, check=True, env=adb_env, cwd=home, timeout=125)
            else:
                subprocess.run([node, fixture, exe, case], check=True, env=env, cwd=home, timeout=125)
        finally:
            proc.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--pcm", type=Path, help="Optional synthetic 16 kHz speech for adb-results with local Whisper")
    parser.add_argument("--serial", help="ADB device for adb-results")
    parser.add_argument("case", choices=("adb-results", "local", "phone", "reply", "literal", "speech", "continuous", "speech-gap", "refusal", "background"), nargs="?", default="local")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="khlink-freefall-") as profile:
        run(options.root.resolve(), options.case, profile, options.serial, options.pcm)
