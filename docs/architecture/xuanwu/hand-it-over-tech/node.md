# 执行机怎样查证、派活和处理失联

对应 [产品稿](../hand-it-over.md) 第 3、7.6、12.2、15 节。基线是 `0be350cf`。以下文件名相对 `backend-ts/src/core/`。标为新增的接口、表和考题都还没有实现。

玄武在**干活的机器上**读事实，在中枢核对要求、凭据和授权。修改和提交由代码 AI 做，推送、另行部署只交给原来的代码 AI 和原来的对话。执行机不内置 Git 写操作、部署脚本或回退命令。项目名片、模型的回答和已有会话里的话都不能授权。

## 1. 按这条顺序改

每一行先交考题，再交实现。每步保留上一行的测试。新文件各不超过 600 行。

| 步骤 | 先读现有代码 | 新增和接线 | 这一步结束时 |
| --- | --- | --- | --- |
| A1 指定版本只读 | `packages/node/{hands,node,nodes}.ts`、`packages/files.ts`、`packages/{code,coders}.ts` | 在 `packages/node/` 增加 `deliveryWire.ts`、`inspectTarget.ts`、`deliveryClient.ts`。给 `openHands` 返回值和 `Nodes` 加 `inspectTarget`，将 `core.inspectTarget` 接在 `startNode.handlers` | 同一提交本机和远端读到一样的内容。只读评审能看旧版，不能换成当前目录 |
| A2 统一验收 | `packages/code.ts` 的 `start/go/summary`、`packages/codeWatch.ts`、`jobs.ts` | 增加 `packages/node/workingFiles.ts`。改前、改后和修后都取证。把 `Sheet` 的交付关联、命令退出码和作者会话号落盘 | 直派和看板同样取证。工程步骤可以只改不提交 |
| A3 推送部署 | `gate.ts` 的 `advance/recover/check`、`core.ts` 的 `launch`、`packages/node/nodes.ts` 的 `wrapWorker` | 增加 `packages/node/{remoteFacts,deliveryRun,deliveryReceipts}.ts`，本机和远端共用处理函数。接入第 4 节的专用请求和第 5 节的恢复，二者一起做 | 原会话不可续、远端不符、权限不符、回执不明都没有下一次写入 |
| A4 跨机 | `packages/node/{node,resend,steps}.test.ts`、`packages/node/nodes.ts` 的 `joined/left/again/refresh` | 补断点、旧节点、撤设备、并发和真跨机考题。必要时把新增的分发逻辑留在 `deliveryClient.ts` | 两边重启和乱序消息都能对账。旧协议照常服务无关操作 |
| B3 自开会话 | `packages/{sessions,remote/ear,remote/remote}.ts` | 只加会话事实和目标文件比对，复用 A1 读版本、A2 查工作区 | 跟版不碰作者的会话，接手写入有独立的交接点 |

## 2. 连接、身份与兼容

复用 `app/door.ts:111–122` 核过的设备和 `Nodes.answer`。沿用 `../nodes/protocol.ts` 的 `NODE_PROTOCOL_VERSION = 1`、hello、SSE 下发和 POST 回信。不加 HTTP 入口，不把节点令牌当主人身份。以下方法只供中枢内部调用，模型工具、网页表单和 `core.run` 都不能构造节点派工凭据。

### 能力

在 `hands.ts` 的 `About` 加可选 `delivery`。下例是已通过本机能力检查的一个节点回复片段。分步实现时只报实际具备的字段。

```json
{
  "delivery": {
    "v": 1,
    "inspect": ["local", "candidate", "remote", "build", "release"],
    "readOnly": ["codex"],
    "strictResume": ["codex"],
    "effects": ["push", "deploy"],
    "receipts": true,
    "attemptReceipts": true
  }
}
```

