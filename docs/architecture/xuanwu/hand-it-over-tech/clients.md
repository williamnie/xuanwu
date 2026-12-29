# 三端怎样看同一件事、处理同一个决定

按 [产品第三版](../hand-it-over.md) 第 1、3、4、5、7 至 12、14 至 16 节实施。代码基线为 `0be350cf`。本章写的是施工方法，标明“新增”的接口、字段和测试在基线上都没有。实施时先交考题，再交实现。每个小步带上能用的三端入口，不把手机和桌宠全留给 A4。

## 先认清现在的三条路径

下文的 `core/` 指 `backend-ts/src/core/`，`appContract.ts` 在 `backend-ts/src/app/`。仓库里还有旧版 HTTP 服务，给旧服务加路由不会让新玄武收到请求。

| 现有入口 | 现在实际怎么走 | 本次改在何处 |
| --- | --- | --- |
| 本机网页 | `web/server.ts` 的 `GET /api/state` 与 `GET /api/events` 都给完整 `State`，`web/page.ts` 渲染 | `web/state.ts` 带摘要，`homeRows.ts`、`home.ts` 用聚合结果。保留原 `State.waiting` 数组给关口卡 |
| 手机、桌宠 | `app/door.ts` 处理 `/api/app/`，`app/feed.ts` 的 `feedOf` 供快照和事件共用 | `GET feed`、`GET events` 保持现有合同。给 `status` 加可选版本，另按需取事项 |
| 看板 | `packages/issues/issues.ts` 的 `board`、`detail` 和 `packages/issues/phone.ts` | 网页 `GET /api/page?id=issues&item=12`，设备 `GET /api/app/issues/12`。继续提供正文、过程和既有操作，另读关联交付 |
| 自有会话 | `packages/remote/remote.ts` 的 `page.show`、`phone.ask`，执行机 `packages/remote/ear.ts` | 网页 `GET /api/page?id=remote&item=…` 只读，`page.press` 目前直接拒绝。设备已有 `GET /api/app/agent-sessions/:id` 和 `POST /api/app/agent-sessions/:id/messages` |

当前四个不同的算法都得测。网页 `waitingCount` 加总待点卡、问答和 `needs_user`。设备 `feedOf` 加总 open 与插件决定卡，可能算进倒计时，而 `issuePhone.cards()` 恰好返回空数组。手机 `ThreadController.waiting` 又在本地数 `decisions + questions`。桌宠 `web/pet.js` 的角标数 `cards.length + urgent.length`。只修一个数字，点开就会看到另一批内容。

## 按步骤施工

| 步 | 先写一条能失败的考题 | 本步交给用户的最小范围 |
| --- | --- | --- |
| A1 | 指定 B，开审后目录前进到 C。三端都只能写“看的是 B” | 选已有提交、独立看、看依据。单机、无手机、无 Issue 也能用 |
| A2 | 对话与看板各交同一类修复，故意缺一项必验，两边都不能报好 | 共用要求、进度、未验、纠正入口，不给旧提交的结论换标题 |
| A3 | 同一张推送卡两端同点，再试远端前进、混入别人的提交 | 展示批准范围、结果和核不清的部分。设备确认，网页指路 |
| A4 | 同一任务有 T、Issue、J、两张批准卡，重连后仍只有一行且两张都能办 | 补齐历史映射、数字、跨端消失、断网重启与真双机证据 |
| B1 | 今天需本人转交，转交后改为等人复测，三端同时挪行 | 我的待办、稍后、下次看和最晚报告 |
| B2 | 两台机器有同名项目，网页给其中一个自有会话回话，掉线不重送 | 建议回答、网页回一句、按机器看会话、按项目筛事 |
| B3 | 只有别的文件变了，不能触发看下一版。主人回来继续写，停止接手 | 等下一版、交给玄武收尾 |
| C1、C2 | 旧版反馈不能放行新版。关闭代码插件仍能等待两个字段并起草 | 关联来源、核实进展、到期报告、只看一次、停止 |
| W | 仅本机开第二个窗口，尝试从窗口调用桌宠批准路径必须失败 | 一天试验，可独立撤掉。没有设备授权升级 |

## A1 起共用的投影

### 1. 把读数据和排一行分开

新增 `core/subjects.ts`，入口 `subjectsOf(core, asks, now)`。把读取和纯函数 `projectSubjects(input, now)` 分开测。传同一个中枢时刻和同一批数据给网页、设备、通知。只读已有存储与插件缓存，构造列表时不得访问 Git、节点、模型或外站。

