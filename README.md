# Unity Agent 工作台

**v2.1.0 · Windows 和 macOS（Apple Silicon、Intel）· Codex 插件**

在自己的电脑上连接 Unity 项目，把任务交给主控、策划、程序、美术、音效、测试或审查 Agent。可以单独分配任务，也可以让主控拆解需求，审核清单后一键派发给各角色，最后由主控汇总验收建议。每位成员使用自己的 Codex 登录和本地工作目录。

## 试用 v2.1

- **项目记忆**　从通过验收的项目任务提炼经验。支持查找、编辑、停用和忘记。带入任务和自动提名分别开启，正式知识仍由用户批准。详见[项目记忆和知识提炼](docs/guide.md#项目记忆和知识提炼)。
- **项目 Agent 与工作流**　为项目增设专门角色，复用模板，查看任务依赖图。套用模板只创建待审核清单。详见[项目 Agent 与工作流模板](docs/guide.md#项目-agent-与工作流模板)。
- **Unity 验证**　在任务验收里主动运行 Game 视图截图、EditMode 或 PlayMode 测试。会执行项目代码，请先保存可信工程。详见[编辑器验证](docs/guide.md#从任务验收验证-unity)。
- **定向返工**　保留满意的成员交付，指定修改和复验任务，按轮次比较特效与音效。详见[定向返工和交付版本](docs/guide.md#定向返工和交付版本)。

- **主控任务派发**　在总览或主控对话选择「主控任务派发 → 生成派发清单」。核对角色、任务、验收标准、前置依赖和本次权限后，点击「一键派发」。独立任务最多 3 个并行，主控和直接依赖的角色可核对交付全文、附件和测试依据。完成后由你确认验收，也可补充验证材料并单独「重新汇总」。详见[主控任务派发](docs/guide.md#主控任务派发)。

- **多轮对话**　内置和自定义角色都能在原任务中提问和接收补充。任务结束后可选择「继续对话」或「新对话」。从任务记录打开任一轮即可接着做，旧交付与验收分别保留。详见[多轮对话](docs/guide.md#多轮对话)。
- **项目知识**　在「知识与验收」为本次任务选择知识。Agent 提出的候选先留在本机，在「项目知识库 → 待审核」核对来源、证据和适用角色后再批准。
- **任务验收**　可直接在验收页[预览特效、试听 WAV 或联播对比](docs/guide.md#在验收页预览特效和音效)。逐项核对标准，附上截图或 Unity 测试报告，导出 Markdown。美术任务可附图请审查 Agent 独立复核。最终由你确认。
- **角色权限**　内置和自定义角色都能单独选择独立目录、只读项目、可申请写入或完全权限。在「Agent 管理 → 权限」保存，完全权限单人任务发送即执行，可读写工作目录外的文件和访问网络。每个项目首次使用时显示一次提醒，可随时选择「仅本次只读」。详见[项目和权限](docs/guide.md#项目和权限)。
- **并行任务**　在「团队总览」或角色输入框上方打开「完全权限并行」，最多 3 个不同角色可以同时执行完全权限或只读任务。可能修改同一文件时，工作台会显示提醒，任务继续执行。开关默认关闭，按项目保存在本机。详见[完全权限并行](docs/guide.md#完全权限并行)。
- **游戏音效**　「音效 Agent」可本机试听、调参和下载 WAV，也可发送自然语言需求，由 Codex 调用本机合成器。团队任务可选「含音效」。

详见[使用指南](docs/guide.md)。本地开发验证请用隔离的开发入口。下方安装流程获取 GitHub 已发布版本，未推送的开发改动仅在本地源码中可用。

## 把这句话发给能操作本机终端的 AI

> 请从 https://github.com/canghuolong/unity-agent-studio 按 INSTALL.md 在本机安装或升级 Unity Agent 工作台。自动识别 Windows 或 macOS，核对插件来源并保留现有配置，验证版本和启用状态后打开工作台。不要改动 Unity 项目或发起模型任务。

两种系统共用同一个安装器。请准备 Node.js 24、Git 和支持插件命令的 Codex CLI。登录后才能发送真实任务。连接本地项目、使用知识库和查看历史记录都可以在编辑器关闭时进行。

## 自己动手安装

在 Unity 项目外的空闲目录打开 PowerShell 或终端，逐行运行。已有仓库时，请用最新版本的安装器。来源不一致时先核对旧配置。

```shell
git clone --depth 1 https://github.com/canghuolong/unity-agent-studio.git
cd unity-agent-studio
node scripts/install.mjs --github --check
node scripts/install.mjs --github
```

新建一个 Codex 本地对话，输入 **打开 Unity Agent 工作台**。也可以直接使用下面的启动脚本。

| 系统 | 从本地 ZIP 安装 | 直接打开工作台 |
| --- | --- | --- |
| Windows | `安装插件.cmd` | `打开工作台.cmd` |
| macOS | `安装插件.command` | `打开工作台.command` |

本地安装请完整解压并长期保留目录。GitHub 安装和本地 ZIP 任选一种，后续更新沿用同一来源。直接打开时无需注册插件。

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
| 自定义 Agent、模板和项目记忆 | 按当前工作台和项目分开保存。审核后写进项目知识库的经验可通过项目仓库共享。 |
| 编辑器实时查询 | 按需准备 Unity CLI 和 Unity Pipeline，给指定角色开启只读查询。 |

本机页面使用一次性入口。请不要转发个人链接、凭据或工作台数据目录。发送真实任务时，任务内容和选中的上下文会提交给当前 Codex 模型，先确认项目资料可以使用。

## 开发与验证

前端已随工作台发布，日常使用无需安装前端依赖。维护者在仓库根目录使用新版 Node.js 24 运行以下命令。

- `node scripts/test.mjs` 运行离线测试，覆盖知识审核、Markdown 归属、任务验收、音效合成、角色、权限、跨平台路径与安装器。
- `node --test --test-concurrency=1 "scripts/test-*.mjs"` 运行可选浏览器回归，覆盖验收预览、定向返工、编辑器操作、自定义角色、工作流和记忆。使用已构建的页面、临时数据和模拟角色回复。需本机 Chrome，并能从 `app-src` 或 `STUDIO_BUILD_MODULES` 指定的依赖目录加载 `playwright-core`。也可用 `STUDIO_CHROME_PATH` 指定浏览器可执行文件。
- `node scripts/verify-install.mjs` 使用临时配置目录，实际安装并检查原生启动脚本、MCP 和本机页面。需要 Codex CLI，测试无需登录。
- `node scripts/verify-install.mjs --github` 检查 GitHub 已发布版本。请在与公开默认分支对应的源码上运行。

在 GitHub Actions 的 [Verify Unity Agent Studio](https://github.com/canghuolong/unity-agent-studio/actions/workflows/platforms.yml) 页面可手动运行 Windows x64、macOS ARM64 和 macOS x64 验证。编辑器接口采用模拟数据，实际连接 Unity 编辑器需要另测。

重新构建前端时，在 `app-src` 目录依次运行 `npm ci` 和 `npm run build`。前端第三方许可见 [LICENSES.txt](plugins/unity-agent-studio/ui/LICENSES.txt)。
