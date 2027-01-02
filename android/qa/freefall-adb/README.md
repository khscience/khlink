# 用 ADB 验证 Freefall 听写和指令

此测试运行 Android 应用里的 Kotlin 源码。它将独立的 DEX 测试程序放在指定测试设备的临时目录，用标准输入输出连接本机测试进程，结束时删除程序和临时目录。不会安装 APK、读手机账号、访问麦克风或启动正式连接器。

除需要拦截编码器的 `encode` 外，场景会运行手机端和电脑端的 `AccountSkydive`。手机产生请求和会话编号，电脑检查目标设备、时效与会话归属，手机只接收匹配的回复。两端时间应相差不到一分钟。测试设备名、连接对象与账号均为测试数据。ADB 代替线上网络，画面附件只传递并校验固定的测试字节，不截屏，不验证加密传输或画质。

## 用 Windows 配套服务检查手机结果

先按下文构建测试程序，使用已校验的 Freefall 0.3.2 Windows 安装目录。保证本机 28769 端口空闲。在仓库根目录运行以下命令。

```powershell
python fengzhu-connect/test/fixtures/freefall-offline.py <Freefall目录> adb-results --serial <测试设备序列号>
```

本机启动随附的客户端与服务，使用临时配置、模拟画面和固定回答。检查手机显示提问、关闭回复共享、结束演练、重复输入、达到轮次上限和操作无进展。`result-image` 还会移除指令回执中的画面附件，手机必须只补查同一回执一次。`result-disconnect` 等演练客户端正常退出，再断开手机的回执通道，核对手机能提示结果不确定。每项只向客户端提交一次。测试后关闭服务。
如果已经启动本机 Whisper，可以追加 `--pcm <合成语音.pcm>`，先验证取消听写后重新录入、找回识别结果和确认提交。样本要求见下文。只使用合成语音。

## 验证连接时的自动听音

构建后运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --launch`。电脑在首次刷新后仍等待授权，随后返回两次共享画面。对照手机发出的请求和 Windows 连接器交给模拟面板的参数。选择 Freefall 并保留原自动听音偏好、选择 Skydive 但关闭自动听音，两种情况都不应请求听音。选择 Skydive 且已开启自动听音时，只在第一次刷新请求一次。不会启动桌面应用、使用麦克风或操作真实授权。

## 验证 Windows 停止超时和重试

运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --stop`。使用测试进程对象和模拟时钟，第一次停止不返回退出事件。5 秒后只允许原连接重试停止，收到退出事件才允许新指令。断言启动一次、停止两次、语音上传零次。不会操作真实桌面或停止用户进程。

在 `--stop` 后追加已校验版本的 `freefall-windows.exe` 绝对路径，可改用实际 Windows 客户端的模拟桌面和本机测试服务。测试服务确认收到指令后才开始停止。首次只模拟信号已发，不终止进程。手机至少等待 5 秒后，第二次请求终止本轮创建的客户端并检查系统退出事件。

运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --stop-disconnect <freefall-windows.exe绝对路径>`，同样模拟第一次停止信号未生效。手机发出一次停止后立即断开并重连，测试不额外等待。校验手机自动遵守电脑的 3 秒申请间隔。新连接只能等待，不能接管旧操作或听写。电脑在第一次请求约 5 秒后重试停止，收到客户端实际退出事件后，手机自动恢复。核对两次连接、一次业务提交、一次手机停止、两次电脑停止尝试及零语音上传。

## 验证短时间内重新连接

运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --reopen`。支持用 `KHLINK_QA_CONNECTOR_DIR` 分别指定旧版和新版连接器目录。手机收到共享后立即重连、停留 1.75 秒再连、停留 3.25 秒再连。前两项应只等到约 3 秒，最后一项应直接发送。等待期间主动关闭、换电脑、账号掉线三种情况，桌面端都只应收到第一轮的申请和关闭。此测试不需要 Freefall 或麦克风。