1. 读核心待办、活、`gate.open()`、`gate.grants()`、网页临时请求 `asks.all()` 及交付服务摘要。读取已启用的 Issue 和自有会话插件提供的摘要。缺插件时返回该来源为空，不能把曾经的失败、未确认动作改成成功。
2. 让插件在原数据仍齐全处提供只读摘要。Issue 从 `book` 取 `id/rev/status/job/checking_at` 和显式关联。现在的 `BoardIssue` 没有完整版本依据，`board()` 也只给每个归档栏最近 20 条。会话从 `remote.ts` 取本轮、待回答问题和批准号。不要从翻译后的文案推断。
3. 输入按真实关联分组。关联到同一根待办时用 `todo:<数字>`，无待办依次用 `delivery:<deliveryId>`、`issue:<issueId>`、`job:<jobRef>`。主人或玄武接下一步不改变待办键。待办内有明确父子关系时用根键，子步骤保留自己的操作键。
4. 没有关联的 Gate、网页请求、自有会话各自成行，具名空间如 `action:A31`、`grant:G5`、`ask:<本次实例>:W1`、`session:<不透明定位符>`。网页临时请求会从 W1 重新编号，不能跨重启认领。标题、同名项目、目录相似和时间接近都不能用来拼接。关联冲突保留独立记录，停止有歧义的写入。
5. 先按原请求标识去掉同一问题的重复投影，再把各个仍可处理的请求放进这一行的 `pending[]`。每项保留自己的键、版本、原始卡号或问题号。只有来源明确指向同一问题、回答范围一致，才共用一份答案。跨多件的同一问题可打一张问答卡，列出影响的各件，角标仍按事项计。不同收件人、批准对象、操作、候选、环境不得合并。
6. 列表只排当前一行。详情可列并行分支、历史尝试、各自未决项。后来补上关联导致根键变化，下一份快照删除旧行、加新行。旧操作不自动转交新键，返回冲突让人重看。

### 2. 算谁接下一步

先剔除已撤回、过期、已答、旧要求下的请求。读 B1 的稍后记录，单独藏起匹配依据的那一项。剩余并行事项取下表第一个命中的归属。只有被搁置的问题时保留在稍后清单，不伪造一条在办的工作。截止报告或新的紧急情况另有请求键。

| 新视图字段 `next` | 命中条件 | 首页落点 |
| --- | --- | --- |
| `decision` | 有要求本人回答的真实问题、阻塞决定、`needs_user`、待批准动作、待批准授权、本人会话的有效问题或权限请求 | 要你定 |
| `owner` | 下一步须本人动手，例如签字、转发给小林 | 今天要做。未来、未定日子只放对应清单，不遮住同件当前在办的工作 |
| `agent` | 已排队、执行、检查、补做、核对交付，或待办下一步是 `do_now` | 在弄。排队另标队位 |
| `wait` | 等对方、等时间、`wait_for` 或 `check_at` | 在等，写明下次何时看 |
| `null` | 已交回、已停止，或暂无可展示的下一步 | 结果、历史、待定或稍后分区。保留现有 Issue 状态 |

- `counts.waiting` 等于当前 `next=decision` 的不同根键数。先算全量，再筛项目、截前三张。用户手动收起气泡不减数。`counts.today` 数当天及过期未结的本人事项，`counts.running` 数在办的根，`counts.queued` 是其中还在排队的数。
- 有具体卡代表同一阻塞原因时，不能再把 `needs_user`、`ask_owner` 补成第二个问题。只有明确对应的那张卡被稍后时，这个同源占位也要藏起。另一张仍然有效的批准还在，角标仍为 1。
- 只求报告、问能否发布、只让修且没问推不推，交付后的可选建议算 0。明确交代“看完有要我定的告诉我”且确有分歧，或“修好问我推不推”，交付证据和未决项同时保留，算 1，直至回答或取消。决定不发可以结案，决定发仍走授权。
- 自动倒数、按住、定时动作本身不算决定。原有倒数照旧显眼并可取消。失败要及时给出情况，只有确实需要做选择才算一件。查不清用 `uncertainReason` 附在原行，不能当没变化、已停止或第五种归属。
- 每次改变后调 `core.changed()`。跨天、稍后到点、权限到期也要让订阅更新，使用服务已有时钟与唤醒，不靠客户端正开着。投影版本只随可见事实变化，不能因为传入新的 `now` 每秒刷新。

### 3. 约定三个不同的版本

