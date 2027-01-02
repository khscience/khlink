# Android 与 Windows 直连回归

在 Windows 上使用通过 ADB 授权的 ARM64 测试手机。测试不需要安装 App。手机通过临时目录加载调试包和测试包，不访问正式 App 的配对信息，不采集画面或声音。使用前确认允许在所选 Wi-Fi 上建立测试连接。

先在仓库根目录编译 Android 调试包和测试包。默认使用仓库内已安装依赖的连接器。如需测试打包版本，将环境变量 `KHLINK_QA_CONNECTOR_DIR` 指向解包并已具备运行依赖的连接器目录。

```powershell
Push-Location android
.\gradlew.bat -PkhlinkDemo :app:assembleDebug :app:assembleDebugAndroidTest
Pop-Location
adb devices -l
node android/qa/direct-adb/run.cjs <手机序列号> 5037
```

默认通过 ADB 反向映射连接到本机测试通道，验证隧道重连。局域网用例需要手机与电脑之间能直接通信。将下方地址替换成电脑对应的内网 IPv4 地址，按顺序执行。

```powershell
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址>
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --drop-first-frame
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --delay-begin
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --stale-fill
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --stale-fill
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --delay-begin
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --drop-first-frame
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --drop-offer
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --delay-offer
node android/qa/direct-adb/run.cjs <手机序列号> 5037 --lan <电脑内网地址> --delay-request
```

- `--lan` 使用本机临时配对，直接传入连接码内容，首次接通后复用配对重连。ADB 负责启动和回收测试程序，消息、画面及音频测试数据经过 Wi-Fi 上的 WebRTC 通道。
- `--drop-offer` 丢掉首个重连回复。`--delay-offer` 扣住首个回复，等到下一次请求时只交付第一个回复。
- `--delay-request` 暂存第二个请求，交付第一个回复。等手机已连上后才让电脑处理第二个请求，验证刚建立的连接仍可用。
- 每次成功应输出 `PASS direct`，3 个测试面板都关闭，填入操作仅一次，合成音频 6 块。局域网另校验旧通道在 5 秒内报告关闭。计时从发起重连开始。
- `--stale-fill` 在收到首图后等 2.8 秒，再请求填入。验证旧画面返回 `changed`，模拟用户核对新图并确认不同文本，电脑只收到新文本一次。成功回执与 Windows 的 `filled` 保持一致。
- `--delay-begin` 让首个申请晚 470 毫秒到达电脑。收到测试窗口已打开的信号时，手机立即取消并重新申请。两次申请之间仍执行电脑端的 3 秒间隔。
- `--drop-first-frame` 在手机收到等待授权状态后丢掉第一张模拟画面的响应。要求仅补取一次，沿用原共享，继续验证填入、声音、重连和撤销。不会跳过电脑端的同意步骤。
- 手机网络信息取自启动时的 Wi-Fi。这个测试不覆盖扫码界面、网络切换通知、公网中继、真实桌面应用或麦克风。退出后检查 `adb reverse --list` 中没有遗留本次映射。

## 检查压缩 APK 的原生组件

用同一台 ARM64 手机加载本地构建的普通调试包或发布包。只传入自己信任的 APK。脚本使用 Android SDK 的 ADB 和 Build Tools 36.0.0，依赖本项目已缓存的 WebRTC AAR 和 JDK 17 或更高版本。在仓库根目录运行，文件路径换成本次构建实际生成的 APK。

```powershell
.\android\qa\direct-adb\check-runtime.ps1 -Serial <手机序列号> -ServerPort 5037 -Apk .\android\app\build\outputs\apk\release\app-release-unsigned.apk
```

- 只把测试入口编进临时 DEX。WebRTC、JNA、Sodium 的 Java 类和原生库均取自传入的同一份 APK，避免测试依赖遮住压缩构建中被删掉的类。
- 在手机上初始化 Sodium，创建两个本地 WebRTC 端点，完成协商，双向各传 96 KiB 并逐字节核对。输出 `PASS APK native runtime` 为通过。没有安装、打扰用户界面、读取配对或请求音视频轨道。
- 这项检查不启动完整应用，也不连接电脑。它补充前面的跨端流程。若 ADB 异常退出，查看脚本的清理警告，只核对本次测试对应的临时目录。
