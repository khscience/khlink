"""Windows local preview launcher. The short-lived QR stays in memory."""
from pathlib import Path
import json
import queue
import subprocess
import threading
import tkinter as tk
import os
import sys

ROOT = Path(__file__).resolve().parents[1]
BG = "#f4f6f9"

def run():
    window = tk.Tk()
    window.withdraw()
    window.title("khLink  /  Skydive")
    window.configure(bg=BG)
    window.resizable(False, False)
    events = queue.Queue()
    child = None
    def line(text, font=10, color="#54677d", bold=False):
        label = tk.Label(window, text=text, bg=BG, fg=color, justify="center",
                         font=("Microsoft YaHei UI", font, "bold" if bold else "normal"))
        label.pack(padx=20, pady=4)
        return label
    tk.Frame(window, height=15, bg=BG).pack()
    line("khLink    /    WINDOWS", 9, "#316c9c", True)
    title = line("Skydive 临时直连", 16, "#132b40", True)
    details = line("正在准备一次性连接码…")
    canvas = tk.Canvas(window, width=340, height=340, bg="white", highlightthickness=0)
    canvas.pack(pady=12)
    help_text = line("仅在本机允许后共享，默认只能查看。")
    def close():
        if child and child.poll() is None:
            try:
                child.stdin.close()
                child.wait(timeout=4)
            except (OSError, subprocess.TimeoutExpired):
                if child.poll() is None:
                    child.terminate()
        window.destroy()
    button = tk.Button(window, text="取消连接", font=("Microsoft YaHei UI", 10), relief="flat",
                       bg="#deebf5", fg="#214d72", padx=26, pady=6, command=close)
    button.pack(pady=(9, 20))
    window.protocol("WM_DELETE_WINDOW", close)
    check = "--check" in sys.argv
    if not check:
        window.deiconify()
    def collect():
        for raw in child.stdout:
            if raw.startswith(b"preview "):
                events.put(json.loads(raw[8:]))
        events.put({"status":"eof"})
    def handle():
        while not events.empty():
            data = events.get_nowait()
            if "rows" in data:
                rows = data["rows"]
                n = len(rows)
                side = min(7, max(3, 385 // (n + 8)))
                size = side * (n + 8)
                image = tk.PhotoImage(width=n+8, height=n+8)
                image.put("white", to=(0, 0, n+8, n+8))
                image.put(" ".join("{"+" ".join("#0b1926" if c=="1" else "white" for c in row)+"}" for row in rows), to=(4, 4))
                canvas.image = image.zoom(side)
                canvas.configure(width=size, height=size)
                canvas.create_image(0, 0, image=canvas.image, anchor="nw")
                if check:
                    import cv2
                    import numpy as np
                    import hashlib
                    buf = canvas.image.data(format="png") if hasattr(canvas.image, "data") else window.tk.call(str(canvas.image), "data", "-format", "png")
                    pixels = cv2.imdecode(np.frombuffer(buf, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
                    value, _, _ = cv2.QRCodeDetector().detectAndDecode(pixels)
                    assert value and hashlib.sha256(value.encode()).hexdigest()==data["digest"]
                    print("QR render and roundtrip OK", size, "px")
                    window.passed = True
                    close()
                    return
                details.configure(text="手机和电脑连接同一网络，在 khLink 设置中\n打开「Skydive 远程桌面」，点「扫码申请共享」。")
                help_text.configure(text="仅自己扫码，5 分钟内有效。\n在电脑确认后才会共享画面。")
                continue
            status = data.get("status")
            if status == "checked":
                continue
            canvas.delete("all")
            canvas.image = None
            canvas.pack_forget()
            if status == "connected":
                title.configure(text="已连接手机，请核对授权窗口")
                details.configure(text="核对两端显示的数字，再选择屏幕和共享权限。")
                button.configure(text="断开临时连接")
                help_text.configure(text="关闭此窗口会断开共享。\nSkydive 任务和麦克风需要单独停止。")
            elif status in ("closed","expired"):
                close()
                return
            else:
                title.configure(text="未能建立临时直连")
                details.configure(text="请检查本机网络和连接器依赖，重新打开此窗口。")
                help_text.configure(text="原有账号连接未改变。")
                button.configure(text="关闭")
                if check:
                    close()
                    return
        window.after(100, handle)
    try:
        env = dict(os.environ)
        env["NODE_PATH"] = str(Path(env["LOCALAPPDATA"]) / "khLink/connector/node_modules")
        args = ["node.exe", str(ROOT / "ops/skydive-session.cjs")]
        if check:
            args.append("--check")
        child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 cwd=ROOT, env=env, creationflags=subprocess.CREATE_NO_WINDOW)
        threading.Thread(target=collect, daemon=True).start()
    except OSError:
        events.put({"status":"error"})
    if check:
        window.after(25000, close)
    window.after(100, handle)
    window.mainloop()
    if check and not getattr(window, "passed", False):
        raise SystemExit(1)

if __name__ == "__main__":
    run()