- `rev` 是要求版本。`deliveryId` 是交付身份。详情按 `attemptId/jobRef/nodeRef/candidateId/effectId` 回到对应尝试、提交或未提交快照、对外结果。没有的留空，不能拿上一轮补齐。
- `version` 是后端重算的不透明操作版本。根行和每个未决项分别生成。覆盖目标身份、要求、候选、批准范围、实际问题与选项、当前可操作状态、到期或撤回等影响这次选择的事实。无关的进度文字不影响另一张卡。它不能替代执行前复核。
- `snapshotVersion` 只用于重新读取。关联、排序、文字、状态、未读结果或稍后变化都要能触发刷新。不能当作可比较大小的时间戳，也不能当批准凭据。

## 新增接口和兼容方式

本机前缀 `/api`，配对设备前缀 `/api/app`。下表后缀两边相同，权限按入口单独判断。响应带 `Cache-Control: no-store`。只传脱敏的显示数据和可操作引用，禁止把核心库行、原始命令环境、含凭据的远端 URL 或网页设置快照发给设备。

| 方法和后缀 | 新增行为 |
| --- | --- |
| `GET /subjects` | 返回 `{snapshotVersion,counts,rows}`。含未决事项、在办、在等与近期结果。B1 支持 `?view=today`、`upcoming`、`undated`、`snoozed`，B2 支持 `?project=<项目绑定标识>`。筛选不改变全局数字 |
| `GET /subjects?key=<编码后的键>` | 返回 `{snapshotVersion,row}`，按当前身份取详情。有 Issue 可用其键定位所属根，回传规范根键。找不到或不可见返回 404 |
| `GET /subjects?key=…&view=commits` | A1 只对本人可见会话或已绑定项目开放。调用 `inspectTarget` 的 `local` 读取 `recent`，返回 `{subjectKey,version,commits:[{sha,title,at}]}`。限最近一页，完整 SHA 作值，短号只展示。读不到说明原因 |
| `POST /subject` | 严格按下面的 `op` 白名单收 JSON。只做业务入口，不提供通用调用工具或批准的选项 |
| `GET /subject-receipt?requestId=…` | 只查询当前浏览器或设备之前那次写入。找不到返回 404，不能推断外部一定未做 |

列表行示意。示例键、版本、标题和数据均为演示用值。新增事项对象内部统一用下列字段，既有 `app.v1` 的蛇形命名保持原样。

```json
{
  "snapshotVersion": "s-12",
  "counts": { "waiting": 1, "today": 0, "running": 0, "queued": 0 },
  "rows": [{
    "subjectKey": "todo:41", "version": "v-7", "next": "decision",
    "title": "导出重复", "summary": "已提交，等你定要不要推",
    "todoId": 41, "deliveryId": "d-9", "rev": 2, "issueId": 12,
    "pending": [{
      "subjectKey": "action:A31", "version": "v-9", "cardId": "A31",
      "kind": "approval", "question": "把检查过的两个提交推到测试分支？",
      "expiresAt": null
    }]
  }]
}
```

`todoId`、`deliveryId`、`rev`、`issueId` 和项目绑定按实际关联可空。行可带 `uncertainReason`、`result`、`watchSummary`。普通问题 `kind=question` 可用 `choices:[{id,label}]`。批准项另有原卡 `updated_at`，不能把两套按钮混用。新字段的时间点用 UTC 毫秒，日历日用配置时区的 `YYYY-MM-DD`。原卡和 SSE 上的 RFC 3339 时间保持原格式。

### 每次写入发什么

下例是三个独立请求。普通回答用具体问题键，稍后用具体卡键，待办编辑用待办键。新建待办用 `todo:new` 与版本 `"0"`。客户端首次操作生成随机 UUID，网络结果不明时保留同一个编号。

```json
{"subjectKey":"question:q7","version":"v-4","requestId":"320af433-4283-4c7c-a850-955b5f37084a","op":"answer","choiceId":"gateway"}
```

```json
{"subjectKey":"action:A31","version":"v-9","requestId":"b96ba288-1799-4703-988d-503c46830266","op":"snooze","until":1798448400000}
```

```json
{"subjectKey":"todo:41","version":"v-7","requestId":"82bc9cb4-dd35-4040-ab27-3644348ca159","op":"todo","patch":{"op":"edit","day":"2026-12-29","remindAt":null}}
```

