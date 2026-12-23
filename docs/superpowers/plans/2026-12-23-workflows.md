# v2.0.0 任务图、自定义 Agent 与工作流模板 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**　在项目内创建可单独工作的 Agent，复用模板和查看派发依赖与执行状态。

**Architecture**　复用现有模型、技能与权限配置，新增可持久化的项目角色。模板只保存步骤和依赖，套用后重新审核。图和清单共享同一数据。

**Tech Stack**　Node.js 24、SQLite、React 19、esbuild、node:test。

**Spec**　[工作台开发需求](../../roadmap.md)

## Global Constraints

- 基线为 `352b618`，Windows 和 macOS 共用插件，保留正式版与项目历史。
- 插件路径以 `plugins/unity-agent-studio/` 为根，前端文件以仓库为根。
- 在隔离目录测试，不修改真实游戏工程，不实际派发用户任务。Git 提交另行列清单确认。

## Review Focus

- 拒绝循环和悬空依赖。
- 套用旧模板不得恢复授权。
- 项目间禁止访问对方角色和模板。
- 归档后保留旧任务可读。
- 空图、长标题和窄屏可用。

---

### Task 1 · 项目 Agent 生命周期

**文件**　`lib/custom-agents.mjs`、`lib/profiles.mjs`、`lib/studio.mjs`、`app-src/app.jsx`、`app-src/custom-agents.jsx`，测试在 `tests/custom-agents.test.mjs`。

**接口**　`agent.create, agent.archive, agent.save 和 start，均以当前项目为作用域`。

- [ ] 先编写失败用例。验证独立配置、重新打开仍有效、跨项目隔离、历史记录安全。
- [ ] 执行 `node --test plugins/unity-agent-studio/tests/custom-agents.test.mjs`，确认失败与缺少的功能一致。
- [ ] 实现上述接口，逐项覆盖本阶段的风险，沿用已有的项目、角色权限和版本检查。
- [ ] 重跑该测试，预期无失败。涉及前端时执行 `npm --prefix app-src run build`，在独立的浏览器上下文核对操作结果。

### Task 2 · 依赖图和模板

**文件**　`lib/workflows.mjs`、`lib/dispatch.mjs`、`app-src/workflows.jsx`、`app-src/workflows.css`、`app-src/dispatch.jsx`，测试在 `tests/workflows.test.mjs`。

**接口**　`workflow.list, workflow.save, workflow.apply, workflow.delete → 当前项目模板或待审核计划`。

- [ ] 先编写失败用例。验证循环和跨项目引用被拒，图随编辑和运行状态刷新，套用只生成待审核清单。
- [ ] 执行 `node --test plugins/unity-agent-studio/tests/workflows.test.mjs`，确认失败与缺少的功能一致。
- [ ] 实现上述接口，逐项覆盖本阶段的风险，沿用已有的项目、角色权限和版本检查。
- [ ] 重跑该测试，预期无失败。涉及前端时执行 `npm --prefix app-src run build`，在独立的浏览器上下文核对操作结果。

### 阶段验收

- [ ] 执行 `node scripts/test.mjs`，确认全量测试无失败，报告平台跳过项，记录版本快照。
- [ ] 同步用户指南并整理改动文件，等待后续明确的提交授权。