## 验证从 Skydive 切换到 Freefall

运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --switch`。使用支持 Freefall 的 Windows 连接器，分别验证电脑等待听音、操作排队时听音完成、进入页面时已经听音。只有仍待处理的请求会发出一次 `cancelListen`。不应出现其他控制、文字或录音上传。

要核对安装包里的 Windows 处理逻辑，按「用 Windows 安装包复测」设置 `KHLINK_QA_CONNECTOR_DIR`，再运行 `powershell.exe -NoProfile -NonInteractive -STA -File android/qa/freefall-adb/check-panel.ps1`。脚本加载包中通过校验的共享组件，使用无手机身份的隐藏窗口和独立的测试管道，检查取消后资源释放、迟到的确认和重复取消。不会调用实际开麦助手。

## 在手机上检查发送和草稿恢复

在 Android 项目目录用 `gradlew.bat -PkhlinkDemo :app:testDebugUnitTest :app:assembleDebug` 编译同一份代码，再运行 `./qa/queue-adb.ps1 -Serial <测试设备序列号> -ServerPort <ADB 服务端口> -IncludeFreefall`。它从演示包提取代码，在指定设备上临时运行队列、文件、共享重连和 Freefall 听写及草稿测试。不会点击应用界面。

界面回归另用隔离模拟器执行 `SkydiveInstrumentedTest`。其中 `continuousDictationKeepsTalkingAfterNoise` 检查电脑离线后找回指令和漏段提示，`waitForFreefallExitBeforeOfferingAnotherCommand` 检查强制超时后仍能找回指令、核对执行风险并取消。两项使用模拟的电脑回执。

## 用 Windows 安装包复测

默认加载仓库里的连接器。要复测自己构建并核对过的 Windows 安装包，先将它解包，再在本次 PowerShell 会话中设置 `$env:KHLINK_QA_CONNECTOR_DIR` 为解包所得的 `connector` 目录。可用该目录下的 `node.exe` 代替下面命令中的 `node`。测试会先检查依赖和共享面板组件，再显示实际使用的连接器版本。只对包含 Freefall 的候选包运行完整用例。测完执行 `Remove-Item Env:KHLINK_QA_CONNECTOR_DIR` 恢复默认。

旧电脑兼容测试可指定 Windows 0.4.29 安装包的连接器目录，执行 `node android/qa/freefall-adb/run.cjs 设备序列号 --legacy-frames`。这组测试不加载 Freefall，检查正常拼接 4K 分片、旧协议丢包超时后不重发操作、切换电脑后拒绝旧结果。`--frames` 用于支持分片补救的新版电脑。

## Windows 运行步骤

在仓库根目录打开 PowerShell。先按项目的正常流程完成一次 Android 调试构建，以便使用 Gradle 9.5.0、Android Gradle 插件 9.3.1 和 SDK 36 的本地缓存。还需要 JDK 17、Node.js、连接器依赖和已连接的 ADB 测试设备。构建使用独立编译器和 D8，测试包不会打入应用。

```
adb devices -l
./android/qa/freefall-adb/build.ps1
node android/qa/freefall-adb/run.cjs <测试设备序列号>
```

指定设备需支持命令行运行 Android Runtime，最低 API 28。如果设备不允许，改用项目的 Android 测试构建。不要改设备的安全设置。

基础六项检查取消消息丢失、压缩中再取消、切换授权、连续听写、慢识别和识别超时。每次在 Windows 进程内启动独立的共享和 Freefall 会话。第一段正在识别时故意丢掉取消消息。压缩中被取消的录音不会占用第二个上传编号。换授权后新录音不能携带旧的取消编号。这六项都不启动 Freefall 客户端。

- `slow` 模拟电脑识别用时 10.5 秒，期间继续请求画面。丢弃第一次返回的听写结果，要求手机只查询一次就能恢复草稿，不能重传录音。
- `timeout` 模拟电脑超过识别时限。双方支持延长等待时为 30 秒，旧版配对为 15 秒。要求手机收到明确的听写超时提示，在同一次共享中重新录音成功。

## 检查 2K 和 4K 分段恢复

构建后运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --frames`。七项均由手机发起，在隔离的电脑端记录草稿次数。测试使用固定字节模拟大图和补图，不读取桌面，也不启动 Freefall。