1. `core.about` 由 `hands.about()` 生成。按这台电脑当前可用的 provider、实际策略和可用的核验器报能力。执行前再验一次。其他机器的同名 AI 不能代替。没有可用的代码 AI 仍可提供只读 Git 事实，待办和消息不依赖这些能力。A1/A2 受管任务要求 `attemptReceipts`，A3 还要求 `receipts`、受支持的 effects 和原作者的 strictResume。
2. `Nodes.joined` 先为新连接分配本机内存中的代次，清掉上次的交付能力，等本次 `ask(id)` 成功。断开、撤设备立即使代次无效。比对代次后才能写入异步回复。`ready(name)` 和上次扫仓库的缓存不能代替本次协商。
3. 缺字段、版本不认、方法不存在，按具体缺项返回 `unsupported`。例如“那台电脑需要更新，暂时不能核对远端。没有推送。”新中枢不回退到旧的合并派工单，旧中枢配新节点仍能跑原有请求。先更新节点再更新中枢。混用期间旧中枢仍按原有行为做事，不能声称新保护已生效。
4. 启动 A3 前检查未完成的旧任务。老记录若含推送、上线意图或执行情况不明，只核对既有结果，不因升级补发。新请求只发给符合当步能力的原节点。回滚中枢前须收妥在途写入或保持暂停，旧中枢不认识新的回执。

### 编号

| 字段 | 取值与用途 |
| --- | --- |
| `nodeId` | 配对的 `Device.id`。本机用内部保留值 `local`。先用 `Projects.place` 或选定会话定位，之后固定设备和真实目录，不再跟随同名机器或项目默认值 |
| `deliveryId, rev, attemptId` | 中枢签发的一件事、这一版要求、这一次尝试。重查同一次沿用，真正新开一轮才换 `attemptId` |
| `jobRef, nodeRef` | 中枢的 `J…` 和远端已有的 `Live.ref`。本机没有 `nodeRef`。远端换一趟传输可以换 `ref`，要保留旧映射。它们都不能充当一次性授权 |
| `candidateId` | 中枢把取回的完整事实存为不可变快照后分配。首查没有此号。复核时传回旧号和预期内容，节点只能回显编号并报告实测值 |
| `effectId` | 每一次准许的推送或单独部署各一个。跨断线、重启和回执查询保持不变，不能拿新编号重试结果不明的旧动作 |

新增方法在 `deliveryWire.ts` 集中定义并做运行时校验。双方都校验版本、必填字段、枚举、整数范围、编号、路径和大小，拒绝多出的执行参数。请求响应的关联号不符就隔离该回包。网络里的 `nodeId` 只作比对，身份以已配对的连接为准。

对于新任务，`Nodes.answer` 在把 `event` 交给 `hub.receive` 前核对 `runRef` 的设备归属。`../nodes/hub.ts:122–141` 的普通运行事件只按 `runRef` 去重，响应才会核对设备。保留原有非交付流。事件序号仅用于展示去重，丢失、错序或重启后以持久回执和事实查询为准。

## 3. A1、A2 先做只读事实

### 接口

中枢内部调用 `await nodes.inspectTarget(ask, signal)`。本机直接调 `hands.inspectTarget`，远端用 `hub.request(nodeId, "core.inspectTarget", ask, timeoutMs)`。这一步不启动模型，不进派活队列，不改变工作目录。

**先选版本再开交付。** 只读预查尚无 deliveryId。此时用 `{v:1,probeId,nodeId,cwd,block,kind,paths?}` 关联单次查询，返回时回显 probeId 代替三个交付编号。probeId 在中枢短暂绑定调用身份、可见会话或项目及其 version。只许 local 或 candidate 目标查证，禁止借此启动 Job、查远端或批准。B3 的定时查证还绑定 todoId、todoRev 与本次观察编号。选中以后重新核实目标。首个正式查证请求示例如下，编号和路径均为假数据。

```json
{
  "v": 1, "deliveryId": "d-demo", "rev": 2, "attemptId": "a-review-1",
  "nodeId": "node-demo", "cwd": "~/demo", "block": [],
  "kind": "candidate", "oid": "1111111111111111111111111111111111111111",
  "paths": ["docs/export.md"]
}
```

`block` 取中枢当前的禁止目录，再和节点 `settings.json` 的本地限制合并。本地放行名单只用这台的。为请求保留独立的规则副本，不让并发的 `core.about` 修改本次检查。请求开始和真正交给执行者前都用最新规则复核。目录、仓库根和要看的工程文件走 `FileDoor.enter`，不得借软链接越界。

`privateFiles.ts` 默认不开放 `.git`。保留这一限制。沿用 `code.ts` 在获准仓库里运行固定的只读 Git 命令，绝不通过通用文件工具读取或放开 `.git`。用真实 Git 目录和共用目录做身份比对，检查明确禁读规则。若元数据指向仓库外，额外核对它所属的仓库根也获准，否则停止。回传路径仅用于内部绑定，页面只显示缩短后的工程目录。

