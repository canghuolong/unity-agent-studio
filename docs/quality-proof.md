# Unity 6 用例复验

第一阶段提供可选的用例记录和只读核对接口。第二阶段在[开发验收](guide.md)增加本地诊断。第三阶段支持确认后补跑已有用例。第四阶段支持在单独确认后复现已有断言、定向修改脚本并在新版复测。第五阶段支持先为缺失的用例补写测试，复现后再修复。普通验证仍由 `assessTests()` 按模式和筛选范围判断。所有流程保留人工验收，Unity 运行项目代码可能产生副作用。

## 实测记录

在独立临时工程验证了 Windows、Unity 6000.3.27f1、Unity CLI 1.4.0、Unity Pipeline 1.2.0 和 Unity Test Framework 1.6.0 的组合。以下为脱敏样本，省略了机器路径、进程号、完整运行编号和调用栈。

| PlayMode 筛选 `Tea.Entry` | 原版 | 仅修改计数实现后 |
| --- | --- | --- |
| `Tea.Entry.DoubleClick(1)` | 通过 | 通过 |
| `Tea.Entry.DoubleClick(2)` | 第 7 行期望 1，实际 2 | 通过 |
| 用例复验 | `reproduced` | `verified` |
| 人工验收 | 待处理 | 待处理 |

两轮运行编号、开发版本指纹均不同，测试文件 SHA-256 一致。重新打开工作台数据后仍得到相同结论。再将目标程序集故意改成不存在的名称，PlayMode 仍有两项通过，但用例证据提示无法确认程序集。EditMode 另测了 `Tea.Edit.TestName("a,b",7)`，参数里的引号、逗号均保留。

- `test list --mode playmode` 返回 `FullName`、`Assembly` 和 `Mode`。在测试前后都按同一个主编辑器、同一模式查清单。不同程序集里出现相同全名时，状态明细无法区分它们。
- `test run --mode playmode --async-tests true --filter Tea.Entry` 返回 `operation.id`。EditMode 使用命令参数 `editor`。筛选和模式来自发起命令，完成结果未回显这两个字段。若回显与请求冲突，沿用原有拒收逻辑。
- `test status --id <运行编号>` 默认返回完整明细。失败时 CLI 退出码为 6，仍有 `id`、`summary` 和 `results`。每行含 `fullName`、`status`、`message`、`stackTrace`，没有程序集。此次两条明细均未截断。另测 Pipeline 1.0.0 时，异步启动没有返回运行编号，状态命令也不支持 `--id`，工作台拒收该轮结果。

## 接入方式

在原有 `editor.verify` 请求中可选地传入同一份 `target`。外层的 `mode` 与 `filter` 要与目标一致。筛选按测试全名的子串匹配，忽略大小写。识别目标用例时，全名和参数逐字核对。沿用现有确认、任务版本和项目检查。工作台在运行前后读取测试文件指纹，拒绝客户端提交结论或指纹。

```js
const target = {
  mode: 'playmode', filter: 'Tea.Entry',
  assembly: 'Tea.Tests', fullName: 'Tea.Entry.DoubleClick(2)',
  testPath: 'Assets/Tests/Entry.cs', line: 7, expected: '1'
}

// 两次验证都通过已有 editor.result 查询到 done 后，只读核对已存的任务。
await dispatch('editor.correction', {path, id: beforeId, target})
await dispatch('editor.correction', {path, id: afterId, beforeId, target})
```

每次验证仍保存一份原格式 NUnit XML 摘要，最多含六条异常。工作台在裁剪前单独提取目标结果，保存在附件的本地编辑器元数据中。新增字段只记录目标、文件指纹、状态和断言匹配结果，或无法核对的原因。重新导入 XML、模型自述或没有目标记录的旧报告均无法补出这份证据。

只读接口从同一项目加载任务。原版使用当时绑定的版本，复测使用有实际变更的当前版本，并复查测试文件。两版约定的必测范围和原版尚未消除的额外失败范围都要在复现后重跑。目标用例的模式、筛选、用例身份、测试内容、断言位置和预期必须一致。其他必测项可以增加。