| `op` | 额外字段 | 服务端只做这些事 |
| --- | --- | --- |
| `review` | `sha`、`requirements`，可选 `requestedAgent`、`baseSha` | 会话或目标键反查绑定，核所选完整 SHA，合并提交先让主人选比较基线。服务端组装 [OpenInput](delivery.md)，调用 `delivery.openReview(input)`，回 `deliveryId,rev` |
| `feedback` | `text` | 关联原结果保留旧证据，说明哪项不对。指令涉及新修改时交回交付服务处理新要求，不能让只读评审原地变可写 |
| `prepareEffect` | `kind` 为 `push` 或 `deploy` | A3 仅配对手机、桌宠能从已交付结果请求下一步。先核当前候选和允许范围，交给交付服务出具本次决定。该请求不代表授权，不直接执行 |
| `answer` | `choiceId` 或 `text` 二选一 | 问题仍有效才接受，按服务端选项还原原话，连同绑定的事项交给主脑一次。不要把“同意”文字当作 Gate 决定 |
| `todo` | `patch` | 调 `changeTodo(subjectKey,version,patch,requestId)`，省略保留、显式 null 清空。创建、编辑、完成、转交、删除按待办章节校验 |
| `snooze` | `until` | 调 `snooze(subjectKey,version,until,requestId)`，null 表示提前取回。超期、已处理、自动倒数拒绝 |
| `replySession` | `text` | B2 复用自有会话送话路径。收到了送话请求不等于目标会话已读 |
| `takeover`、`watchNext` | 前者 `instruction`，后者 `path,baseSha,reportBy` | B3 仅对已核实的原会话开放。目标文件须在允许的仓库内，拒绝绝对路径、越界和替换后的目标 |
| `checkNow`、`stop` | 无 | 在跟进详情分别调 `checkNow(subjectKey,version,requestId)` 或 `changeTodo(subjectKey,version,{op:"stop"},requestId)`。不拿这个操作代替停止正在跑的 J |

使用严格的逐操作校验。缺字段、多余的主机、目录、设备身份、授权开关或不认识的操作都拒绝。网页接入 `web/server.ts` 现有身份检查之后，单独拆出 `web/subjectRoutes.ts`，保留原 POST 只收 JSON、Host 与同源检查。设备在 `Door.route` 内接入，查询串从 `new URL(request.url).searchParams` 读，保留请求体大小限制和读完请求体后再次验设备。节点、外部窄凭据、带 Origin 的设备请求都不能进入。

### 处理双击、断网与两端同点

1. 在原身份下查总纲的 `owner_requests`。身份来自 `Browsers.owner` 或 `Devices.owner`，加浏览器、设备命名空间，绝不从请求体取。相同编号先核对操作、键、版本和规范化请求内容。完全相同返回原收据，不能先用新版本拒绝上次成功的重试。编号复用但内容不同返回 409。
2. 新编号仍需竞争同一个业务对象。按具体操作键和版本原子核实还未处理，先占位再异步执行。两个设备的编号不同，只有一个能消费同一个问题或批准。不要先 `await` 外部调用再设已答标志。业务服务已接管编号时，接口层不再插入第二次。
3. 返回 `{requestId,state,subjectKey,result?}`。200 的 `applied` 只承诺这次命令已受理或落账。202 的 `pending` 等原请求，`unknown` 要核查原动作。409 的 `rejected` 可带 `stale_version`，刷新后明确显示已处理、变更或过期。未认证 401，越权 403 或沿用设备门隐藏路由的 404。
4. 发送前存最少的待核查标记，绑定中枢、当前身份、键、版本、操作与编号。超时、网络中断、服务端异常、重启先查收据和最新事项。不能用新编号重送或因卡片消失报成功。跨存储中断按总纲查原业务记录，查不到就保留不确定。换配对、撤权清理对应缓存并关闭订阅。
5. 离线只读最后一版，标最后一次成功同步时间，允许保留未发送草稿。禁止离线批准、自动补发或重放过期操作。重连先拉完整快照，再开放操作。旧请求的晚到响应不能覆盖切换后的项目、会话或配对。

### 设备同意只走既有入口

`POST /api/app/cards/:id/decision` 保留 `decision`、`expected_updated_at`、可选 `choice_id`。给 `AppCardDecisionRequestSchema` 增加可选 `subject_key`、`version`、`request_id`。新卡或新版客户端处理关联批准时三项一起带。由设备路由翻译成通用三元组。URL 的卡号必须与当前未决项、原卡版本、选项和授权依据逐项相符。

```json
{"decision":"approve","expected_updated_at":"2026-12-27T07:31:00.000Z","subject_key":"action:A31","version":"v-9","request_id":"b71b9e05-2b1c-4f2f-9e3e-1ca94de92162"}
```