成功返回 `{v, deliveryId, rev, attemptId, kind, ok:true, observedAt, facts}`，请求有 `candidateId` 时也回显。时间用 Unix 毫秒。失败返回同一组关联字段加 `ok:false, reason, retryable`，不带半份成功结果。原因至少区分 `offline / unsupported / denied / notGit / ambiguous / missingObject / changed / tooLarge / timeout / unknown`。纯读超时可以再查。查不到、没权限、没有变化三者分开。超限时可分页列候选供人选择，不能用分页中的一部分批准交付。

| `kind` | 补充输入 | 成功时 `facts` 必须包含 |
| --- | --- | --- |
| `local` | 可传相对路径 `paths` 缩小最近提交列表。A2 起可传 `includeDirty:true` | `root, gitDir, commonDir, branch, head, objectFormat, recent`。取真实路径，分支用全名。分离头单独标明，空仓库标明未有提交。最近列表只供选版本。请求工作区时另带完整 `dirty`，可供未提交候选使用 |
| `candidate` | 完整 `oid` 或唯一短号、允许看的 `paths`，可选已知 `base` | 上述位置、完整 `oid, tree, parents`、逐文件 `path, mode, blob` 及取材范围。检查本地改动时再取 `dirty`。只读旧提交不要求当前 HEAD 等于它 |
| `remote` | 已选的 `remoteName, ref, oid`，复核时带 `expectedTargetKey` | `target, remoteBefore, range, fastForward`。这里的 `remoteBefore` 是本次实测值，后续查询另存，禁止覆盖中枢冻结的原始基线。只解析地址时传 `resolveOnly:true`，仅返回 `target`，不得当作查过远端 |
| `build` | `candidateId, oid, profileRev` 和已核准的打包输入范围 | 没有单独做这一种。上线前用下面第 7 条的 `core.handover` 带上打包范围去问，再从提交里列出范围内的文件 |
| `release` | `candidateId, oid, environmentId, profileRev`，有则带 `effectId, runId` | `environmentId, runId, runState, sourceOid, artifactId, servedVersion, checks, observedAt`。未出现的事实明确写未知，不能拿上一版结果补齐 |

### 按顺序实现采集

1. **本地版本。** 用固定的 Git 子命令和参数数组，只接收结构化字段。沿用 `packages/code.ts:90–99` 的禁可选锁与禁 fsmonitor，关闭替换对象和按需下载，禁交互。清除能重定向仓库的继承环境变量。限制超时与输出字节，保留退出码，不把失败 stdout 当结果。路径用 `--` 和字面量路径限定，文件名按 NUL 分割。不能安全读取的外部过滤器、缺失对象、越界子模块都报缺口，不跑仓库脚本补齐。
2. **锁定内容。** 用 `rev-parse --show-toplevel`、`--absolute-git-dir`、`--git-common-dir`、`symbolic-ref -q HEAD`、`rev-parse --verify HEAD` 分开查。只接受十六进制候选，用 `rev-parse --verify --end-of-options <oid>^{commit}` 解析完整号，短号歧义交人选。用 `ls-tree` 和 `cat-file` 取目标提交内获准的文件和材料，不 checkout，不拉取，不新建 worktree。对照版也绑定完整号。目标范围太大就分批核对并保留漏项。
3. **独立复查。** 从 `packages/code.ts` 的 `code_look` 入口开新对话，省略 `continue`，不带原会话、作者结论或含结论的项目附注。向只读执行者提供明确版本、原始要求和指定版本的材料。只支持读文件而不能运行 Git 的执行器，由执行机按上一步提取允许的片段并直接给它。不得让它读当前文件替代历史内容。报告中的引用要对回该提交的文件。缺全文、没跑测试照实说。
4. **只读能力实查。** 核对 `Coder.problem()`、`looks` 和 `packages/coders.ts:116–119` 解析的实际 `read-only` 策略，新增代码不能仅凭 `looks !== false` 宣称支持。不要沿用 `packages/code.ts:221` 提示的“换成可写再口头要求只看”。点名的人不能用就明说，未点名可换可只读的执行者。只读不占目录写锁，仍服从机器并发和额度限制。
5. **工作区。** 只有接手主人写了一半的（B3）和线上复测（C1）还用这一条：它们不提交，要逐个文件比，证明没碰到别人的。平常改代码的活不取这一份，见第 7 条。改前记录 `head` 和 `dirty`，改完、每次修完及交接前重取。`dirty` 是按路径排序的条目数组，每项含相对路径、索引状态与对象号、工作区状态、文件类型、模式、实际内容摘要或删除标记。包含未跟踪文件、重命名前后路径和冲突。软链接只记链接目标摘要，不展开。取 `status --porcelain=v2 -z --untracked-files=all`、索引和文件内容，读前后再次核对 HEAD、索引与相关文件，变化中返回 `changed`。不复用 `looseIn` 的时间加大小判断。不能安全读取的文件不取正文、不能认作干净。
6. **改代码。** 复用 `job_code` 和同一个代码 AI。改、补两种交代单都禁止推送和上线。保留 `commitRule` 的不提交例外。交代单写明：目录里已经有的改动都不是它的，不还原、不带走；同一个文件里只提交自己那几行；要靠别人没提交的文件才能跑的先别提交；最后一行报提交号，没提交就写原因。普通 `then` 只交中枢决定后续，不再拼进修改提示。记录执行前后的提交、文件、`Step.ran` 的命令标识和退出码。没有退出码就记未知。不能从 `splitCodeResult`、最多 30 条的短提交摘要或“测过了”反推完整证据。一个提交都没有的不能进入 A3。只提交了一部分的可以推，但主人要当面再点一次。
7. **收活。** `core.handover`（`node/handover.ts`）只看提交，不读文件内容，目录里再乱也答得出来。问法带 `base`（从哪个提交往后算新的）、`tip`（只看到哪个提交）、`branch`、`within`（要打包的那几处）、`scan`（查这一段有没有私钥）。回话有：仓库和现在打开的分支；新提交，每个带标题和动过的文件；原来的提交丢了几个；问的那个提交还在不在分支上；没提交的文件名、大小和时间；打包范围里没提交的；带私钥的。回话多出来的字段旧中枢照样认。没提交的那份读不出来就空着，不影响前面几样。节点在 `core.about` 的 `delivery.handover` 里说自己会不会答，不会答的开工前就让主人先更新那台。**先更新节点，再更新中枢。**