- `screen-full` 收齐 4K 图像，下一帧沿用原会话和完整图像作为增量基准。
- `screen-request` 丢弃 2K 画面的第二段请求，`screen-last` 丢弃三段 4K 画面的最后一段请求。补图后重新投递迟到的请求，应被拒绝。
- `screen-image` 保留分段回执并移除图片附件，要求只补一次完整图，草稿只投递一次。
- `screen-reply` 丢弃 4K 分段的回复，`screen-slow` 等手机申请补图时才让上一次读取完成。
- 以上五项缺片测试各记录一次草稿，恢复一张完整画面，然后重新请求原来的分辨率。预期 `drafts: 1, replacements: 1, resumed: 1`。
- `screen-switch` 在读分段时模拟切换电脑。旧连接只结束共享，不再补图或续传，草稿不重复发送。

在隔离 Android 模拟器上运行 `FreefallRelayInstrumentedTest` 时，也可让 `fengzhu-connect/test/fixtures/freefall-encrypted-relay.cjs` 对应测试丢失的附件。使用 `--omit-poll-blob` 检查普通刷新，或使用 `--omit-piece-blob` 并在手机端增加 `-e losePiece yes` 检查分片。两种模式都保留原请求回执，测试中继只在本机运行。

## 较慢的电脑听写

```powershell
node android/qa/freefall-adb/run.cjs <测试设备序列号> --busy
```

让测试连接器等 21 秒才返回识别结果。要求手机在同一次共享中继续收画面，只上传一次有效语音，直接回执丢失时只查一次文字，不执行指令。使用上一版连接器或手机时按旧时限退出，此项预期不通过。

可在 `--busy` 后追加包含「向下」的合成普通话 PCM 文件路径。此时在 21 秒排队后实际调用本机 Whisper（127.0.0.1 的 8178 端口），需提前启动服务。此模式不启动 Freefall 客户端，手机不会自动执行识别结果。

加密中转测试可在 `--synthetic --lose-cancel --lose-dictation --late-reconnect` 上增加 `--slow-whisper`，使用本机 Whisper 和合成音频验证排队 19 秒后的实际识别结果。

## 断开时同时取消画面和听写

```powershell
node android/qa/freefall-adb/run.cjs <测试设备序列号> --pause
```

让电脑延后返回画面和听写结果，等两项请求都在等待时，手机主动关闭同一条连接两次。要求两个请求都能退出，电脑的识别任务被取消，只处理一次断开，旧连接无法再取画面或上传音频。此项用测试音频，不操作真机界面。切到桌面、熄屏和系统权限弹窗另在隔离设备上用 SkydiveInstrumentedTest 验证。

## 连续听写时模拟电脑繁忙

启动下节的多语言 Whisper 服务。准备四份 16 kHz、单声道、16 位小端合成普通话 PCM，无文件头，分别命名为 `1.pcm` 至 `4.pcm`。每份仅一句「帮我看一下北京今天的天气」，依次把城市换为北京、上海、南京和深圳。短句每份长 0.3 至 4.14 秒，建议约 4 秒，句中不留长停顿。另准备同样四个城市的长句，每份 6.06 至 7.8 秒，连续说到第 6 秒以后，例如「帮我看一下北京今天的天气，下雨就提醒我带一把雨伞」。两组放在不同目录。

```powershell
node android/qa/freefall-adb/run.cjs <测试设备序列号> --backlog <短句目录>
node android/qa/freefall-adb/run.cjs <测试设备序列号> --backlog-full <长句目录>
```