| `assessCorrectionProof` 返回的 `status` | 含义 |
| --- | --- |
| `reproduced` | 原版目标断言失败，尚未提供复测记录 |
| `not_reproduced` | 原版目标用例明确通过 |
| `unverified` | 证据不完整、冲突、过期或无法确定是同一用例 |
| `failed` | 可归属的复测或其他必测范围仍有失败 |
| `verified` | 原版已复现，新版同一用例及全部必测范围通过 |

首版仅识别完整的 NUnit 单行 `Expected` 与 `But was` 对照，允许一行自定义断言消息。`expected` 填写 `Expected: ` 后的原值。首个栈帧须匹配目标方法、项目内的 `Assets/*.cs` 文件和行号。跳过、不确定、缺失或重复的用例、截断、不支持的断言格式以及无法确认的堆栈均不能证明修复。

离线回归可运行 `node --test plugins/unity-agent-studio/tests/editor-verification.test.mjs plugins/unity-agent-studio/tests/test-proof.test.mjs`。测试使用隔离数据和模拟的编辑器响应。

## 第二阶段的只读诊断

`correction.preview` 接受当前项目 `path`、任务 `id` 和 `acceptance.get` 返回的 `version`。可选的 `symptom` 是本次问题描述。仅在明确缺少对应回归用例时附加 `caseGoal`，其中 `criterionIndex` 指向原始 `assessment.goal.criteria`，从 0 开始。不能从前端指定脚本、报告、权限或执行动作。

```js
const review = await dispatch('acceptance.get', {path, id})
const plan = await dispatch('correction.preview', {
  path, id, version: review.version,
  symptom: '关闭茶肆后再次点击入口，没有打开',
  caseGoal: {fullName: 'Tea.Entry.Reopen', criterionIndex: 0}
})
```

返回的 `planId` 与 `revision` 只标识本地预览和证据版本，不代表写入授权。预览不保存纠错轮次。后端在异步检查前后核对项目、任务、验收版本、最终交付选择和实施依据。只有最新版本可以得到下一步建议。

| `action` | 判定和建议 |
| --- | --- |
| `blocked` | 项目不明、编辑器忙、配置缺失、交付过期等。按 `blockers` 的文件路径、影响和复查条件处理。仅限制写入的 Git 或 Force Text 问题不妨碍查看和补测建议。 |
| `check_scope` | 对照模式、筛选、用例名和程序集。零匹配、仅有 Explicit 用例或用例归属不明都不能据此补写测试。 |
| `retest` | 已有用例，仅补跑缺失、导入、过期或未完成的范围。已有的参数化用例优先复用。 |
| `add_test` | 需要明确输入、可核对的原条件、唯一适用的同类测试程序集和空闲的文件路径。核对实际用例、配套元数据及复现后允许修改的脚本。仅在 `addTest.ready` 为真时允许一次确认。 |
| `repair` | 从本版 Unity 实测定位到一条失败断言。复查测试和玩法源码的指纹后，给出可能的代码位置和复测范围。确认后仍须用原版复现。 |
| `manual` | 主观感受、多处失败、人工退回或无法可靠定位时，保留不确定项，由人核对。 |
| `review` | 当前必测已有通过记录，保留人工验收。 |

`findings` 记录观察，`hypotheses` 和 `questions` 分别列出推测与待核实项。`scope` 包含原必测、追加失败范围、保留的成员、拟参与角色、目标断言和拟改文件。只有已完成的主控实施任务、原范围明确允许程序成员修改一个已有的 `Assets/` 玩法脚本时，才考虑修改建议。首版定位只识别同一测试程序集目录内，由单行 `Assert.AreEqual` 直接调用脚本静态方法的简单情况。普通实测的完整明细可提供候选断言，汇总计数不能证明具体用例失败。

### 环境检查与复验