在 A2 首次派修改前，先检查该分支推上去会不会触发上线。会触发或未核清时须先有风险知情记录。A2 尚未接好此项就只允许评审。用户要求不提交时，候选只写改动留在目录里，不能虚构一个提交号。非 Git 目录保留原有可用的本地工作方式，明确“没有 Git 版本可核”，不走指定提交复查或自动发布。

A1、A2 仍使用 `Jobs` 和原 `Worker`。在 `nodes.ts` 的 `send` 中将附有交付关联的这两类请求改发 `core.deliveryJob`，内容为原 `JobAsk` 加 `delivery:{v:1,deliveryId,rev,attemptId,phase,candidateId?}`。`phase` 只收 `review / edit / repair`。节点先验版本、关联、任务类型和策略，再调抽出的原 `core.job` 启动函数。保留图片传输、标题和用量。拒绝夹带 `then=push/deploy`、`effectId`、错误的 `continue` 或跳到其他目录。旧节点不认识这个方法就不能误执行。普通非交付请求仍用旧方法。

### A1 就做的任务回执

- 从 A1 起在第 5 节的执行机私有库建 `attempt_receipts`，主键为 `(delivery_id,rev,attempt_id)`，保存 `job_ref,node_ref,phase,binding_json,state,stop_requested,provider,thread,receipt_json,updated_at`。绑定实际设备、工作目录和可选的候选。首次编辑没有 candidateId。该表不用 effectId。
- `core.deliveryJobStatus`、`core.deliveryJobStop` 接收 `{v,deliveryId,rev,attemptId,nodeId,jobRef,nodeRef?}`，响应带原关联、领取状态、停止结果、作者引用与已保存的结果证据。状态沿用下文 Receipt.state，不能查到返回 unknown。本机用同样的持久领取与查询。先占位再启动，先记录结束再回信。重复开始只返原记录，换参数拒绝，先收到停止就保留禁止启动记录。
- `Nodes.joined` 重连路径在普通 `again` 和重发判断之前识别这类任务，先查原尝试。已结束补送原结果，仍在运行续收，缺回执留未知。把“编辑已提交 B，还没发回信就断电”和“收到停止时 start 还在路上”写入 A2 回归。断连不得造成第二次修改。A3 推送与部署走不同的 effect 回执，不因丢失候选号降级。

