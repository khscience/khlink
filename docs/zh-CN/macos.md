# khLink for Mac

Mac 上装一个 **khLink 应用**（`khLink.app`）就够了：它是菜单栏小程序，第一次打开时带你装好后台服务、在浏览器里登录、授权桌面控制；之后随 Mac 登录自动运行，自己更新。手机可以遥控这台 Mac 上的 Codex（含 Codex 桌面 App）、Claude Code、Hermes、DSH、PI WEB 和反重力。

> 2026-11-27 起（Mac 应用 0.3.0 / 连接器 0.3.13；Codex 桌面窗口、新建反重力任务、PI WEB 从 Mac 应用 0.3.1 / 连接器 0.3.15 / 手机 0.3.13 起；反重力置顶、改名、回答提问和额度从 Mac 应用 0.3.2 / 连接器 0.3.18 起）。更早的命令行安装方式仍然可用，见文末「命令行安装」。

## 下载与安装

要求：macOS 13 或更新，Apple 芯片或 Intel 都可以。不用另装 Node.js（安装包里带了）。

1. 从 [GitHub Release](https://github.com/khscience/khlink-releases/releases/latest) 下载 `khLink-mac-<版本>.dmg`，可以用同页的 `SHA256SUMS.txt` 核对。
2. 双击打开 dmg，把 **khLink** 拖到右边的 **应用程序** 文件夹。
3. 在「应用程序」里双击 khLink。第一次会被 macOS 拦下（见下一节「第一次打开被拦」），放行一次即可。
4. 打开后出现「khLink 设置」窗口，按顺序完成三步：
   - **安装后台服务**：自动进行，把连接器和 Node 运行环境装进你的用户目录（`~/Library/Application Support/khLink`），不要管理员密码。
   - **登录 khLink 账号**：点「在浏览器中登录」，在打开的网页里登录并点「授权」，5 分钟内有效。账号里已经有别的电脑时，这台 Mac 要等另一台电脑上的 khLink 把共享密钥交过来，所以**至少要有一台老电脑开着 khLink**（同 [多台电脑](multi-pc.md)）。
   - **授权桌面控制（可选）**：点「去授权」，在「系统设置 → 隐私与安全性 → 辅助功能」里打开 **khLink** 旁边的开关（会要 Mac 登录密码或指纹）。只用命令行智能体可以跳过，以后从菜单栏再开。
5. 窗口显示「已登录并在线」就完成了。打开手机 khLink，在电脑切换条里选这台 Mac。

如果是在 dmg 里直接双击 khLink（没拖进「应用程序」），它会提示「移过去并打开」，点一下由它自己复制过去。

### 第一次打开被拦

khLink for Mac 目前**没有 Apple 开发者签名和公证**（用的是 khLink 自己的固定签名，见「签名与自动更新」），所以从网上下载后第一次打开，macOS 会提示“无法打开‘khLink’”或“Apple 无法验证……是否包含恶意软件”。这时：

1. 点「完成」（不要点「移到废纸篓」）。
2. 打开「系统设置 → 隐私与安全性」，往下翻到「安全性」，会看到“已阻止‘khLink’……”，点旁边的 **仍要打开**，输入 Mac 密码。
3. 再双击 khLink，在弹出的确认框里点 **打开**。

只需要这一次，以后自动更新不会再提示。这几步 2026-11-29 在完整卸载后的 测试 Mac 上实际走过，见 Mac 0.3.5 测试记录。熟悉终端的话也可以用一条命令代替上面几步（含义：去掉这个文件的“从网上下载”标记）：

```bash
xattr -dr com.apple.quarantine /Applications/khLink.app
```

## 菜单栏

菜单栏的链环图标就是 khLink：实心表示已连上中转，空心表示没连上，带加号表示还没设置好。点开菜单可以：

- 看连接状态、电脑名、连接器和菜单程序的版本；
- 看桌面控制是否已授权，没授权时点一下就去授权；
- **立即检查更新**、开关 **自动更新**；
- **打开日志文件夹**（连接器日志在 `~/Library/Application Support/FengzhuAgentBridge/logs`，安装与更新日志在 `~/Library/Application Support/khLink/connector/logs`）；
- 重新打开设置向导、重新启动后台服务、打开使用说明；
- **退出菜单栏图标**：只关图标，后台服务照常运行，手机照常能连；下次登录 Mac 时图标自动出现，或在「应用程序」里再打开 khLink；
- **卸载 khLink**：停掉后台服务，删除连接器、运行环境、开机启动项，把 khLink 移到废纸篓。勾选「同时删除账号数据」会连这台 Mac 的登录信息（和钥匙串里的密钥）一起删，下次要重新登录。

## 组成

| 部分 | Windows | macOS |
| --- | --- | --- |
| 图形界面 | 桌面控制台（托盘） | `khLink.app` 菜单栏小程序 |
| 账号登录、共享密钥交接 | 桌面控制台 | 设置向导 → `khlink-macos.sh login` → `src/account-login.js` |
| 配置与本地密文 | DPAPI | AES-256-GCM，主密钥在登录钥匙串（`src/mac-secret-store.js`，服务名 `khLink`） |
| 配置目录 | `%APPDATA%\FengzhuAgentBridge` | `~/Library/Application Support/FengzhuAgentBridge` |
| 程序目录 | `%LOCALAPPDATA%\khLink\connector` | `~/Library/Application Support/khLink/connector/app`，Node 在 `…/khLink/runtime/node` |
| 常驻方式 | 计划任务 | LaunchAgent `com.khlink.connector`（登录 Mac 后运行，退出 20 秒后重启） |
| 桌面控制助手 | 桌面适配器（UI Automation） | `khLink.app` 自己（LaunchAgent `com.khlink.helper` 以 `--socket` 运行，`AXUIElement`） |
| 菜单栏图标开机启动 | — | LaunchAgent `com.khlink.tray`（只写文件，登录时生效） |
| 自动更新 | 桌面控制台（`connector_update.rs`） | LaunchAgent `com.khlink.update` 每 6 小时运行 `khlink-macos.sh update --auto`，连接器和菜单程序都更新 |

菜单程序做的每一步都调用连接器自带的 `scripts/khlink-macos.sh`（安装后在 `~/Library/Application Support/khLink/connector/khlink-macos.sh`），命令行用户用的也是它。

## 签名与自动更新

- `khLink.app` 用一张**固定的自签名代码签名证书**（“khLink Code Signing”，只在构建用的 Mac 上）签名，指定要求（designated requirement）是 `identifier "vip.fengzhu.khlink" and certificate root = H"a4ab627d…"`。macOS 的辅助功能授权记的就是这条要求，所以**用同一张证书签名的新版本替换旧版本后，授权继续有效**，不用重新勾选（2026-11-26 在 测试 Mac 上实测，见测试记录）。
- 自签名证书不被 Gatekeeper 信任，所以第一次打开要像上面那样放行一次；应用内下载的更新不带“从网上下载”标记，不会再被拦。
- 更新清单新增两项（同一份 Ed25519 签名清单，GitHub、jsDelivr、khLink 服务器三处）：
  - `macApp`：只有 `khLink.app` 的 zip（约 1 MB），自动更新用；
  - `macInstaller`：第一次安装用的 dmg（约 90 MB，内含连接器、依赖和两种处理器的 Node），下载页用。
- 自动更新流程：`update` 先按原来的方式更新连接器（`windowsConnector` 包，supervisor 只换连接器进程），再检查 `macApp`：`update-stage --mac-app` 下载、核对 SHA-256、解压，确认新包的 bundle id、版本、签名有效，并且**指定要求和已安装的一致**（不一致直接拒绝，避免装上后丢授权）。然后停桌面控制助手、关菜单栏图标、换应用、重启助手；助手 15 秒内要响应，原来已授权的必须仍是已授权，否则放回旧应用。成功后日志写“菜单程序已更新到 x，辅助功能授权保持有效”。
- 电脑上有任务在运行或消息在发送时，连接器暂不更新，等下一次检查（菜单程序的更新不影响任务）。
- 构建：`ops/build-mac-release.sh` 在 测试 Mac 上编译通用二进制（arm64 + x86_64）、打包、签名，把 `khLink-mac-<版本>.dmg` 和 `khLink-mac-<版本>-app.zip` 拷回 `releases/`；`ops/publish-release.sh --mac` 发布。版本号在 `fengzhu-connect/macos-adapter/VERSION`。


## 智能体

- **Codex**：装了 Codex 桌面 App（`ChatGPT.app`）时优先用它自带的 Codex（`Contents/Resources/codex-cli`），和桌面 App 支持的模型一致；否则用 PATH 里的 `codex`。登录由 Codex 自己管理。
- **Claude Code**：用官方 `claude` 命令行，登录要用户在 Mac 终端里运行 `claude` 自己完成。khLink 不读取凭据。
- **Hermes**：用 `~/.local/bin/hermes`。Hermes 没在运行时也能读出会话列表。
- **DSH（DeepSeek Harness）**：装好并登录 `DeepSeek Harness.app` 即可，新建任务和继续对话都已实测。
- **反重力后台**：打开菜单栏的 khLink，进入「应用运行方式 → 反重力」。缺少 CLI 时可点「安装官方 CLI」，版本过低时会显示最低要求和升级入口。装好后点「连接 Google」，在官方流程里登录，回到 khLink 显示「Google 已连接」后选择「后台」。若发送时登录已失效，可从失败消息打开反重力设置，登录后回到原会话重试。
- **Pi（PI WEB）**：在 `~/Apps/pi-web` 里 `npm install @jmfederico/pi-web`，再运行 `npx pi-web install` 装成后台服务（地址 `http://127.0.0.1:8504`），在网页里配好模型。PI WEB 没在运行时，连接器会用 `pi-web start` 拉起它。装在别处时设置环境变量 `KH_LINK_PI_WEB_HOME`。
- 后台服务的 PATH 自动包含 `~/.local/bin`、`~/.claude/local`、`~/.local/npm/bin`、`~/.npm-global/bin`、`/opt/homebrew/bin`、`/usr/local/bin`。智能体装在别处时，装好后在菜单里点「重新启动后台服务」。

## 桌面 App 遥控

- **反重力（Antigravity）**：授权辅助功能后可用，由 khLink 应用操作反重力窗口。支持新建任务（可选项目、模型、思考强度和权限）、在已有对话里发送消息和图片、排队、立即发送、取消待发送、停止、切换模型和权限、置顶和取消置顶、改名、回答反重力的提问、读取剩余额度（反重力 2.35 实测，见 Mac 0.3.0、Mac 0.3.1 和 Mac 0.3.2 测试记录）。额度每 15 分钟在电脑空闲时自动刷新一次。置顶后的拖动排序暂不支持。
- **Codex 桌面 App**（`ChatGPT.app`）：授权辅助功能后，手机发到桌面 App 里任务的消息经过它的窗口发出；运行中发的消息先排队，这一轮结束后自动发出；也可以引导和停止。桌面 App 打开着别的任务时会切过去。khLink 按任务编号（`codex://threads/<id>`）打开任务，侧栏里没列出的旧任务、几个同名的任务（比如都叫「你好」）都能打开正确的那个（Mac 应用 0.3.3 起）。不想让 khLink 操作这个窗口，可以给后台服务设置环境变量 `KHLINK_MAC_CODEX_DESKTOP=0`，这时由 khLink 自己的 Codex 处理，在桌面 App 里开始的一轮要在 Mac 上停止。
- **锁屏提醒与保持唤醒**：不需要辅助功能权限。
- **Claude Desktop：暂不支持遥控**。手机上照样能用 Mac 上的 Claude Code 命令行。

## 已知边界

- 只在 macOS 26.3（Apple 芯片）上实测过；Intel 只用 Rosetta 模拟测过（x64 Node 和 x86_64 助手都能用）。
- 应用没有 Apple 公证，第一次打开要到「系统设置 → 隐私与安全性」点「仍要打开」。2026-11-27 模拟浏览器下载实测过拦截提示和「隐私与安全性」里的放行入口，和上面写的一致；最后输入密码放行那一步没有点。
- Mac 必须有用户登录着；只开机、停在登录界面时后台服务不运行（钥匙串要在登录会话里才能解锁）。
- 通过 SSH 远程登录时，回调地址是 Mac 本机的 `127.0.0.1:<随机端口>`；在别的电脑浏览器上授权需要先转发这个端口：`ssh -L <端口>:127.0.0.1:<端口> <mac>`。

## 命令行安装（不用菜单栏应用）

要 Node.js 22 或更新版本。连接器发布包 `fengzhu-connect-<版本>.tgz`（Release 里的 `khLink-connector-<版本>.tgz`）里带了脚本：

```bash
mkdir -p /tmp/khlink && tar xzf khLink-connector-<版本>.tgz -C /tmp/khlink
bash /tmp/khlink/package/scripts/khlink-macos.sh install
bash /tmp/khlink/package/scripts/khlink-macos.sh login
bash /tmp/khlink/package/scripts/khlink-macos.sh start
```

装好以后脚本在 `~/Library/Application Support/khLink/connector/khlink-macos.sh`，还有 `status`、`accessibility`、`update`、`autoupdate on|off`、`stop`、`uninstall [--purge]`。

- 钥匙串在纯 SSH 会话里是锁着的，所以脚本通过 LaunchAgent 在 Mac 的图形会话里运行 `login` 和连接器，从 SSH 执行也可以。
- 命令行安装时，如果有 `swiftc`（Xcode Command Line Tools），会把 `macos-adapter/` 编译成 `~/Library/Application Support/khLink/khLinkHelper.app` 做桌面控制助手；之后再装 khLink 应用，会自动改用应用、删掉这个旧助手（辅助功能要对 khLink 重新授权一次）。
- 命令行安装的 Mac 打开 khLink 应用后会自动接管：用应用带的连接器（较新时）和 Node，换成应用做桌面控制助手，登录信息保留。