- 保留 `Door.decide` 的原卡比对、`press.card` 和插件 `phone.press` 的归属检查。查同一编号的已存收据要早于查现存卡。普通问答不传 `approve`，原有会话批准的 `choice_id` 仍按原工具提供的选项核验。
- 旧客户端处理原有、不依赖新增依据的卡仍走原逻辑。新批准需要完整范围时，不给旧客户端可误点的简化批准。旧快照给出升级提示和只读摘要，服务端对缺少三项的此类新卡拒绝。新版通过事项详情读取真实按钮和原卡版本。被保护的新批准不能经旧 `/api/card` 或插件路径绕开。
- 旧式决定没有请求号时，先验原始卡号与 `expected_updated_at`。用设备身份、卡号、原卡版本和明确选项生成稳定的兼容请求号，仍按业务对象抢一次。原卡已失效又无法确认时，返回过期或待核查，不代选新卡。旧版成功响应仍保留 `ok:true`，未知结果不能向仅看 HTTP 成功码的旧客户端返回成功。
- 同一决定被手机消费，桌宠必须收起，反之亦然。网页只能查看、回答普通问题、拒绝或收紧。真实环境 `press.card` 已拒绝网页同意，保留这道检查。网页设置的既有一次性码流程不拿来批准推送、上线、外发或放权。
- 倒计时照用 `POST /api/app/cards/:id/shown` 和 `app/visibility.ts`。只有真的摆到眼前才回报原卡版本。详情预取、锁屏通知、隐藏窗口、别的设备和旧一轮的回报不能代替指定设备露面。

## A1 至 A4 把结果交回来

1. **网页**　在 `web/sessions.ts` 的会话详情和 `web/runs.ts` 的提交旁放“帮我独立看看”。先做下文 B2 第 2 项的稳定会话定位与版本，A1 不开放网页回话。由 `web/page.ts` 提供网络方法。列最近提交，已明确选定的一版无需再问。展示项目、分支、短号和标题，目标不清让主人点选，无法只读就说明。不会因会话刚停自动开审。
2. **详情**　在 `web/issueView.ts` 的窄栏和独立页共用结果区，先看结论、需要决定的事、逐条依据、没验，再折起过程。保留 `#issues/12` 和 `#remote/…`。直接交代、没有 Issue 的记录从首页或对话按根键打开详情，禁止为跳页补建 Issue。
3. **手机**　在 `mobile/lib/features/session/agent_session_page.dart` 放同一入口，`features/issues/issue_board.dart` 与动态页共用结果内容，先露前三行，可展开全部证据。直接委托同样可打开。桌宠在本人会话气泡给同一入口，普通结果冒几秒，失败和待决保留。
4. **证据**　详情 `result` 按当前要求列原话、候选、各项结论、证据出处和未验部分。程序核实、执行器自述、对方确认、主人手动认可分别标注。必验未过就写“还有一条没验”。只读报告有问题也可以写“看完了”，不能写“已修好”。无提交写实际文件范围，未推、未上线单独说。
5. **A3 批准前**　打开真实范围，写明项目、执行机器、去除凭据的实际目标、分支、远端基线、完整待推提交列表、环境和影响。范围太长可展开，不可只给末尾提交。底下压着的别的提交标明不是这次改的。要上线的列出目录里没提交的文件名，写明不会上线。任何一项不清或变更，撤旧按钮重核。风险知情只决定是否派改动。一次授权和“以后都这样”分开，后者默认不勾，交给现有长期授权关口。
6. **A3 批准后**　仅推、推后自动上线、另行上线分别展示。自动上线显示同一次流水线，查不到不提供补发按钮。情况未知不准推。另行上线先核刚推版本和打包内容。推送和上线交原代码 AI，程序核实结果。断开时显示“已要求停，尚未确认”或“已经发出，正在核实”，不承诺能拦住 AI 自己外发。
7. **A4 对账**　查对话与看板、直接交付与关联待办、多个尝试的逐次历史。需要本人决定时让手机点进去看到同一件，不得因为没有旧式卡就跳到会话列表。使用同一份输入断言网页、设备快照、SSE 更新和通知数字。断掉节点再恢复，核对旧结果没有把新卡收起。

## 端上接线与升级顺序

### 合同和刷新