## 4. A3 查远端和发出一次动作

### 4.1 先查目标，再计算整段

1. 由执行机解析 `git remote get-url --push --all <remoteName>`，名称必须来自实际远端列表。要求唯一地址。禁用自定义外部传输，不接收远端传入的 shell、任意 URL 或额外 Git 参数。只对项目里允许访问的地址做远端查询。若地址再次展开会改变去向、存在无法核实的重写或重定向，停下。无远端不影响只读、本地修改和提交。
2. `target = {targetKey, displayAddress, ref}`。以真实协议、主机、有效端口、保留大小写的仓库路径和必要的非秘密路由信息构造稳定的 `targetKey`，`ref` 单独存完整 `refs/heads/…`。不要用 `projects/repos.ts:15–30` 的展示归一化或共用目录替代。原始地址仅在执行机解析。显示时去掉用户信息、密码、参数和片段。若凭据混入路径、查询串或不能安全分离，停下要求改用无密钥地址与本机凭据管理器。不要把原值写进提示、进程参数、`Sheet`、进度、`trace.jsonl`、异常和日志。对 `Step.command/ran/said` 在进入 `codeWatch` 和保存记录前先脱敏。
3. 对同一个已核准的有效地址和完整引用执行只读 `git ls-remote --refs --exit-code`，只采信精确匹配。禁交互，限制超时。读地址与推地址不同时不用读地址替代。目标仅可写不可读时无法自动核实，返回未知。首次发现地址可以先返回脱敏的目标供确认，再联网。测试中的本机裸仓库只由临时测试适配器放行。
4. 仅在查询成功且有权看目标、明确无匹配分支时记 `remoteBefore=null`（无匹配的退出码为 2）。超时、权限不清、响应异常都走失败。原本有分支后来消失，按基线变化停下。真正首推默认不动，要求主人明确准许新建此分支。能列全、验全并准许全部可达提交后才继续。没有可核实的起点就说明缺口，不能把首推当成只有最后一个提交。
5. 已有分支先核 `merge-base --is-ancestor <remoteBefore> <oid>`。不可快进、缺对象或浅仓库无法证明完整性就停。用 `rev-list --topo-order --reverse <remoteBefore>..<oid>` 取全量 OID，首推用 `rev-list --topo-order --reverse <oid>`。不能用 `--first-parent` 或最近 N 条。按集合核对，不只比个数或首尾。超限不自动放行。远端已经在目标上，先查历史动作，报告位置，不再派推送。
6. 中枢把 `range` 逐个列给主人，不是这次改的标出来。开工前本地就有的 P 会跟着 B 一起上去，所以主人要看着这一整段点头；执行机真推之前再比一次，跟点头时看到的不一样就停。远端前进或回退、目标变动，都不自动合并、变基、挑提交或强推。

### 4.2 本机与远端用同一套交付请求

在 `deliveryClient.ts` 实现 `prepare / start / status / stop`。本机调 `deliveryRun.ts`，远端分别请求 `core.deliveryPrepare / core.deliveryStart / core.deliveryStatus / core.deliveryStop`。以下为线上的字段约定，类型 `Binding` 内的所有标识都取自中枢记录。

```ts
type Binding = {
  v: 1, deliveryId: string, rev: number, attemptId: string, candidateId: string,
  nodeId: string, jobRef: string, nodeRef?: string, effectId: string
}
type ReleaseProfile = {
  projectId: number, targetKey: string, ref: string, environmentId?: string,
  profileRev: number, trigger: "none" | "auto" | "manual",
  buildSpec?: { paths: string[], artifactRef?: string },
  verifySpec?: { adapterId: string, resourceRef: string, checkIds: string[] }
}
type Prepare = Binding & {
  kind: "push" | "deploy", authorJobRef: string, provider: string, thread: string,
  cwd: string, root: string, gitDir: string, commonDir: string, branch: string,
  oid: string, target: { targetKey: string, displayAddress: string, ref: string },
  remoteName: string, remoteBefore: string | null, range: string[],
  trigger: "none" | "auto" | "manual", environmentId?: string,
  profileRev: number, profile: ReleaseProfile, profileDigest: string, block: string[]
}
type Start = Binding & {
  prepareId: string, factsDigest: string, gateRef: string, expiresAt: number
}
type Receipt = Binding & {
  state: "notStarted" | "accepted" | "running" | "ended" | "unknown",
  stopped?: boolean, observedAt: number, reason?: string
}
```