先模拟取消一份旧录音，故意丢掉取消信号。新录音第一句到达电脑后丢弃直接回复，等手机录满剩余三句并停录后才允许补查。短句应合并最后两句，共三次有效上传，录完四句也不会自动停录。长句应有四次有效上传，第四句后触发提前停录保护。两组都检查旧录音被中止、四个地名各出现一次且顺序正确、只补查一次、无重传、无桌面指令。此测试使用真实本机识别，不能替代现场收音测试。

## 静音片段的回执丢失

构建测试程序后运行 `node android/qa/freefall-adb/run.cjs <测试设备序列号> --silence`。测试取消第一段录音，让识别服务的替身为后两段依次返回两个静音标记和「翻一页」。静音段的第一次回复会被丢弃。手机应只补查一次文字，记录第 1 段没听清，并完整保留下一句。日志应有 `uploads: 3`、`aborted: 1`、`draftReads: 1`、`commands: 0`。可配合 `KHLINK_QA_CONNECTOR_DIR` 对照旧连接器。此用例不需要占用 Whisper 端口。

另有 `--silence-clicks`，需要先在本机启动多语言 Whisper 服务。手机生成 15 个短脉冲来模拟按键声，经实际音频编码和本地识别后补查。下一句仍使用固定文本「翻一页」。不同识别模型可能返回不同内容，出现非空转写时该检查会失败，请先核对本地服务和模型设置。

## 可选的离线语音和客户端演练

按[使用说明](../../../docs/zh-CN/freefall.md)在本机运行多语言 Whisper 服务。准备时长 0.3 至 9.96 秒、16 kHz、单声道、16 位小端 PCM 的合成普通话样本，包含「向下」，无 WAV 文件头。只用演示语句。将以下占位符替换为实际参数。

```
node android/qa/freefall-adb/run.cjs <测试设备序列号> <合成语音.pcm>
node android/qa/freefall-adb/run.cjs <测试设备序列号> <合成语音.pcm> <freefall-windows.exe 的绝对路径>
```

只提供语音文件时追加一项手机编码、电脑解码与本地语音识别检查。另提供客户端时运行五项确认演练，分别检查听写后确认、取消后直接打字、连续取消且录音丢失、指令丢失和回执丢失。只允许与测试版本 0.3.1 或 0.3.2 的 SHA-256 一致的 Windows 客户端，使用 `--fake`、`dry-run` 和本机回环测试服务。要求客户端收到的文字与确认内容完全相同，重复确认旧画面不能提交第二次。每项各有一条 `exit: 0, posted: 1, matched: 1`。

使用多语言模型时，请按使用说明给本机识别服务加上 `-l auto`。默认按英语识别可能让普通话样本在校验「向下」时失败。

客户端演练还会验证手机收到的回复。`typed` 和 `lost-reply` 的第二行分别含 `ok=false` 和 `key is not set`，两项都应正常结束，手机只收到首行和预览标记。`lost-upload` 关闭回复共享，手机不应收到回复。其余两项校验最后一条单行回复。

- `lost-upload` 丢弃两次取消和第二段录音。要求键盘确认能终止仍在识别的第一段，并拒绝迟到的第二段。预期 `aborted: 1, submissions: 1, commands: 1`。
- `lost-command` 将原指令延迟到只读查询之后。要求连接器拒绝迟到的指令，确认没有执行，测试再模拟用户核对并第二次确认。预期 `submissions: 2, pulls: 1, commands: 1`。
- `lost-reply` 在客户端已接收后丢弃回执。要求手机只查询一次，无需再次确认。预期 `submissions: 1, pulls: 1, commands: 1`。

测试范围限于 Android Runtime、账号消息处理、Windows 连接器逻辑及可选的客户端演练。完整 App 还要另外验证界面、授权、麦克风、加密中继、网络切换、真实桌面操作和升级。
