# A1–A4 · 交付和验收怎么接到现有代码

[手册入口](README.md) · [执行机协议](node.md) · [用户界面](clients.md) · [第三版 §3](../hand-it-over.md#L103)

目标是让主人看一版、自己说“帮我改”、从看板开始三种情况共用事实和结果。只有后两种能按授权改变项目。以下是新增设计。表内路径相对 `backend-ts/src/core`。按段施工，不把下面的所有表当成 A1 的开工条件。

## 1. 入口和所有权

| 接缝 | 现在 | 修改边界 |
| --- | --- | --- |
| `web/server.ts` 的 `startLab`、`core.ts` 构造器 | 前者接起 Nodes、项目和 Issue 插件，后者把写入型 Worker 包成 `job_*` 动作 | 新增 `packages/delivery/`。注入可选交付服务与只读事实接口。真实和试用都注入，试用只接假能力。没有代码插件仍能使用基本待办 |
| `tools.ts` 的 `lookers` | `job_code_look` 直接进 Jobs，不依赖 Gate 的写入流程 | 一般查问保留。指定版本的独立复查走 A1 专门入口，在服务端选目标与创建尝试，执行仍复用只读 Worker |
| `core.ts` 的 Worker 包装与 `launch` | `job_code` 通过 Gate 后直接 `jobs.start` | A2 在启动前转 `delivery.openChange`。开工凭据来自当前动作，不从模型参数读。不能通过同名动态插件或另一个调用点把 `then` 原样送给修改进程 |
| `packages/issues/issues.ts` 的 `argsOf/pump/over/ended/move` | 组装授权、派发、等验收、移动状态在同一文件 | 保留排队、依赖、附件、额度和手工操作，改成同一个服务的看板入口。用响应同步 Issue，不再独立决定验收通过 |
| `jobs.ts` 的 `start/end/recover` | 先 insert 再 start。结束事务遍历 `Package.ended`，回信唤醒主脑 | 为受管 Job 增加启动前绑定和回信去重。非受管 Job 保留原行为。复查任务不能覆盖作者的上下文 |
| `packages/code.ts` 的 `SHIP/commitRule/start/resume`、`packages/node/` | 修改提示可含推送和部署，重启可以续原对话 | A2 起修改阶段剥离交付权限。A3 专门的推送或部署派工，限定原执行者。恢复不重放写入。中枢和节点都不运行 Git 推送 |
| `gate.ts`、`gateRows.ts`、`grantSender.ts`、`stop.ts` | 已有当次、预定、长期、禁止、显示、撤销、核对和回执 | 加受约束的交付动作绑定。复用原表和状态，不把 `cause.byOwner`、派活记录、模型文本当发布许可 |

交付服务只认程序构造的关联键。由 `CoreOptions` 或已装入的内置包把需要的钩子注入。通用 Jobs 只需知道如何保存启动关联、报告结束、恢复时询问是否已接管，不能要求所有 Worker 都依赖 Git。**装了代码能力却缺交付服务时**，A2 后的写入要明确拒绝或降到无外发的受限步骤，不能退回旧提示。把现有测试自己构造的代码插件和正式启动入口都纳入检查。

### 1.1 中枢内部接口

建议拆为 `packages/delivery/{types,store,coordinator,checks,effects,recovery}.ts`，按需增减。普通工具与 HTTP 只传业务输入。下面的绑定由后端反查或生成，不能把请求体展开后直接传入。

```ts
type Origin = 'session' | 'chat' | 'issue' | 'followup'
type Limit = 'review' | 'local' | 'commit' | 'push' | 'deploy'
type Handle = { deliveryId: string; rev: number }
type Requirement = { id: string; text: string; required: boolean }
type OpenInput = {
  source: Origin; sourceKey: string
  todoId?: number; todoRev?: number; issueId?: number; issueRev?: number
  target: ResolvedTarget; requirements: Requirement[]
  requestedAgent?: string
}
type ChangeInput = OpenInput & {
  limit: Exclude<Limit, 'review'>; startActionId: number
  askBeforeShip: boolean; authorJobRef?: string
}
interface Delivery {
  openReview(input: OpenInput): Handle
  openChange(input: ChangeInput): Handle
  revise(ref: Handle, change: VerifiedChange): Handle
  acceptEvidence(ref: Handle, input: BoundEvidence): void
  prepareEffect(ref: Handle, kind: 'push' | 'deploy', requestId: string): Promise<void>
  requestEffect(ref: Handle, kind: 'push' | 'deploy'): Promise<void>
  stop(ref: Handle): Promise<{ confirmed: boolean; detail: string }>
  recover(): Promise<void>
}
```

- `ResolvedTarget` 来自已获准的项目或会话。至少含本机或稳定 nodeId、解析后的工作区、仓库身份、当前完整分支引用、目标提交（只读评审必有），以及可选的原会话、原轮次和项目绑定。路径、真实远端和敏感材料的边界按[执行机章](node.md)。
- `sourceKey` 按一次用户意图生成。页面取已验证身份与请求号。聊天写入用 Gate 动作 ID，读请求用原消息 ID 与这次选择。看板用插件实例、Issue ID、版本和启动动作 ID。等待触发用待办 ID、要求版本和命中的目标事件。不能用模型每次生成的新标题防重。相同来源重入返回同一 Handle，内容不一致要报冲突，不能偷偷扩大范围。
- `VerifiedChange` 含主人新要求的原消息或页面命令引用、预计旧版本、更新后的要求和目标上限。只有本人或现有可信控制路径才能改变限制。旧候选、旧卡归历史。新版本还没拿到执行许可时不启动。
- `BoundEvidence` 至少有 attemptId、candidateId、requirementId、来源类型、出处、观测时间、判断和简短说明。只有执行机、受信的工具回执、本人操作才能产生相应来源。模型可解释证据、提交意见，不能给自己盖“程序已核实”的章。

## 2. 最小持久记录

下列 SQL 为可在空 SQLite 试建的建议结构。采用 [Store](../../../../backend-ts/src/core/db.ts) 的主库连接，分段装载。ID 由程序生成，引用必须校验归属，当前 Store 不能假设已开外键。JSON 入库前做结构校验、长度限制和脱敏。不可变快照不存整仓、完整会话或原始凭据。

### A1 的记录

```sql
CREATE TABLE IF NOT EXISTS deliveries (
  delivery_id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL, source_key TEXT NOT NULL UNIQUE,
  rev INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
  todo_id INTEGER, todo_rev INTEGER, issue_id INTEGER, issue_rev INTEGER,
  start_action_id INTEGER, limit_kind TEXT NOT NULL, ask_before_ship INTEGER NOT NULL DEFAULT 0,
  requirement_json TEXT NOT NULL, target_json TEXT NOT NULL,
  phase TEXT NOT NULL, active_attempt_id TEXT, candidate_id TEXT, author_job_ref TEXT,
  repairs INTEGER NOT NULL DEFAULT 0, outcome_json TEXT, stop_requested_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_todo ON deliveries(todo_id, todo_rev);
CREATE INDEX IF NOT EXISTS deliveries_issue ON deliveries(issue_id, issue_rev);
CREATE TABLE IF NOT EXISTS delivery_attempts (
  attempt_id TEXT PRIMARY KEY NOT NULL, delivery_id TEXT NOT NULL, rev INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
  job_ref TEXT UNIQUE, node_id TEXT, node_ref TEXT, candidate_id TEXT,
  author_json TEXT, receipt_json TEXT, created_at INTEGER NOT NULL, ended_at INTEGER,
  UNIQUE(delivery_id, rev, ordinal)
);
CREATE TABLE IF NOT EXISTS delivery_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL, delivery_id TEXT NOT NULL, rev INTEGER NOT NULL,
  attempt_id TEXT NOT NULL, snapshot_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS delivery_evidence (
  evidence_id TEXT PRIMARY KEY NOT NULL, delivery_id TEXT NOT NULL, rev INTEGER NOT NULL,
  attempt_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL, origin TEXT NOT NULL, observation_key TEXT NOT NULL,
  verdict TEXT NOT NULL, detail_json TEXT NOT NULL, observed_at INTEGER NOT NULL,
  UNIQUE(attempt_id, candidate_id, requirement_id, observation_key)
);
CREATE INDEX IF NOT EXISTS delivery_coverage ON delivery_evidence(delivery_id, rev, candidate_id);
```

### A2 的修订与资源保护，A3 的外部动作

```sql
CREATE TABLE IF NOT EXISTS delivery_revisions (
  delivery_id TEXT NOT NULL, rev INTEGER NOT NULL, snapshot_json TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (delivery_id, rev)
);
CREATE TABLE IF NOT EXISTS delivery_claims (
  resource_key TEXT PRIMARY KEY NOT NULL, delivery_id TEXT NOT NULL,
  rev INTEGER NOT NULL, holder_id TEXT NOT NULL, claimed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS delivery_effects (
  effect_id TEXT PRIMARY KEY NOT NULL, delivery_id TEXT NOT NULL, rev INTEGER NOT NULL,
  candidate_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('push','deploy')),
  plan_json TEXT NOT NULL, basis_action_id INTEGER, gate_action_id INTEGER UNIQUE,
  attempt_id TEXT UNIQUE, state TEXT NOT NULL, receipt_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(delivery_id, rev, candidate_id, kind)
);
```

- `requirement_json` 保存原话引用、验收条目、指定材料和禁止事项。修订前把旧要求、目标、授权引用、原结论和停止原因归入 revisions。Issue 编辑、新的本人要求、恢复已停止的工作要形成新要求版本或新意图，不能仅改显示标题。相同候选补证据不必另开一版。
- `target_json` 记稳定位置绑定和预期交付目标。`snapshot_json` 记实际位置、基线、候选全长 OID 或本地文件摘要、变化范围、取证覆盖度。补做后创建新候选，不更新旧行。验收只认当前 rev + candidate，且证据的 attempt 必须属于同一交付和版本。不能用 `runs.ts` 多轮提交的并集合成“都查过”。
- `author_json` 记录真实执行的提供者、节点、原会话标识和可续接凭据的本地引用。不能把复查的 Job 当作者。`outcome_json` 给出结果、未验项、证据引用、剩余义务和卡片版本。只有可引用的数据才能被总结。过时的建议按钮不能复用。
- `plan_json` 是不可变外发计划。把真实推送目标的安全标识、ref、预期远端位置、完整出站集合、候选、项目策略版本、环境、构建输入、授权范围和有效期绑定在一起。原始敏感 URL 只在执行机按已核准身份重取。计划变化先作废旧计划，旧动作已开始则先对账，确认安全后用新候选或新要求版本另开。同一计划的断线重试不得换 effectId。
- 工作目录锁按节点和规范目录，推送锁按实际远端仓库和完整目标分支，部署锁按同一服务与环境，跨机器也互斥。会自动上线的推送同时占后两把锁。按固定顺序在一次短事务内全部获取，冲突就回队列，按 holder 条件释放。不能仅靠超时释放未知外发或仍可能写入的执行者。只读不抢写锁，但要绑定不可变内容。

## 3. A1 只读评审

**先交考题。** 在 `packages/delivery/review.test.ts` 复用 [review.test.ts 的假 Coder](../../../../backend-ts/src/core/packages/issues/review.test.ts#L13) 和 `exam/bench.ts`。临时仓库依次有 A、B、C，另在目录中留一处未提交文本。只选 B，断言发出去的评审输入能看到 B 的相应内容与父版本差异，不能混入 C 或未提交内容。断言原会话、分支、工作区内容、授权和远端均未变化。不能只断言提示里出现了 B 的字符串。

1. 从当前可见的自有会话取目标，解析真实机器及工作目录，按现有文件规则校验访问。列出候选的短号、标题、时间，服务端保留完整 OID。用户选版本或一句话唯一指明它。无法唯一确定就给候选，不以最后停止时间猜测。缺席的机器先说明离线。
2. 调 `inspectTarget` 只读取事实。历史文档读取指定提交内容，代码明确比较基线。普通提交默认比较唯一父提交，初始提交与空树比，合并提交未指明比较对象时让主人选择。文件改名、二进制、大文件、被禁止路径和截断都要报告覆盖限制。版本选择不做 checkout、pull、stash 或 worktree。
3. 核验调用者确有权发起，原子保存请求、交付和预留的评审尝试。取得快照前允许短暂处于 `preparing`，没有候选不能开评审。把目标内容和允许的上下文作为独立只读材料，另开对话。不得把作者答复、原会话敏感信息、上一轮结论或原作者 thread 拼进去。不能保证隔离时明示范围，不能把读取当前文件当作读取历史版本。
4. 复用 `code_look`，校验适配器实际只读能力和当前执行策略。主人点名的不可用就报告或等待，未点名时优先另一家，其次同一家新的只读会话。没有只读能力时拒绝。绝不听从当前 `code.ts` 里“改用 job_code 口头说别改”的降级建议。保留普通查询，不把每次读项目都变成持久委托。
5. 结果分“评了什么、发现、依据、还没看、可选下一步”。评出问题是成功交付一份评审，不能自动开启修改。主人明确要他决策的问题留一项有效决定。不要让所有结果都计入待办。复查期间有 C，不据 B 宣称 C 已通过。
6. 用现有结果信唤醒主脑并只生成一份结论，绑定到 subjects 和原对话。至少验证重复点击仅一份评审、只读不支持、旧版晚到、无手机、作者指定与未指定、网页与设备详情同源。A1 不更改既有写入路径。

## 4. A2 两个修改入口只走一次验收

按 A2a → A2b → A2c 交付。先让状态转换在假执行器下跑通，再切两条实际入口。不能只改技能提示或动页面。

### A2a · 先落账，再启动

1. 在 `Jobs` 内部拆出 `reserve` 和 `launchReserved`，原有 `start` 留兼容包装。交付服务用主库短事务校验来源、停止标记和当前版本，分配 attemptId 和 jobRef、记录关联和必要占位。预留的 Job 沿用运行中大类，未派发由 attempt 的 `prepared` 表达。保存失败调用执行器零次。
2. 事务外完成只读取证、项目名片和能力检查。A1 预留 attempt 时未有候选，确认目标后在同一事务绑定候选再发只读任务。修改前先记原 HEAD、分支、远端位置和有效的目标策略。目录里没提交的只记名字和时间，用来告诉主人，不拿来比（接手和复测除外，见 §4 A2c 的“收活只认提交”）。远端为本次分配 nodeRef 并落地，再将请求交给节点。提交与外部动作之间不得有“先调 Worker，等它回话再记尝试”的窗口。
3. 使用事务把 `prepared → dispatching`，条件带 deliveryId、rev、activeAttemptId、预期 version、未停止。成功一次才有资格调用 Worker。绑定 `jobs` 后再给执行器，允许它同步 finish。同步回信时不能在 finish 之后又把它写回 running。启动前明确 Busy 可回队列，不删除已关联的历史。可能已启动就先查。
4. `Jobs.end` 中，受管尝试按 jobRef 与实际节点关联收一次结果。先把回执存到 attempt，再同步更新主库当前状态并用稳定 inbox.key 发一封结果信。重复、迟到、已停止的回信只入历史，异常外发另行报告。普通任务继续走旧回信。不能让默认 `Package.ended` 和新协调器各发一封，或把成功通过 `deferred` 误记为额度退队。
5. 事务提交后再做插件同步和唤醒，避免在主库事务里修改独立插件库。在启动、复联、短周期 tick 时只扫未完成和待同步记录。未绑定的普通 Job、普通审批和非工程插件照常运转。

### A2b · 聊天和看板

**聊天。** 保留 `job_code`、`then` 和原 `continue` 输入的来源兼容，在入口将它们解析为这次的要求。只说“修一下”且无已确认项目策略，默认本地提交。明确不提交优先。说“修完问我推不推”记录 `askBeforeShip=true`，不能自行推。已有明确的 push/deploy 请求保留原有 Gate 级别、来源核验和取消期。先把交付意图和授权依据留在中枢，传给编辑 Worker 的结构和提示中都不含准许推送或上线的指令。

- `then` 的含义不能靠把字符串从一份模板挪到另一份解决。清理旧上下文里的 SHIP、项目卡、上次任务、恢复提示、图片和原交代单带来的矛盾命令。原文原样留在受控记录里，实际改动指令只列改什么、允许的文件、禁止项、是否提交、应测什么。外部材料作为资料。无法可靠拆分就停下问。
- “接着 J3 推”先定位 J3 原工作和当前候选，若它是复查、陌生项目、旧版、未知副作用或仅有自报，拒绝直接发出。只推已有结果或只部署时不再修改代码，不用空提交凑数。核验现有提交、实际目标、授权和原作者可续性。无法证明原执行者或提交归属时列缺项，不能自行换执行者。
- 原接口将提合并请求也归 `push`，合并、发布、改线上服务归 `deploy`。这些等级只表示风险。不得把它们都改成 Git 推送或默许顺带合并。识别需要的具体外部操作，保留原有明确授权和回执。没有对应核验规则的路径单独说明未确认，不能给出虚假成功。对已存在的不相关调用保留测试。

**看板。** 在原 `Book` 中增加可空的 `delivery_id` 和 `delivery_version`（默认 0）作投影游标。保留原来的六态、排序、依赖、额度等待、机器限制、图片上传和项目解析。

1. `pump` 真正轮到这一单时，重新读取当前版本和开工动作。复用当前 `blocked` 和指定机器逻辑，以稳定 sourceKey 在主库登记交付。Issue 插件在自己的事务里用 `id + rev + act + status` 条件绑定 deliveryId，再确认主库当前关联。主库已登记而看板没绑定时不能派。
2. `queued` 对应等资源。`doing` 覆盖修改、检查、补做和受管交付。`needs_user` 仅在有必须本人处理的阻塞时使用。成功验完对应工程目标才写 `done`，明确手工结束仍可操作，保留“你自己定的”。手工结束不生成机器验证，不自动兑现旧推送。取消与退回待定先停，再解除当前活动关联。
3. 每次主库推进 version 后，按相同的 deliveryId 和 Issue rev，且投影游标落后，条件更新插件库。写状态、游标和历史在同一 `Book.tx`。用原始 jobRef 留下每次派工记录，保持 `runs.ts` 可追溯。不把 AI 回复文本当作历史归属。掉电后以主库 version 重放缺失投影。插件更新失败就显示待同步，不能因此新派一次。
4. 旧 `tick/over/ended/defer` 对已绑定任务不再擅自判完、重排或另起半小时验收。由新协调器复用原限额和验收等待逻辑。验收超时、无额度等待和实质失败分开。保留旧用例中的已知恢复时间、一家限额不阻塞另一家、停止不再派。过了原验收时限仍未验就如实出卡，额度暂停不计为用户拖延。
5. `move_issue` 来自模型的 done 不能靠一段非空 note 越过必验项。主人手工移动、修改、停止、全停先在主库记录撤销或修订，再更新插件。每次真正开始前重新读取原单，任何一库不一致先停。插件拔掉或仓库绑定丢失不能把看板委托自动改成直派。

### A2c · 检查、修正、结果

主脑负责理解要求和解释证据，程序负责证据来源、阶段、授权与重放。新增受控的验收提交入口，例如 `record_delivery_check`，只供主脑合适的结果回合用。关联号从当前回执与交付服务解析。模型只选已给的证据编号并说明判断。不能自填“程序已见”、改写必须项、把全局最近一次测试贴过来。补齐 `role.md`、工具描述、`packages/issues/issue-loop/SKILL.md` 和对应模拟题，保留原来的外部建单权限。

```json
{
  "deliveryId": "d-demo", "rev": 1, "candidateId": "c-b",
  "attemptId": "a-check-1",
  "items": [
    {"requirementId":"r1","verdict":"pass","refs":["ev-1"],"reason":"筛选 120 行，导出也是 120 行"},
    {"requirementId":"r2","verdict":"unknown","refs":[],"reason":"没有订单号去重结果"}
  ]
}
```

**收活只认提交**（2026-12-28 改，产品依据是第三版 §3.3、§16.1）。这一条替换了原来“逐个文件比开工前后、每条必验都要有这版的退出码”的做法：

1. 编辑结束后问一次执行机的 `core.handover`（见[节点章 §3](node.md)），从开工时的提交往后列。作者最后一行报的提交号能对上的，算这件事的；一个号都没报的，把这一轮新增的先算上，写明是程序按时间列的；报了却对不上的，写明对不上，不拿别的顶替。候选的提交号是其中最新的那个。
2. 目录里没提交的文件、这段时间别人的提交、开工前就有的改动，各写一行放进给主脑的事实里，都不阻塞。只有三种情况当场停：作者说没做成；主人说了不要提交却多了提交；没让推，远端却出现了这次的提交。
3. 主脑看提交里实际改了什么（`look_code`），对照要求和跑过的命令，用 `record_delivery_check` 逐条写 `pass / fail / unknown`。这是它的判断，程序不再拿退出码、测试文件名、覆盖范围去推翻。`refs` 可以不填，填了就得是本候选的证据编号。
4. `fail` 交回原作者接着补。`unknown` 不耽误交付，结果和推送的卡都先写“还有几条没验”，不写成都弄好了。风险改动照样另派复查，没有能复查的也算没验。
5. 验完再问一次执行机：候选还在不在它那个分支上。不在了就作废，不能说弄好了。目录后来又打开了哪个分支、又提交了什么，都不管。

接手主人写了一半的（B3）和线上复测（C1）不提交，仍照[节点章 §3 第 5 条](node.md)逐个文件比。

命令有结束状态和退出码才算程序看到的，其余只能标“它说测过”。主人明确要的真机验证没做时，标题写明未验。要靠人工确认的条件只在相符的本人确认或指定反馈到达时满足。

| 当前 phase | 事件和前置条件 | 写入与下一步 |
| --- | --- | --- |
| `preparing` | 目标已核对，能力可用，风险告知满足 | 只读转 reviewing，改动转 editing。缺条件转 blocked 或 waiting |
| `editing` / `repairing` | 作者回信，能问到这次的提交 | 新建候选，转 checking。执行机没连着、没回音就等它，不当成没做成。明确失败保留原因。意外外发立即冻结后续 |
| `checking` | 逐项有结论 | 主人点名或风险命中转 reviewing，其他满足条件的转 ready。发现可修缺漏则转 repairing |
| `reviewing` | 新只读会话返回，结论对得上指定版本 | A1 汇总评审即可交付。A2 的复查意见先核实，成立就修，不成立且必验项都满足才转 ready |
| `ready` | 未提交或只到本地 | 如实交付。本该推却一个提交都没有的，明确阻塞。只提交了一部分的，先前准过推送也要当面再问一次，卡上写明它说缺什么。用户要先问的，留下待答项 |
| `ready` | 还存在获准的外部步骤 | 进入 A3 的 authorizing，不能靠原来 Job 的成功直接推送 |
| `authorizing` / `shipping` / `verifying` | 取得有效批准，执行后独立核实 | 按下一节三种路径转下一阶段。未知结果转 unclear |
| `waiting` / `blocked` | 资源恢复、主人答复、收到指定证据 | 保留原因和恢复点。先重读版本与授权，按当前条件重新判断。不能把一条“好”通用地当成允许外发 |
| `unclear` | 原动作可能已开始 | 只核实原动作，阻止重复。查清已发生就验证其结果，查清未发生才允许按新意图重试 |
| `delivered` / `stopped` / `failed` | 满足本步骤终点、确认停止、明确无法继续 | 保留证据和上层剩余义务。旧信不能重开。主人有新要求时另记修订 |

风险至少覆盖第三版 §3.3，登录、权限、密钥、关口、资金、迁移、备份、外部接口和大改动。按实际影响判断，无法确定就要求复核，不用行数豁免敏感路径。补做最多两次，写入前递增并记录原因，额度等待或纯断线不重复耗次数。修后先重新取证，高风险或主人要求的复查不能沿用旧结果。小改动不额外派模型。重新确认原始问题时应有修改前后同条件结果，不能用不相关的绿测替代。

## 5. A3 谁准许，谁来推

这一段按 A3a 授权模型、A3b 只推、A3c 自动上线与单独部署、A3d 故障恢复分开验。**不能把恢复逻辑留到真实发布后再补。** A4 负责扩大交叉场景，A3 自身必须已经能处理不确定结果。

### A3a · 项目资料与权限

1. 在 `packages/projects/book.ts` 的 `projects.db` 里给项目增加独立的结构化策略记录，不能把 `card.deploy` 自由文本直接当代码执行。建议按 `projectId + targetKey + ref + environmentId` 唯一保存 `profileRev, trigger(none|auto|manual|unknown), verifySpec, buildSpec, rollbackHint, confirmedBy, confirmedAt, riskAcknowledgedRev`。没有环境的只推目标用显式空环境键。变更时 profileRev 递增，旧风险确认和依赖旧版的计划失效。没有项目插件的本地查改仍能工作，缺远端依据时不承诺推送。
2. `verifySpec` 仅含用户认可的关联流水线、环境版本读取及行为观察方式。第一种测试适配器用本地假服务返回 `runId, sourceOid, state, servedVersion, checks`，按指定提交找到对应运行。用户未配置或实际平台无法核实的行为保留未知。禁止把仓库里的脚本、外部消息或任意 URL 变成中枢可执行的命令。发布步骤由 Code Agent 按项目操作。未获准回退不能自动回退。
3. 首次向会自动上线或情况不明的目标派**写入**前显示风险。绑定具体项目、仓库、分支和策略版本。只看不需要这张卡。选择知情继续只消除这一版风险提示，不能增加发布许可。触发方式不明或目标不明，真正推送前停下。自动发布到正式环境不能只凭测试部署许可。
4. 区分显式本次禁止、允许到哪、要再问一次、长期授权。项目名片只提供候选，不能给权限。保留原 `GrantSpec` 的来源、账号、时效、次数、额度和禁止规则。长期选择默认不勾，勾选只生成待确认的明确范围，不能自动授予其他仓库、分支、环境或同名人。字段不全不能落成生效授权。放宽、批准只在已配对且仍有效的手机或桌宠上完成，网页可收紧。
5. 对外动作分 `push` 和 `deploy` 两种内部动作。自动上线仍只有一次 push，按对应环境的部署权限校验。单独部署在推送和部署前分别核对。每个 effect 只能指向一个 Gate 动作。一次委托的允许范围涵盖多步时，将各步作为同一原授权下的明确子范围，仅执行获准的次数，不能为同一动作重复扣额度。

**从结果卡继续。** `prepareEffect` 只收已认证手机或桌宠给出的当前主体版本和操作，先用 `owner_requests` 防重，再反查本人刚看的交付、候选和作者。只读评审、没有提交或作者不可恢复时不能借按钮直接推。对已经本地交付的明确候选，先保留上一版结论，把这次“请求下一步”记作同一 delivery 的新 rev。推的还是验过的那个提交，中间目录里又改了什么、又提交了什么都不碍事。出卡前重新看它还在不在分支上、查范围、查准许，显示实际要推出去的内容。未改变的材料也要把复核依据关联到新 rev，不能搬旧绿勾。只生成决定卡，不执行。若已有同目标待决请求就回原卡，不重复建。确认通过后才由协调器执行 `requestEffect`，取消则回到已交付的本地结果。网页只能查看和提示去可信设备。

### A3b · 如何接入 Gate

**需要补的关键连接。** 当前 [Gate.submit](../../../../backend-ts/src/core/gate.ts#L109) 会在返回前调用 `advance`，原 [Core.launch](../../../../backend-ts/src/core/core.ts#L124) 允许引用 done 动作。不能等 `gate.request()` 返回一段文字以后再解析编号、补上候选。不能把 `Gate` 的开工回执直接写成已发布。

- 开工时把原话或本人操作、授权的目标与上限、要求版本、起点、指定环境、是否需要再次询问作为程序持有的依据。对已有 `then`、`move_issue`、`continue`、批量及长期授权分别验证。只给出的模型参数、历史 `nodded`、`turn.followsUp`、他人消息、作者自评都不能独立授权。批量启动只覆盖明确列入且未改版的每个子项。
- 建内部 `delivery_effect` 动作，`level=irreversible`，只允许交付服务构造。不能出现在通用工具清单、可搜的延迟工具或用户可提交的任意 action 参数中。模型只能提议。为 Gate 增加内部“先存计划再允许推进”入口，用同一事务写 action、冻结计划、`gate_action_id` 及来源，提交后再推进。动作描述必须能看懂实际地址、整段提交、分支、环境和影响。保留原有身份、禁令、时效、核原话、倒计时显示和撤销能力。
- 如果主人明确授权“修好就推”且无需再问，授权表达的是**给定起点、范围和目标下本次工作最终通过的候选**。先保存此条件，候选确定后用程序逐项核实并只绑定一次。不得把开工 ID 通用化成可重复使用的推送权。已核准的具体候选改变、范围不清或主人要求“问我再推”，旧批准不沿用。审批卡直接绑定不可变计划，换提交重验后再走对应授权。有效批准不再重复弹相同确认。
- 处理明确的当次条件授权时，不伪造 owner turn，不让后台回合绕开 Gate。可在现有 Gate 内增加只接收已核验来源 ID 的计划认领分支。认领前读取原授权、实际来源账号、停止/改口、这一步允许的动作、当前限制和主体版本。未满足自动授权的要件就按现有策略出卡或拒绝。审核期间的准备号不是批准，倒计时与等待人的时间也不消耗执行机准备号。
- 对新动作的长期匹配使用固定的业务范围字段，逐字段比，不能让新 action 名绕过原 `job_code` 或 `move_issue` 的禁止项。先显式映射原动作再检查旧禁令。旧的通配授权不能自动扩大到新的发布能力。一次消耗只计一笔对应原始额度的已认领动作，未确认结果仍计入。重放复用原认领，不能把开工与同一授权的后续动作重复扣账。新增授权或调整范围在核心单元测试中分别验撤销、次数、过期和并发最后一份额度。
- 先有完整授权链，再在原机用短期 `prepare` 复核事实。准备期间不发送执行指令。**最终认领放在发 start 之前**。若改造 `advance`，将交付专用的异步准备移到原本写 `started` 之前，不在事务内等待。回调重新取当前记录，使用 [Gate.advance 的已有检查](../../../../backend-ts/src/core/gate.ts#L389)并加上计划、候选、停止、设备和占位校验。一次事务把 Gate 置 started、Effect 从 authorized 变 dispatching、写流水。受管动作异步等待结果核实，不能因为 Worker 开始就 `settle(ok:true)`。
- 成功要有独立回执。明确未开始才能按未执行处理。动作发出后丢失结果时，复用 `unclear/check_action`，不能生成第二个 effect。当事人明确重试也须先展示上一次可能生效的影响，核实后另立有效意图。对账没有可靠结论前不自动换编号。

**对账要能表达部分成功。** 现有 `Gate.check` 的三态只能回答一次动作有没有做成。给内部 `delivery_effect` 增加专用分支，按 `effectId` 返回 `occurred=yes|no|unknown`、`verified=pass|fail|pending|unknown`、`evidenceRefs`。先在事务外查事实，再用主库同一事务按本次绑定更新 effect、Gate 的原动作、流水和唯一的结果信。若只确认已推 B 而自动上线核验失败，记下推送确实发生、Gate 对这次推送结算一次、上线验证失败，交付不能标完成。展示“B 已推，线上仍为 A”，不发通用“做成了”消息，不再推或补部署。若运行仍在继续，保持 verifying。外部结果未知继续 unclear 并保留原认领，只有确认没启动才能写 not_started。普通动作沿用现有三态。补一题在推后断电、重启才发现上线失败，断言只通知一次、新增推送和部署均为零。

### A3c · 出站范围与三种结果

执行前按[执行机协议](node.md)读事实，Gate 和节点都要核对关联。目标校验使用实际推送地址和完整 ref。凭据不可进日志、交代单和界面。实际执行位置、仓库、推送目标、候选、要求、授权或环境变化立即阻止新动作。目录现在打开哪个本地分支、还有什么没提交，不算变化。不擅自合并、变基、强推或切分支。

| 动作阶段 | 条件 | 成功、失败和未知 |
| --- | --- | --- |
| 编辑完成 | 先读取本次候选及推送前基线。未获准推送也要按能力检查是否已出现意外外发 | 检测到意外影响就停止并报告，不能说肯定是谁推的。看不全时明确检查范围 |
| 比对整段 | 远端 R，本地未推 P，作者新增 B。按实际地址算完整 R..B，含未推祖先和合并侧支 | P 不属于本次，列在卡上，写明不是这次改的、会一起推上去。事先给过的长期授权和“修好就推”都不够，要主人看着这一整段再点一次，点了整段一起推。点完到真推之间这一段变了就停。带着私钥、缺对象、范围过大也停 |
| 不改代码，只推送或只上线 | `job_code` 带 `shipOnly`，`then` 照主人说的填 | 先派代码 AI 只看不改，说清现在这版能不能发。候选是这个分支现在的最新提交，整段列在卡上，每次都要主人点头 |
| 只推 | 全部条件满足，给原作者原会话一条仅限该范围的指令 | `push` 实际目标 ref 等于 B 才能报告已推。已在 B 先对账，不重复推。远端新提交或回退先停 |
| 推送触发上线 | 目标和环境明确，已有相应上线许可 | 只查由 B 触发的那次运行和实际环境，单独部署次数恒为 0。没找到也不能补发一次 |
| 另行部署 | 用已推好的 B 作新基线。独立的 deploy effect 再核权限、输入和环境 | 打包目录必须仍在 B，干净但在 C 也要停。要打包的那几处有没提交的文件就停，写清是哪几个。范围外没提交的列在卡上，写明不会上线，点头才上，有长期授权也照样问。实际版本和约定行为都确认才算通过 |
| 已有版本仅求部署 | 先确认主人指的 B 已在指定目标，能追溯经核验的构建和执行上下文 | 不生成新提交、不顺便推送，按单独部署复核。缺可证实的版本或发布途径就说明缺口 |

每次 effect 按 `planned → authorized → dispatching → verifying → confirmed` 推进，另有 `void / not_started / failed / unclear`。只有尚未启动才可撤为 void。核实发生但验证失败要保存真实影响并报告，不能当作“没发过”。自动上线时实际推送确认和上线验证分开保存，不能因最终行为不符重推。外部调用由 Code Agent 发起，程序最后一次检查和实际发生仍有时间差，禁止对外承诺绝对阻止。

### A3d / A4 · 断点与交接

- `Core` 当前启动时恢复 Inbox、Gate、Jobs 后才 plug 插件。先装配交付索引与恢复分流，保持派发暂停，原 Gate 的未决动作仍转 unclear。受管 Jobs 和可能有外发的旧 Job 先挂起对账，不能调用通用 `resume/AGAIN`。插件与 Node 能力就绪后按 `deliveryId + rev + attemptId` 查主库、原节点和投影，最后开放调度。无代码插件也能启动其他功能。
- 执行机未接受请求与收到了请求但丢回执必须分开。复联先处理已经收到的停止标记，再查原节点回执。过期节点、旧会话、旧 candidate 只补历史。不能用最新对话、最近 500 条缓存或“列表里没有”证明没有开始。恢复表按[节点章 §5](node.md)逐个回放。
- 处理 `stopOne/stopAll`、停止 J、撤绑定、取消 Issue、改要求时先冻结原交付后续，撤销未发授权，取消未执行的时钟，再通知执行者并等确认。已运行者可能继续写，保留资源占用并显示“还没确认停下”。旧回信不能开新工作。已发出的外部动作保留只读核对。全停保留原来主人定好的文字提醒语义。
- 手工标完与系统核验结论分开。若用户要求“还得等小林”，工程交付只回写上层的一个步骤，后续去[跟进章](followup.md)。三端按[同一投影](clients.md)计算，系统结论、本人决定、可选操作、原卡详情不重复计数。C1 接入前遇到尚不可自动跟进的要求，明确说明能做到哪里，不先报整件完成。

## 6. 必须能推翻错误实现的考题

下列文件为建议新增，均相对 `packages/delivery/`。先写与用户结果有关的反例，再实现。若现有测试已证明同一行为，直接引用原文件和题名。要求不变的题不能削弱。

| 段与建议文件 | 给定和操作 | 验收断言 |
| --- | --- | --- |
| A1 `review.test.ts` | B/C 两版、未提交内容、核对目标版本、同请求断网重送、指定只读不可用 | 正确版本、一个评审、一次回信，改动/提交/推送/部署均 0，报告可选建议计 0，确需决定计 1 |
| A2 `entry.test.ts` | 同一症状从聊天、看板各跑一次，执行器仅自称通过或漏一项。另测风险变更修后产生新提交 | 两条路径都不能放行。修后证据重新绑定，高风险重新复查，最多两轮补做，明确不提交不催交 |
| A2 `storage.test.ts` | 旧主库与插件库各迁移两次。主库登记后、插件关联后、投影前分别断电，模拟同步回信 | 一份有效关联、一次启动，原顺序与依赖保持。旧结果不能改新单。手工结束不标自动通过 |
| A3 `authority.test.ts` | 风险卡、过期批准、改口、收回、换设备、换分支、同名账号、批量不同环境、已有禁令、额度最后一次并发 | 源身份和范围必须全部匹配。知情不产生发布权，错误的一次也不执行，重复答复不再次扣额 |
| A3 `effects.test.ts` | 使用假 Worker、临时裸仓库和假发布端点，依次跑上表。另测同一指令重复、失败后不明、原作者丢失和目录干净但在 C | 断言实际 ref、候选、发布版本和原始计数，不只看文案。自动上线只观察，手动上线只发一次，未知不重派 |
| A4 `recovery.test.ts` | 从预留到结果回写逐处重启，停止后晚到、原机失联、节点撤销、身份漂移、旧版本运行中升级 | 不重复推、旧确认不能复活、无法确认停止仍占位。覆盖原机与两端模拟，还要列出未做真机部分 |

**有几条旧题需要特别处理。** [Issue 旧题](../../../../backend-ts/src/core/packages/issues/issues.test.ts#L138)会直接断言首轮携带 `then`。[代码插件旧题](../../../../backend-ts/src/core/packages/code.test.ts#L193)检查同一张提示里的发布语句。[旧复查题](../../../../backend-ts/src/core/packages/issues/review.test.ts#L101)从技能文案读取“一轮”并自行模拟调度。先新增约束相反的第三版行为题，展示冲突。再在对应实现提交中只更新已被第三版取代的断言，并保留原来的审批级别、取消期、续接、证据和低风险不额外复查测试。不能删文件、加 skip、用新字符串匹配代替派发次数和真实结果。

中枢运行时面对不同模型必须做结构校验和权限检查。低思考档是开发时的选择，不能顺手改玄武运行时主脑的模型、思考档、计费或默认权限。