在 `prepare` 和 `inspectTarget` 的 build、release 请求里都传经主人确认的 profile 及其规范化摘要。它由中枢按项目、目标、分支、环境、版号重取，不能只传一个可能重复的 profileRev。节点验证与外层字段一致，只解析预装适配器白名单。buildSpec 只含允许的构建输入相对路径及预期产物引用。verifySpec 只含已登记的只读适配器 ID、资源引用和检查项 ID，不接受脚本、凭据、用户临时给的网址。缺少本次必需配置则拒绝或标未核实。把摘要纳入 factsDigest，开始前重新比对。

1. **中枢预留。** `delivery` 在 `xuanwu.db` 保存关联、已查的候选、目标地址标识、基线、整段范围和动作种类。将现有 `Jobs.start` 中分配 `jobRef` 和启动执行器的两部分拆开。新交付先预留编号，派发前持久化设备和 `nodeRef`，不能在写入关联之前调用 `worker.start`。以目录、目标分支和环境为互斥范围，其他机器也不能同时推同一分支或上同一环境。首版不建 worktree。A3 内部阶段不能作为普通 `job_*` 工具暴露。
2. **执行机准备。** `prepare` 只查事实，不给模型发话。按原作者底账核对 `authorJobRef, provider, thread`、真实目录及分支，取实时 `remote`，另行部署再取 `build`，检查触发方式和环境。返回实际事实、绑定输入与事实的 `factsDigest`、随机一次性 `prepareId`。摘要只比较决策字段，固定序列化和集合顺序，排除采集时间、显示文字和传输编号。短暂保留在执行机内存，建议最多 30 秒，断线、停止、重启即失效。未命中就重新准备，不能用旧结论。
3. **中枢复核。** 完整事实对上后，Gate 在发出前重读本次要求、主人的停止与改口、授权范围、有效期、设备、目标和当前占位。风险知情与允许交付分开。长期授权仍按现有范围、账号、次数和期限核对，只扣一次。以事务记录准备发出的 `effectId`、`gateRef`、核验摘要和截止时间，再发送一次 `start`。不能只靠 `core.ts:124–128` 接受的历史 `done` 动作。截止时间不超过授权和本次准备的有效期。时钟差无法核实就不开始。
4. **执行机领取。** 首先查本地回执。同一 `effectId` 同一绑定只回已有状态，换参拒绝。核对准备号、绑定、当前连接、期限、停止标记和实测事实，网络中断或变化则不开始。最后同步事务占用一次 `effectId` 并写 `accepted`，再唤起原代码 AI。到真正发送指令前若又需要等待会话、额度或人批准，退出本次准备，核实未启动后再过 Gate。不能把获准的提示排在不知何时才结束的旧会话后面。
5. **交给原作者。** 从作者记录取原线程和 provider，明确指定无凭据目标地址、完整提交号、完整分支和唯一动作。推送指令不允许顺带上线，部署指令不允许重推。严格续接失败就停。`packages/coders.ts:279` 会传 `freshSessionPrompt`，而 `../providers/claude/herdrProvider.ts:274–318` 在历史丢失时可能用相同 ID 新开。给 `../providers/types.ts` 的 `ProviderRecoveryInput` 增加内部可选 `requireExistingSession`，默认保留旧行为。开启时 Claude 缺历史、原轮仍忙或恢复失败就拒绝，Codex 在 `../providers/codex/provider.ts` 的 `startTurn` 前核对恢复的线程和目录。不能保证原会话的 provider 不报 `strictResume`。只删回退提示不够。
6. **核对外部结果。** `accepted` 只代表已占用，`running` 代表观察到执行，`ended` 只代表执行者结束。单独再读刚才那个地址的分支及实际部署证据。只有观察事实才能更新交付结论。若模型先推、目标变动、实际影响超出范围，立即停后续，报告已知和未知。只能说“远端出现了该提交”，不猜是谁推的。全权限 AI 仍可能不听交代，最后核对和真正执行之间仍有时间差。

### 4.3 三种路径分开核对

