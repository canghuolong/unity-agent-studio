# Unity Agent 工作台安装说明

适用于 Windows 上的用户和能执行本地命令的 Codex。这里的操作只安装工作台，不需要打开、修改或上传 Unity 项目。

## 一、检查环境

请使用准备运行工作台的 Windows 用户，在 PowerShell 中逐行检查。

```powershell
node --version
git --version
codex --version
codex login status
codex plugin marketplace add --help
codex plugin add --help
codex plugin marketplace list
codex plugin list --marketplace unity-workbench-local --json
```

- 已验证的组合为 Node.js 24、Git for Windows 和 Codex CLI 0.179.0。请使用支持上面两条插件命令的 CLI。缺少依赖时，按 [Node.js](https://nodejs.org/en/download)、[Git](https://git-scm.com/downloads/win) 和 [Codex CLI](https://developers.openai.com/codex/cli) 的官方说明准备环境。
- 未登录时由本人运行 `codex login` 完成登录。不要把令牌或个人配置文件发送给其他人。
- 新电脑上没有该插件源属于正常情况。已配置同名源时，请核对路径或 Git 地址。若来自其他仓库或本地目录，先保留原配置并告知用户，避免误删或切换来源。已从目标来源安装且已启用时，跳到第三步。

## 二、选择一种安装方式

### 从 GitHub 安装

确认来源为 [canghuolong/unity-agent-studio](https://github.com/canghuolong/unity-agent-studio)。已有同一 Git 来源时可跳过第一条命令。请逐条执行，出现错误就先处理该步。

```powershell
codex plugin marketplace add canghuolong/unity-agent-studio
codex plugin add unity-agent-studio@unity-workbench-local
```

第一条命令把仓库登记为插件源，第二条安装工作台。若仓库为私有，请先确认当前用户有读取权限。安装不需要将 GitHub 仓库或 Unity 项目共享给其他人。

### 从 ZIP 安装

将压缩包完整解压到长期保留的目录，确认 `.agents/plugins/marketplace.json` 和 `plugins/unity-agent-studio/plugin.json` 同时存在。双击 `安装插件.cmd`，或在解压后的根目录中执行以下命令。

```powershell
codex plugin marketplace add "$PWD"
codex plugin add unity-agent-studio@unity-workbench-local
```

本地来源依赖解压目录。直接试用时可双击 `打开工作台.cmd`，无需注册插件源。不要直接双击前端 HTML。

## 三、验证安装

```powershell
codex plugin list --marketplace unity-workbench-local --json
```

找到 `unity-agent-studio@unity-workbench-local`，检查 `installed` 和 `enabled` 均为 `true`，并核对来源和版本。当前版本为 1.4.1。向用户报告真实检查结果。不要为测试自动发起付费任务。

在新的 Codex 本地对话中输入 **打开 Unity Agent 工作台**。若没有面板，可输入 **用浏览器打开 Unity Agent 工作台**。已经打开的旧对话可能需要重新打开桌面客户端。工作台首页可用「预览工作流程」检查界面。首次使用无需额外复制数据库、账号信息、项目配置或 Unity 包。

## 更新和常见问题

- **GitHub 来源更新**　先保存草稿并等任务结束。确认是上述 Git 来源后，执行 `codex plugin marketplace upgrade unity-workbench-local`，再执行 `codex plugin add unity-agent-studio@unity-workbench-local` 并重新核对版本。
- **后台版本不一致**　关闭旧工作台页面，等后台空闲退出，再从新对话打开。空闲退出可能需要约一小时。
- **找不到项目**　手动选择含 `Assets` 和 `ProjectSettings` 的项目根目录。实时编辑器查询另需 Unity CLI 与 Unity Pipeline。
- **同事看不到资料**　核对团队项目中的知识库索引和 Markdown 文档是否都已同步。不要复制别人的 `studio.sqlite`。
- **卸载**　本人决定卸载时，可执行 `codex plugin remove unity-agent-studio@unity-workbench-local`。确认没有其他插件依赖该来源后，才考虑执行 `codex plugin marketplace remove unity-workbench-local`。

更多说明见 [Codex 插件源文档](https://developers.openai.com/plugins/build/plugins) 和[工作台使用指南](docs/guide.md)。