1. 新增 `backend-ts/src/app/appSubjectsContract.ts` 描述列表、详情、写入和回执，在 `appContract.ts` 注册导出。给 `AppStatusSchema` 加可选 `subjects_version`。原对象多处是 `additionalProperties:false`，只让 Dart 忽略字段不够。保持 `app.v1` 的 card kind、subject type、decision、Issue 六态、会话状态与事件类型不变。
2. `web/state.ts` 增 `subjectsVersion` 和 `subjectCounts`，设备 `status.waiting`、`running`、`queued` 用统一计数。已有 `status.todos` 表示开着的本人待办总数，今天数读 `counts.today`。列表内容变了但数量不变时也更新版本。
3. 设备原流只发 `status`、`feed.upsert`、`feed.remove`。首次连接或重连，先订阅再拉 `feed` 与 `subjects`。取数期间有新版本就丢弃过时结果再取，按连接代次和请求序号防乱序。网页同理响应 `/api/events`。版本变化后刷新已打开的详情，保留输入和焦点，旧按钮暂时禁用。
4. 本步更新 TypeScript 合同、导出 JSON Schema、`mobile/contract/fixtures/`、Dart 模型、往返测试。先发支持所需读取的执行节点，再中枢，后手机和桌宠。按是否有版本字段识别能力，旧中枢仍用原筛选和卡片。已声明支持但请求失败显示过期或加载失败，不能退回去绕开新权限。
5. 旧手机、旧桌宠连新中枢仍能读原消息和原卡，不保证它们会显示新事项或按新办法算角标。三端一致验收要记录三端版本。对版本缺失、版本存在但空列表、数量相同换了一件、旧版夹具分别写测试。

### 手机与桌宠

- 手机沿 `mobile/lib/contract/` → `data/feed_repository.dart`、`data/hub_client.dart` → `state/feed_state.dart`、`state/thread_state.dart` → `features/thread/` 接线。新增独立的事项读取和写入方法，演示仓库也可给固定样例。页面不直接请求。未决标记沿用已有安全存储方式，明确区分 200 与 202。
- 改 `thread_screen.dart` 的角标点击、`matter_drawer_sheet.dart` 的分段数和条目、`thread_flow.dart` 的展示。新版统一按根行渲染，原 Feed 中已被该行引用的卡不再单摆。原批准面板和倒数仍用真实卡处理。按钮用选项 ID 判断，不按中文标题分支。保留动态、对话两个入口。
- 桌宠在 `desktop/pet/main.go` 仿 `Pet.Feed` 增窄方法读取列表、详情、发操作和查收据，走 `hub.go` 原有配对连接。不要给 JS 任意 URL 转发器。保留原 `Pet.Decide`，新版另传完整决定请求，原生层只允许已知字段。Go 必须保留 202 的业务状态，不能只回一个空错误。
- `desktop/pet/web/pet.js` 的角标、面板数字、气泡翻页都改读同一投影。一次一个气泡，按根键定位，内部可选具体动作。切换后重校版本，事件移除即收起。保留紧急批准和倒数的独立显示。旧代码把部分 `choices` 默认当 approve，普通答案须单独走 `answer`。
- `core/app/push.ts` 的 `Pusher.tell` 现在依赖最近非主人对话时间和候选卡数。接入同一投影的通知原因与事件键，分清需要决定、承诺报告、明确等待的结果、失败、个人提醒与倒数露面。普通进度不响，重复事件不响。按钮换版本才有新处理机会，不能因进度刷新反复推送。
- 沿用前台租约和桌宠在用时的抑制规则。网页开着却无法批准时，不能让批准请求无人可见。锁屏只给通用提示与安全定位标识，不送正文、分支、路径或收件人。角标为零的结果通知用一般提示，别把通知数量当成待决数。

## B1 本人的待办与稍后

1. `web/home.ts` 在要你定下方加今天要做，后面依次为在弄、在等、已交回和接手建议。每区取不同根，前三张以外保留总数和展开入口。个人提醒展示在对应行。没有关联的原有提醒保留查看与取消入口。
2. 设备端复用 `mobile/lib/features/thread/todo_sheet.dart` 和 `state/todo_state.dart` 的页面组织。原 `HubTodoApi` 指向旧服务的 `/api/app/todos` 与 complete、dismiss、reopen，新 core 不提供这组路由。新版走事项查询和 `op=todo`，不要把新对象强转为旧 `AppTodo`。动态页露今天前三件，桌宠显示今天还剩几件。
3. 日期、提醒、重复分别提交，`patch.op` 用 `create/edit/complete/delegate/remove`。关联转交的删除要说清 `scope=step|all`。删掉转交步骤不能假装已经发了。主人勾掉或有实际发出依据，才从“你来转交”改为“等小林回复”。自己说给同事的承诺只提建议，不自动建待办。
4. 稍后提供一小时、今晚、明早、下周一、自选与提前取回。按中枢配置的时区和请求有效期计算可选时间。不能越过批准失效时间，不动承诺报告时间。
5. 稍后成功后从三端当前列表移除对应卡，仍可在稍后清单查看。重新出现前先核原事实，已经处理、撤权、取消或变更就不弹旧卡。停用本机计时器模拟“稍后”的新版分支，勿重复调用旧 `decision=snooze`。

