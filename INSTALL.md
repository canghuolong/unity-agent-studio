# Unity Agent 工作台安装与升级

本页用于安装已发布的版本。开发版验证时使用独立数据目录和开发入口，或运行 `node scripts/verify-install.mjs` 做隔离安装测试。请勿用下方安装命令覆盖现用插件来测试未发布改动。

适用于 Windows 和 macOS（Apple Silicon、Intel）。两个系统共用 `scripts/install.mjs`。请在目标用户的本地终端操作，不要在 Unity 项目内安装、复制他人配置或提交测试任务。

## 给 AI 的统一安装流程

1. 识别当前系统和 CPU 架构。使用与 Codex 桌面客户端相同的用户和 `CODEX_HOME`。确认本机有 Node.js 24、Git 和支持插件管理的 Codex CLI。缺少依赖时按下文处理。
2. 从 [canghuolong/unity-agent-studio](https://github.com/canghuolong/unity-agent-studio) 获取最新版。在 Unity 项目外创建独立的临时工作目录，在里面执行以下命令。不要覆盖已有仓库、切换用户分支或执行远程管道脚本。
3. 逐条检查退出码和 JSON。遇到同名异源、用户停用或更新的已安装版本时保留原配置，向用户说明具体原因。已有任务及未保存草稿请先处理完。

```shell
git clone --depth 1 https://github.com/canghuolong/unity-agent-studio.git
cd unity-agent-studio
node scripts/install.mjs --github --check --json
node scripts/install.mjs --github --json
```

4. 核对 `pluginId` 为 `unity-agent-studio@unity-workbench-local`，`installed` 和 `enabled` 都为 `true`，`version` 与 `target` 一致，并与所选发布来源的 `plugins/unity-agent-studio/plugin.json` 版本相符。结果还包括平台、架构、Node 版本、Codex 版本、登录状态和 Unity CLI 检测结果。报告实际操作、版本和仍缺的条件。
5. 用户要求打开时，在新对话使用 **打开 Unity Agent 工作台**。需要立即使用浏览器时，从同版本的仓库根目录运行下面的命令。保持仓库目录可用，直到该次后台服务退出。

```shell
node --disable-warning=ExperimentalWarning plugins/unity-agent-studio/server.mjs --open
```

工作台仅在本机回环地址提供服务。请勿公开启动链接、登录信息、环境变量或个人目录。安装验证无需调用模型。未登录时，可先安装，发送真实任务前由本人运行 `codex login`。

## 诊断环境

两种系统均可在终端逐行运行。

```shell
node --version
git --version
codex --version
codex login status
codex plugin marketplace list --json
codex plugin list --marketplace unity-workbench-local --json
```

采用 [Node.js](https://nodejs.org/en/download)、[Git](https://git-scm.com/downloads) 和 [Codex CLI](https://developers.openai.com/codex/cli) 的官方安装方式。安装器使用 [Codex 插件源命令](https://developers.openai.com/plugins/build/plugins)，验证基线为 Node.js 24 和 Codex CLI 0.179.0。旧版 CLI 缺少 `plugin` 或 `marketplace` 命令时先升级。安装系统软件或修改全局配置前先确认用户授权。

- **Windows**　可用 PowerShell 或命令提示符。请确保 `node` 和 Git 在 PATH 中。工作台可识别桌面版 Codex 的 CLI、PATH 中的可执行文件及 npm 全局包里的原生程序。
- **macOS**　可用终端或 Finder。启动脚本检查 PATH、`/opt/homebrew/bin`、`/usr/local/bin` 和两处 Homebrew 的 `node@24`。使用版本管理器时，先在能运行 Node.js 24 的终端启动。Codex 插件本身也需要能找到 `node`，环境变更后请重启客户端。
- **Unity**　只读分析本地项目文件无需运行编辑器。实时查询需要 [Unity CLI](https://docs.unity.com/en-us/unity-cli/use-unity-cli) 和对应项目启用的 [Unity Pipeline 包](https://docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package)。安装器不会修改 Unity、Packages 或项目设置。检测到 CLI 仅表示找到了可执行文件，编辑器连接请在「项目管理」里核对。

| 检查位置 | Windows | macOS |
| --- | --- | --- |
| Unity CLI | `%LOCALAPPDATA%\Unity\bin\unity.exe` | `~/.unity/bin/unity`、`/opt/homebrew/bin/unity`、`/usr/local/bin/unity`，也兼容 `~/.local/bin/unity` |
| 默认本机数据目录 | `%LOCALAPPDATA%\UnityAgentStudio` | `~/.local/share/UnityAgentStudio` |
| Unity 项目示例 | `D:\Games\MyGame` | `~/Games/MyGame` |

自定义 Unity CLI 时，让启动工作台的进程继承 `UNITY_CLI_HOME`，其值为包含 `bin` 的安装根目录绝对路径。指定后只检查该目录下的程序。请勿指向 Unity Editor。数据目录可由 `UNITY_STUDIO_DATA_DIR` 指定，升级时沿用原值。

## GitHub 来源、ZIP 和升级

- **GitHub**　`--github` 使用官方仓库的默认分支。`--check` 只检查，不注册来源。安装结果 `installed` 表示首次安装，`updated` 表示升级，`current` 表示已是目标版本。下一次升级仍从最新的仓库副本执行相同命令。
- **本地 ZIP**　完整解压至长期保留的目录，确保 `.agents/plugins/marketplace.json` 和 `plugins/unity-agent-studio/plugin.json` 存在。Windows 双击 `安装插件.cmd`，macOS 双击 `安装插件.command`，或在解压目录中运行 `node scripts/install.mjs`。更新时先保存旧副本，在同一个来源路径放置新版文件并再次运行安装器。
- **直接打开**　Windows 双击 `打开工作台.cmd`，macOS 双击 `打开工作台.command`。macOS 解压工具若丢失执行权限，核对来源后在解压目录执行 `chmod +x ./安装插件.command ./打开工作台.command`。也可在终端使用上述 Node 命令。无需关闭系统安全保护。
- **来源冲突**　查看上述两个列表，确认同名源的地址、已安装插件和启用状态。若旧源指向本地目录，优先沿用原路径。仅在用户确认切换且没有其他插件依赖旧源时，记录旧地址与版本，备份本机数据，再执行 `codex plugin marketplace remove unity-workbench-local` 并从目标来源安装。失败时可重新登记原路径并安装旧版。不要删除项目资料或数据库。
- **版本不一致**　保存草稿并等待任务结束，关闭旧版页面，待服务空闲约一小时退出后重开。若 Codex 仍使用旧插件，重启桌面客户端并新建本地对话。
- **数据和团队**　同一用户升级沿用原有数据库、角色、历史和项目列表。团队共享项目内的 `.unity-agent/knowledge.json` 与被引用的 Markdown，保留文件名大小写和相对路径。请勿共享个人 `studio.sqlite`。
- **卸载**　由本人执行 `codex plugin remove unity-agent-studio@unity-workbench-local`。确认来源不再被使用后才考虑移除插件源。

详见[工作台使用指南](docs/guide.md)。