- 交叉核对清单、[依赖锁定文件](https://docs.unity3d.com/6000.0/Documentation/Manual/upm-conflicts-auto.html)和已解析包的 `package.json`。锁定数据不完整或包版本未验证时标为待核实。
- 仅读取工程内受限范围的 [Unity 测试程序集](https://docs.unity3d.com/cn/6000.0/Manual/cus-tests.html)与[程序集配置](https://docs.unity3d.com/6000.0/Documentation/Manual/assembly-definition-file-format.html)。检查平台、NUnit、被测代码的程序集名或 GUID 引用。链接、重复定义和超出扫描预算都会停止自动判断。
- 编辑器命令仅查询 `editor status`、`test status`、`test list`，绑定当前工程唯一主编辑器。Unity 6 隔离工程中，CLI 1.4、Pipeline 1.2.0、Test Framework 1.6.0 的空清单返回 JSON `null`，单条记录返回数组。两个常规 PlayMode 用例可以补测，单独的 Explicit EditMode 用例需要人工核对。模拟验收记录接入真实编辑器时，检查前后 `Assets`、`Packages`、`ProjectSettings` 的 39 个文件内容和时间戳一致，测试状态均为 `no_tests`。

离线用例在 `plugins/unity-agent-studio/tests/quality-diagnosis.test.mjs`。界面回归在 `scripts/test-correction.mjs`，覆盖建议、手填意见、定向返工和窄屏清单。

## 第三阶段的串行补测

只有 `action === 'retest'` 且 `retest.ready === true` 的诊断可确认补测。界面列出 `retest.tests` 和剩余的 `retest.available` 个附件位。容量不足、当前版本还有有效失败记录或不满足主控交付条件时，查看 `retest.reason`。缺失测试环境只列配置清单。补测授权不允许新增用例或修改代码。

| 操作 | 请求与返回 |
| --- | --- |
| `correction.approve` | 仅在用户确认后提交 `{path, id, planId, revision, confirmed: true}`。返回含 `runId` 的轮次快照。相同方案最多创建一轮。 |
| `correction.get` | 提交 `{path, id, runId}`，返回 `phase`、`active`、`current`、`tests`、`completed`、`reason` 和最新验收版本 `reviewVersion`。 |
| `correction.cancel` | 参数同查询。停止等待及后续运行，返回停止位置。若 `mayBeRunning` 为真，请在编辑器核实状态。 |
| `acceptance.get` | 通过 `correction` 找回最近一轮。活动轮次按编号查询。导出验收报告保留补测范围、结果和证据引用。 |

### 如何确认和恢复

- 预览只保存在服务进程内。确认时服务端重新读取实际任务、原始目标、交付、成员验收版本、角色权限、项目资料、Git 基线和主编辑器清单。异步核对返回后，再检查仓库和验收记录。客户端不能指定命令、增加测试、开通共享或提交结果。
- 在本机 `studio.sqlite` 的 `correction_plans` 记录方案和依据，在 `correction_runs` 保存轮次，在 `correction_events` 按序记录执行进度。每个项目至多有一轮活动补测。仅在创建轮次或保存进度时使用短事务，不持有事务等待 Unity。
- 每次只启动一个范围。重新匹配工程、主编辑器进程、版本、模式、筛选及程序集内的用例清单。校验 Unity 回传的运行编号、计数和提供的用例身份。范围报告沿用已有 NUnit 附件规则，汇总计数无法证明某个具体断言已经修复。
- `runId` 是工作台补测轮次。每个已完成范围的 `editorRunId` 是独立 Unity 运行编号，`proofRef` 指向原任务附件。保存报告与记录引用在同一事务中完成，只允许本轮附件将预期验收版本增加 1。外部改动、版本冲突及迟到结果不能沿用授权。
- `approved` 经 `verifying` 到 `awaiting_review` 表示补测通过，仍待人工验收。失败、未验证、受阻分别显示 `failed`、`unverified`、`blocked`。用户停止或切换项目显示 `cancelled`，服务重启后未完成的轮次为 `interrupted`。历史轮次不自动重启。删除任务时沿用原有的关联预览和确认，连同本地补测记录一起清理，工程文件不受影响。

### Unity 6 复验

在前述 Windows 组合下，用临时项目和模拟的初始角色交付，通过实际工作台页面连接真实编辑器。批准一次，取回首份报告后刷新页面，继续查看同一轮次。

| 顺序 | 模式与筛选 | 正常工程 | 加入一条故意失败的断言 |
| --- | --- | --- | --- |
| 1 | EditMode · `Tea.EditorEntry` | 1 项通过 | 1 项通过 |
| 2 | PlayMode · `Tea.Entry.DoubleClick` | 2 项通过 | 2 项通过，`DoubleClick(0)` 失败 |
| 3 | PlayMode · `Tea.Entry.Reopen` | 1 项通过 | 未启动 |

两轮均为零角色调用，保持待验收。新建工程首次进入播放时，Unity 更新了 `ProjectSettings` 内的文件。工程初始化后的复跑中，`Assets`、`Packages` 和 `ProjectSettings` 下 40 个文件的运行前后内容哈希全部一致，`ProjectSettings.asset` 的修改时间变化。该结果仅说明此临时工程的实际表现。运行其他项目时仍需信任其测试代码。

另一次实测在第二个范围拿到 Unity 运行编号后点击「停止补测」。刷新后首份报告仍在，重新诊断只列出两个 PlayMode 范围。再次确认后，两次新运行都使用新编号，已停止等待的编号没有进入验收附件。

故障注入测试还验证了本地存储异常。若记录附件引用失败，附件与验收版本一起回滚。若停止事件也无法保存，服务会停止执行并提示检查存储。恢复可写后重启服务，核对已保存的部分，再重新诊断。

服务端回归见 `plugins/unity-agent-studio/tests/correction-run.test.mjs` 和 `editor-verification.test.mjs`。浏览器回归见 `scripts/test-editor.mjs`。

## 第四阶段的定向纠错

看见 `repair` 时先检查 `repair.ready`。`false` 表示仅有建议，原因见 `repair.reason`。`true` 时界面列出工程、失败用例、预期和实际值、方法、脚本、读取范围及新版复测顺序。沿用 `correction.approve`，客户端只确认当前方案，不能指定替换内容、路径或命令。补测与纠错的授权相互独立。

### 从原版断言到新版交付

| 步骤 | 工作台如何核对 |
| --- | --- |
| 诊断与确认 | 仅在最新的主控实施交付中处理单个已有玩法脚本。检查普通程序写入权限、已核实的 Git 分支与提交、干净工作区及 Force Text。要求两个脚本与各自的 `.meta` 均为 Git 正常跟踪的独立文件。权限、原验收清单、知识条目、交付选择或用例清单无法保留时转人工。 |
| 原版复现 | 完整的普通 Unity 明细可提供 `candidate`。本版每次确认后都重跑原范围，取得独立的 `probe`。匹配工程、编辑器、交付指纹、模式、程序集、完整用例名、源文件、行号、原始预期与实测值。原版附件不变。未复现、实测值不一致、跳过、明细不全、超时或其他错误时停止，不创建修改任务。 |
| 新版准备 | 复现后调用 `editions.prepare()` 和 `delivery.carry()`，沿用原成员依赖与验收条件。保留项使用原任务编号，只有程序任务取得普通写入资格。主控在本地汇总，保留人工核对项。 |
| 建议与写入 | 只读 Codex 会话使用独立的临时目录，只提供方法签名、原返回表达式、失败用例名、程序集、预期和实际值。返回 `{original,replacement}`。工作台核对表达式语法、类型、文件身份和哈希，使用已核实的文件句柄写入。用 `implementation.begin()` 和 `implementation.end()` 核实改动。 |
| 新版复测 | 固定新版任务编号、程序任务编号与新验收指纹。仅允许指定脚本出现预期的未暂存修改。等待同一主编辑器完成导入、编译与重载，再按顺序运行原失败范围和全部必测。每个范围要求独立的新运行编号、完整的逐例结果和新版附件。 |
| 人工验收 | 只有 `assessDevelopment()` 原有要求和 `assessment.correction.status === 'verified'` 同时成立时才能确认。导入 XML、重新汇总或文字说明都无法补足本轮缺失的证据。交付选择发生变化后，即使选回原组合，也需重新核实。 |

首版支持单个非分部类型中的一个可唯一定位的静态方法，参数和返回类型均限 `int` 或 `bool`。允许单条 `return` 或表达式主体。表达式仅允许参数、整数或布尔常量、括号、条件、比较、逻辑和加减乘运算。拒绝方法调用、成员访问、额外字段、字符串、赋值和自增自减。原方法签名、测试、元数据与其他内容保持不变。断言为直接调用该方法的单行 NUnit `Assert.AreEqual`。同一筛选范围内的重名用例须先人工核实。

### 轮次与中止

- `approved → reproducing → preparing → proposing → writing → summarizing → importing → verifying → awaiting_review` 分别记录确认、复现、准备新版、程序建议、写入、汇总、导入、复测与等待人工验收。原版与新版均可通过 `correction.get` 找到同一轮次。导出验收报告包含原版运行编号、复现编号、新版程序任务、前后文件哈希和逐份报告引用。
- `not_reproduced` 表示原版已通过。原断言仍失败为 `still_failing`，其他用例失败为 `regression`。失败后停止剩余范围。证据缺失、环境受阻、取消和中断分别保留 `unverified`、`blocked`、`cancelled` 和 `interrupted` 等状态。未复现或结果不稳定时，须取得新的原版实测再判断。
- 本轮不安装依赖、不执行 Git 写操作，也不自动回滚。Unity 会运行项目代码，可能产生额外文件改动。若中断时已标记 `planned` 却没有 `change`，应核对目标脚本和工作区差异。服务重启不会重新执行写入。

回归用例见 `plugins/unity-agent-studio/tests/` 下的 `correction-flow.test.mjs`、`correction-writer.test.mjs`、`implementation-flows.test.mjs`、`development-gate.test.mjs`、`rework.test.mjs` 和 `delivery.test.mjs`。App Server 权限与进程退出覆盖见 `runner.test.mjs`。浏览器操作见 `scripts/test-correction.mjs`。

### Unity 6 正反例复验

使用前述 Windows 和 Unity 6000.3.27f1 组合，在独立临时工程中通过 Chrome 操作工作台。每轮先确认原版能关闭后重开，再用普通 PlayMode 验证定位 `Tea.Entry.DoubleClick(2)`。原版 `Gate.Count(int taps) => taps` 在 `Entry.cs` 第 7 行预期 1、实际 2。每轮只点一次「确认并纠错」，执行中刷新页面，再进入「查看新版验收」。

两轮都通过本机 Codex CLI 0.180.0-alpha.5.1 的只读 App Server 会话接收结构化建议。初始角色交付和 Git 状态由测试桩提供，模型响应由本机回环服务固定返回。实测覆盖授权、复现、程序任务、文件写入、Unity 重载、测试和验收，不评价在线模型的修复能力。

| 新版范围 | `taps > 0 ? 1 : 0` | `taps >= 0 ? 1 : 0` |
| --- | --- | --- |
| PlayMode · `Tea.Entry.DoubleClick` | 2/2 | 2/2 |
| EditMode · `Tea.EditorEntry` | 1/1 | 1/1 |
| PlayMode · `Tea.Entry.Reopen` | 1/1 | 0/1，第 15 行预期 1、实际 0 |
| 最终结果 | 4/4，可人工验收 | 3/4，新回归，禁止验收并保留差异 |

两个版本都收到三份报告。六份新版 NUnit 附件的内容哈希与记录一致。两轮起点的 40 个文件内容完全相同，每轮只有 `Assets/Gameplay/Tea.cs` 内容改变。Unity 更新了 `ProjectSettings.asset` 的时间戳。测试源码、脚本和测试的 `.meta`、测试成员任务编号以及验收清单均保持不变。

## 第五阶段的测试先行流程

缺少对应的回归用例时，沿用 `correction.preview` 的 `symptom` 和 `caseGoal`。若返回 `add_test`，用 `addTest.ready` 区分可确认的方案与建议。确认页展示新增的独立测试类、完整用例名、输入、预期、断言行、文件范围、模型可见字段和复测顺序。客户端仍只能提交当前任务、方案编号、版本和确认标志。

### 从确认到两次写入

1. **确认前核对规则。** 仅处理已获准修改的单个玩法脚本，静态方法须接受一个 `int` 或 `bool` 并返回其中一种类型。预期来自原验收条件，如 `TeaGate.Count(2) 应返回 1`。也支持可唯一映射的双击计数和关闭后重开规则。重开计数模板会明确提示用输入 0 表示关闭，按 1、0、1 分别调用，三次返回值都与顺序相符才通过。无法确认此约定时请勿批准。仅凭问题描述不会推导预期。
2. **追加目标。** 服务端定位已有测试程序集和同类用例，确保测试类、脚本和配套路径未占用。检查程序集、目录身份、Git 跟踪和忽略状态。新版本保留原目标、条件、成员交付及必测范围，只追加程序成员负责的测试文件和独立的目标筛选。依次执行 `validateGoal()`、`validateOriginal()`、`preflightGoal()`。普通返工仍走原流程。
3. **起草并写测试。** 程序任务在两次写入前取得同一份实施基线。测试成员作为只读子步骤返回 `{method,inputs,expected,assertion}`。输入与预期使用字符串，逐项核对后由工作台用已批准的模板生成 NUnit 源码。模型无法自选文件、插入代码或执行命令。程序任务以独占创建方式写入一个 `.cs`，等待 Unity 生成 `.meta`，核实 GUID、文件身份和内容。工作台不会代写 `.meta`。
4. **复现原版。** 核实脚本未改动、域已重载、清单只新增预定用例。内部验证使用原交付指纹和服务器记录的筛选条件，复用同一个编辑器互斥锁。人工 `editor.verify` 仍限已完成的任务。原版结果单独记录在 `probe`，不占用任何版本的验收附件。只有目标断言的源文件、行号、预期与用例身份全部吻合，且实测值有效并与预期不同，才向只读程序模型请求补丁。
5. **修改并复测。** 同一个程序任务仅可替换原方法的返回表达式。一次 `implementation.end()` 核对整轮差异，必须恰好包含新增测试、新增配套文件和修改玩法脚本三项。按第四阶段的规则复测目标和原必测范围。测试及配套文件的内容和身份都要与首次运行一致。全部通过后仍由用户人工验收。

### 停止与现场

| 现场 | 工作台行为 |
| --- | --- |
| 测试成员不可用、规则有歧义、目录或 Git 状态不符 | 给出原因，禁止自动写入 |
| 模型改变输入、预期、断言或增加字段 | 停在起草阶段，不创建文件 |
| 已创建测试但编译失败、缺少配套文件、零用例、错行或旧版通过 | 保留差异和已有结果，不调用程序模型，玩法未修改，不能验收 |
| 两次运行间替换、删除、跳过测试或放宽断言 | 阻止继续写入或验收，保留已有文件 |
| 写入后未能保存记录 | 查看磁盘与计划是否一致，显示未核实部分。磁盘检查结果不会补造成功记录或触发写入 |

### Unity 6 隔离工程验证

Windows、Unity 6000.3.27f1、Pipeline 1.2.0 和 Test Framework 1.6.0。通过 Chrome 在同一个临时工程依次验证下表四轮，每轮独立创建本地任务，保留此前生成的测试。最初两个 PlayMode 用例均正常通过。Unity 编译、脚本重载、测试、文件写入和本机 Codex CLI 只读会话均为实测。初始交付和 Git 状态由测试桩提供，模型响应由本机回环服务固定返回。耗时从确认起算，包含编辑器等待，不能用于推算在线模型速度。

| 场景 | 旧版结果 | 新版目标 / 原组 | 首次复测 / 本轮结束 |
| --- | --- | --- | --- |
| 单击 | 原版已通过，保留测试 | 未执行 | — / 36.5 秒 |
| 双击 | 第 8 行预期 1、实际 2 | 1/1、4/4 | 60.4 / 70.0 秒 |
| 关闭后重开 | 第 11 行预期 True、实际 False | 1/1、5/5 | 56.3 / 65.2 秒 |
| 测试类型重名 | Unity 编译错误 CS0101，未启动测试 | 未执行 | — / 14.6 秒 |

每轮只确认一次，原测试成员任务编号不变。成功的两轮各有一次测试起草和一次程序建议，原组包含新用例，统计不相加。四份新版 NUnit 附件均核对内容哈希与运行编号。两轮停止场景只调用测试成员。四轮均只新增测试脚本和 Unity 配套文件，只有复现成功的两轮还修改了获准的玩法脚本。离线反例见 `tests/correction-writer.test.mjs` 和 `tests/correction-flow.test.mjs`，界面回归见 `scripts/test-correction.mjs`。

## 第六阶段的中断、兼容与清理

### 授权和证据的生命周期

- **确认前**　项目开关独立控制补测和纠错。设置携带版本号，旧窗口不能覆盖新设置。修改开关后，先前尚未执行的诊断不能再确认。对已经执行的确认重复提交，只返回原轮次。
- **执行中**　工作台沿交付来源检查关联任务，包括原版成员、保留项、新版主控和程序任务。开始与结束都会使待办快照过期。批量管理在事务内复核全部选项和关联删除范围，任一忙碌成员都会阻止整批操作。
- **停止后**　关闭对应开关、取消、切换工程或变更授权会撤销继续执行的权限。服务重新打开时，未结束的轮次只作为中断记录展示。已完成报告、写入差异和运行编号保留。磁盘内容即使与计划一致，也不能补成已完成的写入或用例证据。
- **重验前**　手动验证和自动轮次共用项目级的编辑器运行记录。在发送测试请求前记录主编辑器与本次操作，收到运行编号后再绑定编号。不确定是否结束时，先核对主编辑器和 Test Runner。当前状态属于其他运行时，还要按原编号查证。运行中、编号不符或状态不明时暂停，包括运行截图。更换主编辑器后仍要确认实例、项目和空闲状态。
- **清理时**　删除预览把方案、事件和轮次与来源、新版及程序任务关联。预览后记录发生变化必须重新确认。删除新版会清理共享轮次，保留原版交付。仍需核实的编辑器操作独立于任务记录，删除历史不会解除检查，也不会修改项目文件。

### 回归和实测

离线测试覆盖设置隔离、跨页旧选择、两次写入之间管理任务、写入记录丢失、实际进程退出和历史汇总兼容。重点见 `tests/task-management.test.mjs`、`tests/task-deletion.test.mjs`、`tests/desk.test.mjs`、`tests/correction-settings.test.mjs` 和 `scripts/test-workbench.mjs`。操作说明见[项目开关和中断恢复](guide.md#项目开关和中断恢复)。

Windows 临时项目使用 Unity 6000.3.27f1、Pipeline 1.2.0 和 Test Framework 1.6.0。初始交付与 Git 状态由测试桩提供。纠错通过 Chrome 发起，本机 Codex CLI 以只读方式请求固定的回环响应。以下结果来自实际 Unity PlayMode 运行。

| 检查 | 实测结果 |
| --- | --- |
| 长时测试中取消并重建工作台服务 | 原编号仍在运行，新截图请求被拒绝。旧测试完成后附件仍为空。重新诊断并确认后，只有新编号的报告被附到原验收。37 个项目文件的内容哈希均未改变。 |
| 手动测试中取消并运行后截图 | 测试仍在运行时截图被拒绝。核实原编号结束后取得 768 × 432 的 Game 视图截图，仅附入图片。服务重启后不再等待原编号，39 个项目文件的内容哈希均未改变。 |
| 补写双击测试并纠错 | 确认一次。原版第 8 行预期 1，实际 2。新版目标 1/1 通过，原组 3/3 通过，原组包含目标用例。测试和程序建议各一次。 |
| 关闭两个开关后重启 | 两份报告的运行编号保持一致，验收仍待人工决定。重复旧确认没有重跑。 |
| 删除纠错新版 | 预览含两个任务和一轮纠错。确认后原版仍可查看，玩法脚本、新增测试及其配套文件的哈希均与删除前一致。 |

耗时从确认起算，首次有效复测约 68.6 秒，本轮约 79.4 秒，包含 Unity 导入、重载和测试等待。未采集同条件人工基线，不能据此判断线上模型速度或节省比例。
