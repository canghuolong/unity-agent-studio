# Unity Agent 工作台

**v1.4.1 · Windows · Codex 插件**

在自己的电脑上连接 Unity 项目，把任务交给主控、策划、程序、美术、测试或审查 Agent。可以单独分配任务，也可以由主控组织只读协作。每位成员使用自己的 Codex 登录和本地工作目录。

## 把这句话发给 Codex

> 请按 https://github.com/canghuolong/unity-agent-studio 的 INSTALL.md 安装 Unity Agent 工作台。先检查本机环境和插件来源，保留已有配置。安装完成后验证插件已启用，并告诉我怎样打开。不要改动 Unity 项目。

需要能操作本机终端的 Codex。首次使用请先准备 Windows、Node.js 24、Git 和已登录的 Codex CLI。私有仓库还需要相应的 GitHub 读取权限。

## 手动安装

在 PowerShell 中执行以下命令。

```powershell
codex plugin marketplace add canghuolong/unity-agent-studio
codex plugin add unity-agent-studio@unity-workbench-local
codex plugin list --marketplace unity-workbench-local
```

打开一个新的 Codex 本地对话，输入 **打开 Unity Agent 工作台**。如果插件尚未载入，重新打开桌面客户端。使用 ZIP 时，请完整解压并保留整个目录，双击 `安装插件.cmd`。也可以用 `打开工作台.cmd` 直接打开本机页面。

[安装、更新和排错](INSTALL.md) · [角色、知识库和权限](docs/guide.md)

![团队总览，早期版本的演示项目](docs/overview.png)

## 先试一个只读任务

1. 在「项目管理」选择「添加项目」，选中包含 `Assets` 和 `ProjectSettings` 的目录。只读分析本地文件时可以先不启动 Unity 编辑器。
2. 选择「美术 Agent」，确认显示「只读」。如果团队已有知识库，可发送下面的任务。

   > 只使用本次自动带入的项目知识库，按条目列出标题、条目 ID、每处引用的 entryId、文件和章节。缺失的内容单独标出。不要调用工具或修改文件。

3. 在「项目知识库 → 预览引用」核对 ID。没有项目时，可以先在「团队总览」使用「预览工作流程」查看示例。

## 团队共享什么

| 内容 | 使用方式 |
| --- | --- |
| 工作台程序 | 每人从同一个 GitHub 仓库安装，分别在本机运行。 |
| 项目规范、知识库和 Markdown | 在团队自己的项目仓库同步 `.unity-agent/knowledge.json` 与被引用的文档，保留相对路径。有独立的 `Unity/` 子目录时，以工作台显示的索引位置为准。 |
| 角色配置、任务记录、账号与额度 | 每人独立管理。团队协作会发起多次模型调用。 |
| 编辑器实时查询 | 按需准备 Unity CLI 和 Unity Pipeline，给指定角色开启只读查询。 |

本机页面使用一次性入口。请不要转发个人链接、凭据或工作台数据目录。发送真实任务时，任务内容和选中的上下文会提交给当前 Codex 模型，先确认项目资料可以使用。

## 开发与验证

运行时已包含前端产物，无需安装 npm 依赖。要运行离线测试，在仓库根目录执行 `node --test plugins/unity-agent-studio/tests/*.test.mjs`。要重新构建前端，进入 `app-src` 后依次运行 `npm ci` 和 `npm run build`。前端第三方许可见 [LICENSES.txt](plugins/unity-agent-studio/ui/LICENSES.txt)。