| 准许范围 | 推前 | 推后 |
| --- | --- | --- |
| 仅推送 | 已确认该目标不会触发上线 | 核同一地址同一分支等于候选，结束 |
| 推后自动上线 | `trigger=auto`，必须有对应环境的上线许可。首次派修改前另做风险告知 | 只查该提交触发的流水线和实际服务。没找到、找到多次无法区分，报告“推上去了，没核实到这次上线”，不补部署 |
| 需要另行上线 | `trigger=manual`，推送与部署各有单独 `effectId` | 第二次准备按推后目标 `oid` 核对远端。推前基线仅留历史。目录打包还须 HEAD 正好等于候选，要打包的那几处没有没提交的文件（没跟踪的也算），打包范围里的路径在这一版里都有。范围外没提交的不挡，出卡时列给主人看。被 git 忽略的文件不查 |

自动上线不明时按有风险处理。没核清触发方式及环境，不能进入推送准备。正式和测试环境分别核准。`profileRev` 绑定经主人认可的项目确认办法和环境，变化就重新核对。部署凭据留在执行机现有的本地登录中，不经中枢传递。首个 `release` 适配器只读已登记的流水线、版本地址和约定行为，拒绝模型给的任意命令或地址。区分请求已受理、流水线结束、实际版本命中、原问题验证通过。只能核到哪一项就写到哪一项。

## 5. A3 必做的恢复逻辑，A4 集中验证

### 两份记录，各管一件事

- 中枢从 `xuanwu.db` 的交付记录按 `effectId` 找回原机、原尝试、原动作和预期事实，启动时在 `Jobs.recover()` 之前恢复这些关联。现有 `nodes.json` 和 `acts.json` 有最近 500 条的限制，`core.check` 查不到还可能返回 `not_done`，都不能当作没执行的证据。
- 执行机在传给 `openHands` 的私有 `dir` 内开 `delivery-receipts.db`，本机直跑也用同一实现。表 `effect_receipts` 以 `effect_id` 为主键，存 `binding_json, facts_digest, gate_ref, state, stop_requested, stopped, started_at, ended_at, updated_at, receipt_json`。只存脱敏关联和证据索引。消费成功、停止及结束先落库再回包。并发重复请求用唯一约束和条件更新处理，不能先读后无条件覆盖。写库失败不启动，禁止按最近 N 条截断未核清的记录。
- `status` 与 `stop` 都接收 `Binding`，答 `Receipt`。查不到、库损坏、只有领取记录、进程身份不明都不能返回“从未做过”。`notStarted` 只用于明确拒绝且持久记下未启动的情况。停止先落禁止启动标记，即使 `start` 尚在路上也保留。已启动调用原 `Running.stop()`，仅确认退出才写 `stopped=true`。已发出的操作仍查结果。

### 断在哪就从哪查

| 故障点 | 中枢下一步 | 禁止做的事 |
| --- | --- | --- |
| 只读查询超时，或准备号过期且尚未发 `start` | 原机重新查，重新核对 Gate 和期限 | 沿用旧准备号或换机器 |
| 已记发出意图，发出前后中枢崩溃、回包丢失 | 按旧 `effectId` 查 `status`，再查远端、流水线、运行版本。若没有可靠事实，保留未知并告知主人 | 重发 `start`、换编号再试、把断线当失败 |
| 节点仍在运行或有未确认事件 | 重新订阅原 `nodeRef`，查回执。只补结果，合并重复事件 | 把 hello 的 `active_runs` 当成功或把缺席当未启动 |
| 节点重启，旧会话、日志或回执丢失 | 先核实原进程和外部影响。无法证明已停则继续占位。原机不可达显示最后可见时间 | 启动 `AGAIN`、在本机重做、用新会话补做 |
| 断线期间停止、撤授权或撤节点 | 中枢先冻结后续，在线就发停。仍配对的原机重连先停后查。设备已撤不能再向它发请求，报告未确认及可能影响 | 把撤设备当作对方已经退出，或自动重新配对 |
| 旧版回信、同一动作重复结束 | 比对设备、`deliveryId/rev/attemptId/candidateId/effectId`，旧回信只记历史。发现意外影响另行告警 | 更新新候选、再次扣额度、自动覆盖新结果 |

在 `Nodes.joined` 分流，交付动作不能落到 `again()` 的普通重送。节点不能让这类活经过 `core.job` 的 `lost` 推断、`code.ts:261–276` 的自动续做、`watchCode.retry` 或 Issue 的额度退队重派。中枢本机没有网络，重启也走同一条查询路径。Gate 对应动作的 `check` 读交付协调器核实后的证据，不能把“已开工”当“已推好”。普通任务保留原有重送考题。