## B2 问题选项、网页给自己的会话回一句、项目筛选

先接普通问答。在 `tools.ts` 的 `save_todo` 仅当 `next=ask_owner` 时接受一至三个选项，推荐放第一。没有合适答案才只留输入。选项的稳定 ID 由服务端生成，跟原问题一起存入待办扩展内容或对应交付的剩余义务，改题、改选项就换问题版本。不要复用 `web/asks.ts`，那里是短期设置授权。

回答时在原问题上认领一次。用 `Core.ownerSays(text,channel,key,note)` 送普通答案，key 绑定问题和本轮，note 记录原事项。恢复时按原信键查结果，已收信不再投。主题和按钮标签不能成为新命令。两个设备一边选建议、一边打字，只有先接受的那次生效。自有会话的直接回话和权限请求各走自己的路径。

1. `web/sessions.ts` 保留现有按需加载和防迟到序号，加机器筛选与“在问你、在跑、停着”分组。不能用 `open` 表示正在写，结合执行机实际忙闲与提问。详情明确显示项目、机器、会话和最新一轮。输入草稿按中枢及会话键隔离，切换目标不带过去。
2. 当前 `remote.ts` 的 `keyOf` 只有 `agent:id`，`find` 取首条，不能直接给网页写权限。在会话摘要和详情加可选 `subject_key`、`version`，由服务端定位稳定设备身份、Agent、原始会话和目录。同步修正 `known/latest/seen/notes` 的定位。旧键仅在唯一映射时解析，碰撞或改绑则拒绝，不猜第一台。不要按可重名的设备显示名路由。
3. 用 `POST /api/subject` 的 `replySession`。真实环境必须是仍有效的 `Browsers.owner`、本机允许的 Host、明确同源 Origin 和 JSON。保留无权的 `page.press` 拒绝，不能把网页请求直接透传给 `phone.ask`。不要让请求提供 `cwd`、工具名、批准选项或执行机命令。
4. 从 `remote.ts` 提取网页和设备共用的送话函数。收到后及真正送出前重查本人可见、原机器和目录、本轮仍有效。沿用 `ear.ts` 的 `mine/target` 和 `inspect`。只收非空、最多 4000 字的普通文本，拒绝去首尾空白后以斜杠开头的命令及原规则禁止的控制字符。原话不经模型改写。
5. 以 `requestId` 对应原 `client_message_id`，区分发起身份。登记原 `message_id` 后才向节点交付。原会话忙就等，按当前十分钟上限处理未交出的请求。会话或权限在等待中变了先停，重新打开前核实。已交出的只按原号查 `status`，不能见断网就再发。原 `book.notes` 只留最近 200 项，不能仅靠它做跨重启重放保护。
6. 明确区分未交出、已交出等回执、执行中、等批准、已完成、明确失败。原有 `handed` 后只有确定没有接收才允许按原逻辑继续等待，失联或缺少记录不能当明确未送。核不清保持待核查，不新增旧 App 不认识的会话枚举。
7. 正在等批准时指向手机或桌宠，禁止把网页答案映射为 `do:approve`。原 AI 可能按主人的账户权限执行普通话里的要求，输入处写明。非 herdr 的 Claude 可能重开才看见。玄武派出的任务在同页标出所属事项，输入送给玄武并绑定该事，不向工作会话插话。
8. `web/board.ts` 增项目筛选，按已登记绑定而非名字匹配，未绑定归“别的”。选项记在当前中枢下，失效回全部。筛选覆盖在等、当前执行、归档查询与明确关联的自有会话，分页先筛后截。保持旧网址、原六栏与拖动。过滤状态下不能用局部下标重排未展示的队列。

## B3 与 C1、C2 把等待说清楚

- B3 把“看已有提交”“等下一版”“接手修改”做成不同操作。跟版展示目标文件、基线和到期点。只动了别的文件继续等，作者不明让主人选。只审过 B 就写 B，后来 C 未审明示。到点无新版也报告并结束本次等待。
- 接手只接已停下的可辨认改动，另开工作会话。有人恢复写入就停止后续写入并报告已动范围。停了半小时的建议只在首页静默展示，不能自动接受。选中提交的只读查看不受此限制。
- C1、C2 的初始交代来自对话，不造填写流程的表单。详情读 `watchSummary` 的 `mode,waitingFor,sourceLabel,lastSuccessAt,lastObservation,nextAt,reportBy,finishWhen,unavailableReason`。区分一次、持续、周期、下一版、只能提醒。看不到时写清上次成功时间，不能显示“无变化”。
- “现在看一眼”只核查一次。“停”结束后续跟进，迟来的事件不能复活。消息确认只改变证据和下一步，不能产生正式发布许可。手工转交、原任务跟进和最后结果共用一行。非代码事项不要求仓库、Issue、Agent 或手机。

## W 一天试验

1. 仅在中枢同机试。检查 `desktop/pet/hub.go` 的 `webURL()`。已配对且确认同机时默认指向 `coreWeb`，未配对可能返回旧服务 3008，不能直接拿返回值开窗口。试验用隔离实例的实际回环地址，不要指向日用实例或把设备口当网页口。
2. 在 `main.go` 现有 `mygo.NewWindow` 之外单独持有普通窗口，重复打开只聚焦，关闭不退出桌宠。复用现有页面、浏览器登录与原路由。只允许指定回环来源，外部链接交系统浏览器。不得拼接配对串、转发 bearer、开放新端口或替页面自动登录。
3. 先验证全局 `mygo.Bind(Pet{})` 是否会把 `Decide`、`ReplySession` 等桥接方法暴露给第二窗口。无法隔离就停止嵌入，退回原来打开浏览器的方式。批准仍在桌宠小窗完成。网页只能使用原有网页权限，不因在壳里就获得设备身份。
4. 在 Mac、Linux 分别记录中文输入法候选与回车、粘贴截图、拖放、缩放、关窗重开、菜单与程序坞表现。做不到的记未验。一天结束比较原流程多按几下、少切几次、是否愿意再开。此步不做窗口二、窗口三、`/api/desk/`、远程代理或新凭据。

## 每步的验证与收尾

先在同一终端按[总纲](README.md)定义 `xuanwu_v3_test`，从仓库根运行对应小组。以下是实施时的命令，文档阶段没有执行。新测试文件先建再跑。所有中枢测试用临时目录、假模型、测试凭据和空闲端口，不能操作日用中枢。使用 `startLab({dir,home,port:0,doorPort:0,…})` 及假 `sites`。涉及真实鉴权分支时用测试里的假研究器和临时浏览器、设备，不能靠试用模式证明真实网页不能批准。

```bash
# A1 起，先增加纯投影和接口用例，再跑相关回归
xuanwu_v3_test src/core/subjects.test.ts src/core/web src/core/app
xuanwu_v3_test src/core/packages/issues src/core/packages/remote src/core/packages/node
# 类型检查按总纲记录全仓旧错误和新增差异

# 合同有变更才重新导出，核对生成文件的差异
(cd backend-ts && bun --no-env-file run scripts/export-app-contract.ts)
(cd backend-ts && bun --no-env-file run scripts/export-app-contract.ts --check)
xuanwu_v3_test src/app src/http/app
(cd mobile && flutter test test/contract_fixtures_test.dart test/feed_state_test.dart test/thread_screen_test.dart test/issue_board_test.dart test/agent_session_page_test.dart test/todo_sheet_test.dart)
(cd mobile && flutter analyze && flutter test)
(cd desktop/pet && go test ./...)
xuanwu_v3_test ../desktop/pet
```

- 最小夹具应含同根的两张授权、同名不同事、只有 Issue 的未决、已交付仍有决定、本人转交、纯建议、倒数与权限到期。交换设备点击顺序，分别断在写请求前、受理后回执前、执行机失联、重连后旧事件迟到。断言实际调用次数、三端行键和角标，不能只断言响应成功。
- 补网页旧式强行同意、伪造跨站请求、设备撤权、跨身份查收据、会话同号不同机器、同编号改正文、过期后回放的拒绝用例。保留 `remote.test.ts` 中原有网页通用操作拒绝测试，另测新窄入口。
- 改网页前完整读 `docs/design-system/README.md`、`spec.md`，复用样式与组件，补中英文字。只检查本次改的页面，浅色、深色、420 像素宽各看一次。上面的网页测试含 `page.styles.test.ts`。拆分接近 600 行的文件时先保持原行为，不能继续把路由堆进 591 行的 `web/server.ts`。
- 改 App 前按 `mobile/AGENTS.md` 读 ADR、对应设计稿和 README。用手机自己的令牌、助手名和语言。核对夜、晨、小屏、大字体与截图，确认后按规则运行 `(cd mobile && flutter test --update-goldens --tags golden)` 并复跑。真 Android、真桌宠、Mac 与 Linux 断网重连另列结果，不能用组件测试代替。
- 后置项保持原样。整套导航和文案改版、早晚交接、网页新开或叫停自有会话、专门的 GitHub 插件、工作树并行不在本章实施范围。