## 6. B3 等下一版和接手写入

- `remote/ear.ts` 显示的是查看时的分支。`sessions.ts:191–213` 判断不忙还可能因为打断或一段时间没动静。`remote/remote.ts:65–67` 远端断线时列表可能为空。三者都证明不了新版本已提交，也证明不了没人写。跟版记录设备、本人会话及轮次、真实目录、分支、文件、起点提交和截止时间。靠指定文件实际发生的提交与会话证据确认归属。证据不足给候选让主人点，不能用 Git 用户名、时间或同目录猜。
- 看 B 时又来了 C，保留 B 的结论并标明 C 未看。只查约定的版数。到点失联要说“看不到”，不能说“没有提交”。读会话要沿用目录限制和脱敏规则。主人的会话内容是材料，不给玄武新增权限。
- 只有明确交接才另开**写入**对话。确认原轮停止，保存会话轮次、HEAD、完整 `dirty` 清单及文件归属。每步前再比对，把自己上一轮的已知改动纳入新基线。本人又说话、同文件混改、目录或提交变化不明，立即暂停，保留现场。不往原会话送话，不代点批准。

## 7. 隔离考题和命令

沿用 `packages/node/resend.test.ts:34–49` 的 `bench + Door(port:0) + startNode + 假 Coder`。把中枢、近端、远端、远端 Git 裸仓库和假上线服务放在不同临时目录。仅测试夹具可创建提交或更新假远端，执行机代码只读。测试计数器分别记录模型启动、推送、另行部署、自动流水线、查询及通知次数。

| 新考题文件，均在 `packages/node/` | 至少构造这些反例 |
| --- | --- |
| A1 `inspectTarget.test.ts` | 当前目录是 C，点选 B 只看 B。短号冲突、目录被禁止、对象不全、节点不支持只读。可写执行器调用 0 次，工作区不变 |
| A2 `workingFiles.test.ts` | 接手和复测用的那份：内容同大小同时间、仅暂存区变化、删除、未跟踪、同文件混改，分别验证失效和不误报 |
| A2 `handover.test.ts` | 空仓库、新提交太多、提交被退掉或改写、带过私钥后来又删掉的、整个目录没提交的、主人自己忽略的、打包范围跟目录互相套着、不让看的目录。断言列得出提交和文件名，看不了的不答 |
| A3 `remoteFacts.test.ts` | 读写地址不同、两个推地址、敏感地址、查询失败与首推、P 后接 B、合并侧支、远端回退、清洁的错误打包目录、遗漏的忽略文件 |
| A3 `deliveryRun.test.ts` | 并发重复启动、准备后撤权、过期、Claude 丢历史、换目标、推即上线任务缺失。断言拒绝时启动次数为 0，自动上线路径另行部署次数为 0 |
| A4 `deliveryRecovery.test.ts` | 上表每个断点均在本机和模拟远端注入。额外测超过 500 条、旧设备同名重配、旧能力晚到、错误设备的事件、停止先于启动。每个动作最多启动一次 |
| B3 `handoff.test.ts` | 提问停下、作者不明、无关提交、跟版中再提交、断线空列表、本人回到原会话。断言不误判、不插话、停后不再派写入 |

以下命令在仓库根目录运行。新增文件按当步选，不能把“没匹配到测试”当通过。全量命令用于上述文件都已创建之后。不要启动真实玄武或调用真实代码 AI。

先在同一终端按[总纲](README.md)定义 `xuanwu_v3_test`。类型检查也按总纲比对基线。

```sh
xuanwu_v3_test ./src/core/packages/node/inspectTarget.test.ts
xuanwu_v3_test ./src/core/packages/node/ ./src/core/packages/code.test.ts \
  ./src/core/packages/codeWatch.test.ts ./src/core/packages/coders.test.ts \
  ./src/core/packages/issues/review.test.ts ./src/core/packages/remote/remote.test.ts
```

A4 另在获准的隔离 Mac 和 Linux 上，以同一提交、临时 HOME、专用测试配对和假执行器跑一次中枢与节点分机验证。只断测试连接，只销毁测试实例。保留脱敏后的原始目标、实际目标、动作编号、回执顺序、外部计数和最终结论。单机上的两套目录只能证明模拟跨机通过，不能代替两台机器。
