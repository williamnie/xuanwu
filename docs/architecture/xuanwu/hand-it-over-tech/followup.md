# B1、B3、C1、C2　待办、接手和跨天跟进

本章对照 [产品稿](../hand-it-over.md) 第 1.3、3.10、4、5、7、12、15 节，代码基线是 `0be350cf`。下文列出的新字段、函数、考题都是设计，还没有实现或实测。路径从 `backend-ts/src/core/` 算起。三端入口和列表见 [客户端章](clients.md)。

完整顺序按[总纲](README.md)，B2 见客户端章。每包先提交考题，再提交实现。B3 要等交付章的只读检查、写入派发和执行机核对能力可用。C1 的非代码路径建立在 B1 上，C2 复用 C1 的来源和事实。别让没有安装代码插件的人必须先登记仓库。

## 先读这几处

| 现有文件 | 现在的行为 | 从哪里接入 |
| --- | --- | --- |
| `db.ts`、`core.ts` | `Store` 打开 `<dir>/xuanwu.db`，`tx` 是同步写事务。中枢已有 `tick()` 和 `nextAt()` | 在原库增量迁移。一个时钟，一条唤醒路径 |
| `tools.ts` 的 `save_todo` | 省略 `next_at` 会写空，再调用 `voidForTodo`。只更新进度就可能丢闹钟 | 把字段合并和排钟抽成服务。改工具参数、说明和 `role.md` |
| `alarms.ts`、`stop.ts` | `from_todo` 只能区分两类。单停撤该待办所有钟，全停保留预写的文字提醒 | 增加用途，只有关闭整件事才批量撤钟 |
| `view.ts`、`sort.ts`、`core.ts` 的 `patrol` | 上下文只列前几件，分拣只看最近 20 件，巡视找没排钟的开放待办 | 分开主人清单与自动跟进。事件按来源直接查关联 |
| `packages/remote/{ear,remote}.ts`、`packages/sessions.ts` | 会话列表有时间、数量限制，忙碌检测有超时。能回话和文件归属是两回事 | B3 用服务端会话身份和执行机当前事实，不能把缓存列表当写入许可 |
| `inbox.ts`、`loop.ts`、`turn.ts`、`gate.ts` | 信按 key 去重，重启会放回 taken。主人回合或 `followsUp` 会影响能否直接改动 | C1 保留消息来源。观察数据不能自己变成主人指令 |

建议新文件放 `followup/`。B1 拆为 `todos.ts`、`time.ts`、`schedule.ts`、`snooze.ts`，B3 用 `session.ts`，C1 用 `sources.ts`、`events.ts`，C2 用 `watch.ts`。按需要拆分，单文件不超过 600 行。存储迁移放一处，每包只加当包要用的字段。

## B1　我的待办和玄武的承诺

### B1.1　旧库能直接打开

沿用 `Store` 的 `pragma_table_info` 检查。新装、旧库走同一份迁移，在一次 `Store.tx` 里先加列、再回填、最后建索引。只拼代码里固定的表名和列名，值都用参数。若迁移失败就回滚报错，不删库、不带着半套列启动。下面未写默认值的新增列都允许 NULL，默认 NULL。

| 表 | 字段与类型 | 写入规则 |
| --- | --- | --- |
| `todos` | `rev INTEGER NOT NULL DEFAULT 1`、`version INTEGER NOT NULL DEFAULT 1` | 前者记主人第几版要求，后者给行更新做并发校验 |
| `todos` | `who TEXT NOT NULL DEFAULT 'agent'` | `owner` 轮到主人亲自动手，`agent` 其余。原 `by_owner/by_name` 仍表示谁交代的 |
| `todos` | `day TEXT`、`day_end TEXT`、`remind_at INTEGER`、`repeat_rule TEXT`、`repeat_anchor TEXT` | 主人的日历日、可选日期范围末日、响铃时刻、重复方式、首次排定的日期 |
| `todos` | `remind_local TEXT`、`remind_zone TEXT`、`nudge_day TEXT` | 重复提醒的墙上时间 HH:mm、IANA 时区、这期已显示过三天未动提示的日期 |
| `todos` | `owner_step TEXT`、`owner_step_at INTEGER` | 关联转交步骤的 JSON 和主人最后一次调整本步的时间。独立个人待办没有 owner_step |
| `todos` | `report_by INTEGER`、`reported_at INTEGER`、`finish_when TEXT` | 最晚答复、该次实际写入答复的时刻、整件事完成条件。原 `next_at` 专供自动复查 |
| `alarms` | `purpose TEXT`、`todo_rev INTEGER` | 新钟区分 `check`、`remind`、`report`。无用途的独立老钟保持原行为 |
| 新表 `snoozes` | `subject_key TEXT PRIMARY KEY, basis TEXT NOT NULL, until_at INTEGER, version INTEGER NOT NULL DEFAULT 1` | 实际问题或卡的键，当前决定所依赖的事实，延到几点，本行版本。空时间代表已解除 |

- 保留 `todos.id` 数字，内部举例用 T7 表示 id=7。沿用 `state=open/stopped/done` 和 `next_kind`。老 T 一律归玄武。别把 `by_owner=1` 迁成个人待办，别从标题猜关联，别从旧 `next_at` 推导给主人响的时间。
- 仅首次加 `purpose` 时回填能认准的旧钟。查 `alarms.todo=todos.id AND from_todo=1 AND say IS NULL AND at=todos.next_at` 的活动钟，置为 check，记当前 rev。同 T 多个同刻钟保留原暂停语义，选一个，其余同刻重复作废并记流水。时间对不上或孤立的活动自动钟先暂停并记待核查，阻止直接通过 `resume(R)` 绕开核对。已失效的不复活，独立提醒不变。
- 先检查是否存在尚未消费的旧闹钟信。遇到过期或冲突的旧排程先核对并提示，不自动补出一个能派活的钟。用迁移前后两次打开的快照确认没有多建提醒。
- 建 `todos(who,state,day)`、`snoozes(until_at)` 索引。在 `alarms(todo,purpose)` 上建部分唯一索引，条件为 `todo IS NOT NULL AND purpose IS NOT NULL AND state IN ('set','paused')`。换钟先撤旧钟。同一件可以同时有三种钟。
- 所有落库时刻用 UTC 毫秒，取现在只调 `core.clock.now()`。姓名、文件路径、草稿只保留任务所需部分。不要把原信全文、登录信息复制到请求回执或闹钟里。

### B1.2　共用服务和并发检查

以下是建议的内部调用约定。认证后的 actor 由服务上下文提供，模型和客户端不能自己填。参数解析、返回体和 `owner_requests` 用总纲及客户端章的共用实现。

| 调用 | 参数 |
| --- | --- |
| `changeTodo(subjectKey, version, patch, requestId)` | 新建传 `todo:new` 和版本字符串 `0`，已有传 `todo:<数字>`。patch.op 可为 create、edit、complete、delegate、remove、stop |
| `snooze(subjectKey, version, until, requestId)` | 传具体卡的键。until 为 UTC 毫秒，null 表示提前拿回来 |
| `saveProgress(todoId, rev, expectedVersion, patch, cause)` | 工具、时钟和跟进结果内部用。cause 取自原回合、信或已核实的来源，不能由正文声明 |

用户 patch 可含 `title/day/dayEnd/remindAt/repeat`。关联步骤的 remove 还带 `scope=step|all`。拒绝多余字段，禁止直接写 state、授权、来源或版本。工具另有 `want/known/next/next_step/next_at/look_first/report_by/finish_when`。用 TypeBox 明确表达可空的可选字段，先合并再校验。

1. 先按已认证身份验权限，再查请求回执。相同请求同参数直接返回原结果，异参拒绝。在新建上同样执行，避免断线重试多出两件。模型调用沿用当前信件和工具调用记录，重放同一调用不得再建 T。
2. 在 `Store.tx` 中重新读取实际卡和 T，核对外部不透明 version，再做 `UPDATE todos SET ..., version=version+1 WHERE id=? AND rev=? AND version=? AND state='open'`。只有 `Store.run` 返回 1 才继续。新建走 insert。事务中同时写排程、流水和请求结果，提交后再 `core.changed()` 和唤醒。
3. 老页面提交过期就返回当前事实让它刷新，不替主人重试决定。后台读到结果时如只有普通进展变化，重读、检查该来源和同一等待条件仍生效，再合并本次事实。改口、停止、换目标或版本已经变化时，只留历史，不能重新开放。
4. 主人改结果要求、限定范围、切换版本目标、撤销或重新开始时加 rev，旧审批和未发的旧动作失效，通知 delivery 核对。普通进展、换检查时间、勾掉子步骤只加 version。保存时还在生效的钟必须重新绑定新 rev，不能因改了一句要求失约。
5. 同步事务里不 `await`，不跨库假装原子写入。需要调用插件、停远端、做检查的，先写本库意图与稳定键，提交后执行，重启时按键核对。请求重复时返回原有进度，不重发副作用。

### B1.3　日期和谁该动手

- `day` 是严格的 `YYYY-MM-DD`。用年月日拆分后回算验证闰年，拒绝 2 月 30 日。在 `web/preferences.ts` 的 Settings 增加可选 `timeZone`，未设用中枢 IANA 时区，经 `CoreOptions` 传进来。三端使用同一个今天，禁止按手机本地零点各算一次。
- 在 `time.ts` 用 `Intl.DateTimeFormat(...).formatToParts` 按指定时区取年月日时分。加日或算周一先做日历运算，再按目标时区换回毫秒。别直接加 86400000。遇到夏令时跳过的本地时刻要求重选，重叠时取首次并显示偏移。测试不修改系统时间。
- `day=null` 归没定日子。明天看合同只写 day，不排钟。下周办写下周一及周日，范围内显示“这周内”，过了末日才算逾期。带提醒至少要有归属日，只给时刻就按时区补日期，提醒不能早于归属日。
- 更改全局时区只改变今天、默认输入和显示，已承诺的毫秒不漂移。改日期有既存提醒时，客户端一并提交新提醒时间或明确清除。否则服务端拒绝并告知原响铃时间。只改标题不改时刻。三天未动提示按可见首日与最后一次主人操作日中较晚者计算，在原行出现一次，不额外推送。重排或换期才清 `nudge_day`。
- 独立个人待办由主人直接说或点创建，`who=owner`，可没有 `next_kind`。从聊天中发现主人向别人作的承诺只给候选，主人点了才落 T。既有委托必须转交时，保留原 T，`owner_step` 记录动作、对象、材料版本、完成证据要求和完成后下一步。T 切到 owner，底下无关的自动检查仍可继续。
- 主人要答题用 `ask_owner`。要亲自签字、转发才是 owner。看得到对应决定时先显示决定，否则到日显示本人步骤，再看 `do_now` 或 `wait_for/check_at`。尚没到日的本人步骤不遮住同件当前正在办理的工作。独立个人待办不进 `patrol` 的漏排钟检查或 `view.ts` 自动派活清单。
- `complete` 勾个人待办结束本期。关联的“已发”只完成那一步，记主人确认或核实的原始消息编号，再恢复原 T 到等对方回复。看见主人亲自发出要核对本人、会话、对象和材料，单凭“已发”二字或草稿不能自动勾。
- `delegate` 把当前步骤交还玄武，原 T 变 agent，写下一步并投一封带稳定 key 的信。再次校验是否真能代办，不能替人签字就留给主人。对外动作仍过 Gate，点“交给玄武”没有赋予永久权限。
- 改期不挪 `report_by`。关联步骤 `remove` 缺 scope 就要求选择。step 只取消这一步，返回“转交已取消，接下来怎么办”，设置 `ask_owner`，不能变成等对方回复。all 和删除独立项走停止，保留历史。延后、删除、取消都不算已发。
- 重复个人待办首版支持 daily、weekly、monthly。完成当前项的同一事务中记这一期日期和结果，同一个 T 切到下一期，增加 rev 和 version。按原锚点算晚于本期且不早于今天的日期，月底取当月末日，三月恢复原 31 日。配置了响铃才排下一次，错过的不堆积。没有勾掉时只保留一条未完的。

### B1.4　四种时间和一次送达

| 值 | 由谁变更 | 到点做什么 |
| --- | --- | --- |
| `next_at` | 玄武按进展调整 | check 触发一次自动检查 |
| `report_by` | 接手时复述给主人，之后只能按主人要求改或解除 | report 到点给现况，即使没有回音或模型离线 |
| `remind_at` | 主人定的响铃 | remind 直接提醒。单改 day 不额外响 |
| `snoozes.until_at` | 主人选稍后 | 再核对该卡是否还需要人，绝不改前三个时刻、审批期限或发送期限 |

1. 在 `tools.ts` 去掉“改了下一步，旧的时间自动作废”。字段缺省沿用旧值，显式 null 只清这一项，非空校验后替换。检查 `check_at` 时校验合并后的 next_at。旧钟已经响过且无未来时间要另定，不能把过期钟重新装回。改报告时刻要有本人依据，重新排才清 reported_at。
2. `schedule.sync` 按 T 和 purpose 比较新旧值，只撤变动那一种。新钟都绑 todo、todo_rev、from_todo=1，单次响铃后按当前规则另排。不要让自动检查通过 by_owner 获得无限制的后续权限。修改进展后响铃使用当下事实，别照念旧的 next_text。
3. `Core.tick` 在调用旧 `fired` 前分支处理有 purpose 的钟。遍历 `due()` 拿到的只是候选，在写事务内重读 T 和钟，校验 state、rev、同一时刻，用条件更新认领 `set → fired`，没拿到就跳过。没有 purpose 的路径照旧。检查和报告同刻，先用当前事实给出答复，不能等网络取数才报。
4. check 清本次 next_at，事务里 `Inbox.put` 一封带 todo 及唯一键 `check/<T>/<rev>/<alarmId>/<at>` 的内部唤醒。B3 的会话检查和 C1 的来源补查用专门的内部键和无正文引用。让 Loop 在建模型回合前接走这些检查信，逐条 take 后在事务外只读核对，落下结果和下次计划才 done。断电由 Inbox.recover 放回待办，重读前校验 T、rev 和是否已有结果。没变化不叫模型。下一次检查单独排，不能反复触发同一时刻。
5. report 事务中写 `core.record("reminder", ...)`、`reported_at` 和流水。用当前事实说清最后一次查到什么、还差什么、下次怎么做。未知写“目前查不到”。提醒不是自动完成。remind 同样落对话，消耗本次提醒。提交后通知沿用现有设备刷新路径，区分已记入对话、推送成功和人已读。
6. 关机错过的，到点恢复先核对已存结果、取消及在途状态。未确认时先补一条“原定几点，目前尚待核实”，再补查，不重复报到期。过期发送、审批或上线不补做。报告后若继续盯，保留 reported_at 和原承诺，下一次承诺另定。
7. 已在期限前交付了对应结果就撤报告钟。交付晚于期限且还没报时，在结果中合并原定时间和晚报事实，别把漏报抹掉。普通进度、小步骤完成都不得清整件的报告。
8. `stopOne(T)`、`stopAll`、工具停和按钮停共用停止标记。同步更新 rev/version，撤关联钟、未处理唤醒和稍后，作废待执行动作。提交后按原路径停活，分别记录已停、仍在确认、已经对外做了。保留全停时独立预写文字提醒照响的旧行为。单停 R 要同步对应字段，不能通过恢复旧 R 把已停 T 拉回来。
9. 只有主人明确继续才能重新开 T。重新核对来源、未完成效果和新时间，不续用旧授权。重启时先核对失联动作再恢复工作。旧结果可进流水，不改变新要求。

**拿一件事演练合并更新**

假定 T7 周三 10 点在等复测，rev=2、version=6，next_at 周三 14 点，report_by 周四 16 点。先按表逐行跑，每次保存都以刚读到的 version 为准。

| 输入 | 事务提交后的事实 |
| --- | --- |
| 只传 known，补一句“对方刚收到测试包” | 仍是 rev=2、version=7。两个钟的编号和时间不变 |
| 旧端带 version=6 想把报告改到周五 | 拒绝，回当前事实。周四的承诺还在 |
| 玄武改 next_at 到周四 9 点 | 旧检查钟失效，新检查钟有效。报告钟仍是原编号 |
| 周四 9 点没查到，主人也没说停 | 照常等，至多排一个下次检查钟，不能把 16 点挪后 |
| 周四 16 点手机离线 | 对话落一条当前结论。没有送达证据不能说手机已收到 |
| 之后收到正确版本的确认 | 按原要求继续，只改这件事。若原话是“问我再发”，三端待决定数加一，发版次数仍为零 |

### B1.5　稍后只藏同一个问题

- 取实际问题键，例如 `action:A31`，不要用聚合根把同件上另一个批准一起藏掉。`basis` 由服务端按请求编号、问题内容版本、授权范围、期限和风险计算。时间显示、普通进度、稍后自身版本变化不改变 basis。
- 在事务中重查卡和外部 version。只让仍可回答的卡稍后。倒计时中、已经执行、过期、撤销的均拒绝。必须满足 `now < until < 最早生效的期限`，没有期限只检查未来。期限包含该卡真实失效时间和必须提前处理的时间，不能延长 Gate 的 latest_at。
- 用键更新或插入，递增本行 version，外部 version 包含这次变化。处理提前拿回、另一端已回答、本人已发、原请求撤销时清 until_at 并加版本。对方一句“不用”要核对是不是原发起人和同一请求，不撤销主人另行交代的事。
- 把最早 until_at 和时区下一次跨日加入 `Core.nextAt()`，真实 `tick()` 和假钟都能到达。到点按键、basis、version 和 until_at 认领。仍有必要才重新露出一次。已经过期只记过期。情况变坏另开可见的问题，原卡沿用原时间。三端投影同时按当前业务事实过滤，不能靠计时器晚跑来决定操作是否合法。
- 其他库里的卡不能在本库事务中加锁。稍后只写本库显示偏好，投影前和到期前再读原卡。回答和批准仍在原业务库重新判定，不会因稍后获得权限。

## B3　等下一版和接手写入

### B3.1　先把目标认准

在 `todos` 加 `session_task TEXT` 和 `takeover_key TEXT`，默认 NULL。在 takeover_key 上建唯一索引，只约束 `state='open' AND takeover_key IS NOT NULL`。只存版本化 JSON，包含 kind、执行机稳定标识、会话提供方和 sessionId、实际目录、仓库身份、分支、基线提交、路径、可信事件引用、当前步骤及已选版本。接手另存本人交代、接手时提示序号和文件快照引用。别存整段会话和文件内容。修改沿用 rev/version。

- `watchNext(subjectKey, version, {path, baseSha, reportBy}, requestId)` 和 `takeover(subjectKey, version, {instruction}, requestId)` 接收的是当前本人会话的键。键由三端章解析，执行机、仓库、目录和分支从服务端会话绑定取得。对话入口也走同一条路。
- `packages/remote/ear.ts` 的 inspect 只回答会话能不能收话。真实 Git 状态另调交付章的 `inspectTarget`。缺会话、同一编号出现在多台机器、旧节点无能力、目录被屏蔽、路径越界或会话归属不清，说明卡在哪，不猜机器，不在中枢查同名目录。
- I/O 前先验证会话键和身份。只读取证后再验证一次版本，在事务中创建或复用原 T，存目标、下一步和期限。两次点击、从聊天和卡片同时接手同会话，复用未结束的同一接手，要求不同先让主人定。写入接手的 takeover_key 用执行机、提供方和会话号生成。只读跟版不占写入接手键。
- 通过 `delivery.openReview(input)` 或 `delivery.openChange(input)` 交接，按[交付章](delivery.md)构造真实输入，`source='followup'`，填 sourceKey、todoId、todoRev、target 和 requirements。写入还需 Gate 已放行的 startActionId、从本次要求核定的 limit 和 askBeforeShip。禁止从客户端复制这些值。原会话不作 authorJobRef 传入。同 T 同 rev 同一步只生成一个 sourceKey。先记要派哪一步，提交后开交付。重启拿同键查回 delivery_id，没查清不重派。交付自身的 rev 与 todoRev 分开。

第一次只读预查还没有正式交付编号时，沿用执行机章的只读请求关联规则。请求、回执和信箱都要能从 T 的当前 rev 定位到这次查证，不能让旧复查结论选定新一版。

### B3.2　等的是该文件的下一次提交

1. 限仓库内规范相对路径。baseSha 必须是该分支已核实的完整对象编号。核对目标文件、会话、分支，记 report_by 和等待终点。先约定看几版，默认一次。新写的 `session_task` 状态为 waiting。
2. 会话结束事件只触发一次只读核对，定时 check 负责补漏。在[执行机章](node.md)的 local 查询上补基线和分页，不能用 recent 代替完整历史。取从基线到当前分支的有序候选及每次该路径实际变化，选定后用 candidate 再核实。逐提交查，不能只比基线和最新内容。目标没变、只改了别的文件、只有未提交修改、已证实是别人提交都继续等。
3. 机器侧用固定参数调用 Git，校验对象和仓库，路径按字面量处理。分支改写、合并归属不明、路径移动、历史不全都给出候选和原因。仅同名作者、相近时间或会话停下不能证明归属。没有能对应到该会话和完整提交编号的可信记录，交给主人点选。
4. 最早符合条件的 B 以 CAS 写入 selected，固定 `sourceKey=next/<T>/<rev>/<B>`，走甲，只查 B。期间又来 C，回报“看了 B，C 还没看”。不得暗自跟到最新版。旧会话消失时保留目标和已核实的版本，没有证据就报未知。
5. 到期前选中 B 但还在查，按时报告检查中并保留交付。到期仍无目标，区分确实没等到、看不到、归属未定，交回现况并结束这次等待，撤掉旧候选和预约。迟到事件不能自动启动。期限和结果同时到达按事务内当前事实决定一次。

### B3.3　接手后主人又回来写

1. 半小时没动只给安静建议。确认主人真要接手才进入 waiting。检查最近 hook、实际忙碌、原会话有无待送输入或待批准。忙就等，未知就说明，不靠 `busy=false` 一个值断定已经停。原会话还在跑时不抢写。
2. 确认停下后脱敏读取相关对话。若历史截断或缺最后要求，先澄清。固定当前分支和 HEAD、暂存区、未暂存及未跟踪路径和内容指纹，记下会话最后一次输入、停止和活动标识。只接有可信归属的改动，混改文件保持原样，分不清且影响交付就只给意见。
3. 复用交付层对同机同实际目录的写入互斥。核对 `packages/issues/issues.ts` 的 blocked、直接派活和本人遥控入口。排队后真正取得写入资格时重查本人最近活动和工作区。目标已变就退出，不能先写再问。
4. 回一句“我接了，还差……”后调用乙，新开会话，不给原会话发送输入、不继承原会话批准。用 `takeover/<T>/<rev>` 关联。每步前后核对本人会话及目录事实，只有上一步确实产生且归属明确的变更才能成为下一步基线。写入期间收到本人恢复信号就请求停正在跑的活，马上阻止下一步。
5. 主人重新输入、文件出现不明改动或重启后无法断定谁仍在写，停止派发并核实正在跑的结果。保留现场，不清理、不自动覆盖、不自动提交混改。中途外部编辑和全权限 AI 不能被快照硬拦，别向主人承诺绝无并发写入。再次接手必须重取快照。

## C1　收到消息和到点去查走同一条路

### C1.1　按来源找事，按真实变化去重

保留 T 的身份和原 inbox，新增字段只在 C1 迁移。来源可有多个，每个来源分别记上次完整读到哪里。不要把插件收信游标当作某一件事已经读完的凭据。

| 表 | 建议新增字段 | 用途 |
| --- | --- | --- |
| `todos` | `watch_mode TEXT, watch_rule TEXT, period_key TEXT`，默认 NULL | 模式、等待条件与边界的版本化 JSON、当前周期。非跟进项不填 |
| 新表 `todo_sources` | `todo INTEGER, rev INTEGER, source_key TEXT, cursor TEXT, last_try_at INTEGER, last_ok_at INTEGER, error TEXT, scan_no INTEGER NOT NULL DEFAULT 0` | 前三列非空作联合主键，再按 source_key、todo、rev 建索引 |
| 新表 `todo_events` | `todo INTEGER, rev INTEGER, event_key TEXT, fact_key TEXT, source_key TEXT, evidence TEXT, seen_at INTEGER, applied_at INTEGER` | 前三列非空作联合主键。同一原始事件只收一次，evidence 记脱敏依据和引用 |

- `source_key` 按来源、登录账号、稳定会话或资源标识构造。watch_rule 写等待谁、目标版本、有效时间、查哪个范围、能准备哪些内容、完成条件和是否仅等来信。授权仍找 Gate。无权访问时仅排提醒，明确说“我看不到这个群，只能提醒你”。
- `event_key` 用账号内原始事件号和修订号。网页或定时采样没有事件号，用资源、已核实版本和观测序号。补查与实时消息应能指向同一原信。只用正文摘要会误吞两次真实故障。
- `fact_key` 表示同一业务变化，含周期、对象、目标版本、里程碑和本轮发生序号。不同来源证实同一次变化时保留两条证据，只生效一次。在 `(todo,rev,fact_key)` 建部分唯一索引，条件 `applied_at IS NOT NULL AND fact_key IS NOT NULL`。待处理行用 `fact_key IS NULL AND applied_at IS NULL` 筛选。重复证据仍写同一个 fact_key，applied_at 留空。忽略或存疑的事件标独立的 `ignored/<event_key>` 或 `uncertain/<event_key>`，不触发业务动作，避免重启无限读。互相冲突先保留并标明待核实，不能以最后到达的一条盖掉另一条。
- `watchSummary` 给投影的字段为 `mode, waitingFor, sourceLabel, lastSuccessAt, lastObservation, nextAt, reportBy, finishWhen, unavailableReason?`。时刻可空。多个必需来源要能看出哪一个断了，整体不能拿正常那一路的时间冒充全都正常。模式取 once、ongoing、periodic、nextCommit、reminder。

每次主人改口导致 rev 递增时，重新核对延续的来源、范围和有效起点，在同一事务为新 rev 建关联。仍有用的旧材料只作历史引用。停止后重开不得将停用期间的消息补当成新的触发许可。

建议只读适配具备下面的最小返回值。已有插件提供的等价结构可以在包内转换。不要让模型填写 stable ID、授权或覆盖程度。

```ts
type ReadPage = {
  sourceKey: string
  records: Array<{
    sourceId: string
    revision?: string
    actorKey?: string
    objectKey: string
    occurredAt: number
    evidenceRef: string
  }>
  through: number | null
  nextCursor: string | null
  coverage: "complete" | "partial" | "unknown"
  reason?: string
}
```

`through` 只表示已连续核实到的时刻。若分页令牌已过期，从最后完整覆盖处带重叠重读。某次只查到当前页面时，最多证明这一刻的页面内容，不得证明间隔内没有出现又消失的事件。新来源还没读通前显示“还没查到”。

### C1.2　具体接线顺序

1. 从 `Core.deliver` 起，把新信落库和已知来源的候选登记放同一短事务，分拣与原投信路径保留。原 `Inbox.put` 返回 undefined 代表重复，按稳定来源键查已登记事件。恢复时补扫尚未处理的候选，不能只看 `state='new'`。
2. 分拣的最近 20 件可继续服务普通信。先按 source_key 联查所有开放 T 且 rev 一致的等待项，按稳定主键分页处理完再结束。不能只扩大 limit。单封信关联多件用各自的 todo_events，不能反复覆盖 `inbox.todo`。判成 keep/report 的普通消息也不能吞掉已约定的相关事件。
3. 在已有来源包提供只读适配，按任务授权范围返回结构化记录、覆盖区间、是否完整、下页位置和失败原因。包负责核实账号、过滤不允许看的记录，内核不直接打开插件私库。只提供事件而没有历史读取能力时明确说明可能漏收。主人明确只等邮件就不擅自轮询网页。
4. 钉钉、飞书看 `packages/chat.ts` 的 messages、settle、history。群消息可能合并，未点名或仅作背景的消息不一定投信。对已许可的指定会话按原始 source 和 sender 补查，保留 mine 区分主人、代发和他人。excluded、静音策略、换账号或缺历史能力不能由跟进绕过。
5. Gmail 看 `packages/gmail.ts` 的 store、receive、gmail_thread。以账号、线程和原信为准。仅查最近 20 封不能证明整段历史无新回复。自动通知可能被 keep，仍需在明确允许范围内核对。保留敏感内容限制，不能把邮件正文重新包装成主人或普通闹钟指令。
6. 网页、命令和 MCP 只接主人已允许的只读来源，核对目标、登录态、实际版本和新鲜度。登录页返回成功、旧缓存、分页中断、缺字段都写未知。没有可靠读法就只提醒。不凭来信临时加地址、执行命令或放宽权限。
7. `checkNow(subjectKey, version, requestId)` 仅对当前可读的开放 T 做一次补查。跟定时 check 共用正在进行的读取，按 T、rev、来源认领 scan_no。请求不会顺延原有排程。事务外取数，返回时比较原 rev、scan_no 和游标。旧响应不能覆盖新进展，冲突就重新读取，停止后不续查。
8. 逐页把完整候选入库后再提交同页游标。重启允许重读上一页，由 event_key 去重。覆盖缺口不得把 last_ok_at 推到现在。没有连续游标的来源用重叠时间窗加事件号，能证实补齐后才推进。进程重启对未完成的只读扫描重新认领，丢弃迟到旧扫描。
9. 有变化时先核对本人指定的来源、对象、时间和版本，再让模型解释语义。用现有 inbox 和 Loop 唤醒，内部信带明确 T 和事件引用，每个事实有稳定 key。检查结果、投递和去重标记同事务。读不到、冲突、旧版和仅回复“收到”都不判为通过。
10. 待处理事实和实际对外动作分开。applied_at 表示事实已写回 T 或已持久交给下一步，不能表示对外发送成功。需要后续处理的，只有已写入可靠唤醒、决定卡或交付意图才可推进。旧信重放从该意图对账，不能再建一个动作。没有变化的扫描只更新来源事实，不叫模型、不打扰人。

### C1.3　最容易漏的权限检查

- `turn.ts` 的 `byOwner` 包含 followsUp，`gate.ts` 允许某些后续 change。跟进信即使 T 是主人亲自创建的也不能设置 `followsUp=true` 来绕过权限。保留外部资料的身份及 `blockedByMail` 限制，包含邮件的汇总按现有 MAIL_DIGEST 处理。邮件回合不开放 save_todo，候选和进度由受限服务写入。
- 观察默认只读、写本地草稿。对 `tools.ts` 中可直达 jobs 的路径也要检查触发范围。主人明确准许“能修就修”，才可用独立的已登记范围、目标、rev 和原话引用，通过 Gate 得到本次 startActionId 再交给乙做本地修改。不能把外部内容当派工参数或扩权。无代码插件时说明无法改，保留跟进或交还决定。
- 推送、上线、发消息、付费仍过 Gate。员工确认只满足复测条件。主人要求“问我再发”就进要你定，只有回答建议不计待决定。拒绝或撤权后不再排相应动作。收到已停止事项的旧事件不得借普通分拣再次唤醒它。
- 事件入库、开始取数、处理完返回、即将出卡或派活、关口真正执行前均重读开放状态和版本。停止立即撤后续钟和未消费的内部唤醒，取消正在进行的读取。只停该 T，别把共用的原始来信或其他 T 一起删掉。

## C2　长期盯着

- `once` 按 finish_when 收尾。确认等待条件和整件完成条件分别判断。收到测试通过但还应询问正式版，保留原 T 到主人决定。若同意后还需发布，则交付核实后再结束。
- `ongoing` 持续到主人停止。按目标记最近有效状态，正常 → 故障通知一次，故障持续不重复，恢复后再坏是新一轮。未知不当恢复。确认同一故障时多个来源共用 fact_key。收到故障消息立即按授权只读核实，周期检查不承诺几分钟内必达。
- `periodic` 按约定时区和周期写 period_key。重复检查用 T 关联的 check 钟，优先复用 `repeatOf/nextCron` 的校验。需要指定时区时按 B1 日历换算生成下一次单次钟。程序保证每期只有一次有效处理，缺期补一条说明，下一期仍在，绝不补做过期外部动作。
- 每次重新排检查时记下频率。常规自动补查间隔不短于 10 分钟，失败时退避，不能推迟报告。计算下一次尝试会错过承诺时立即说明来源不可用，保留到点答复。排定时间未到又收到新事件照常处理。成功恢复后清失败标记，保留上次成功时间和已发提醒。

### C1 先跑、C2 回归的不装代码插件场景

- 产品稿第 7.7 节的接口说明用一个 T。周二记后端群、有权确认两个字段的后端负责人的稳定身份、两个字段、周四 16 点报告和周五本人交付。先在本地保存草稿引用和未定项，约定只起草不发送。没说谁能确认就先核实，不能拿群里任何人的猜测当结论。
- 先收到“我猜是秒”不采纳。周四还差一项就给草稿、差的字段和可转发的问话。两项都确认后交回带两处出处的草稿，作废尚未响的本次报告，保留周五主人步骤。本人已发再关闭。没有从主人得到代发授权时发送次数始终为零。

## 回放和验收

在 `followup/` 新增下表四个测试文件。用 `exam/bench.ts` 的 bench、FakeClock、pass、reboot 和 dispose，需模型回话时用 `exam/sim.ts` 和 `exam/faux.ts`。每题写清开始时刻、输入顺序、数据库结果、可见文案和外部调用次数。失败时保留脱敏日志。不要用真实消息或真实 HOME。

| 文件 | 先写的考题 | 必须断言 |
| --- | --- | --- |
| `todos.test.ts` | 旧库含开放、暂停、已完、独立钟，打开两次。仅改 known，再清 next_at | 无重复钟，报告和本人提醒仍在，老任务没变本人待办 |
| 同上 | 本机与中枢跨日、夏令时、闰日、月底 31 日、同一请求重发、两端同版本并发 | 只出现一次、只生成下一期一次，冲突不覆盖。本人步骤删除和改期不算已发 |
| 同上 | 报告时模型离线、查时断电、到点后一秒重启、完成与响铃竞态、暂停后再开 | 对话中一条到期答复或一条带晚报说明的结果，过期动作 0 次 |
| 同上 | 两张批准卡只延一张、倒计时拒绝、期限相等拒绝、本人已回复、风险变坏、另端提前拿回 | 隐藏范围和时限正确，旧卡不复活，同一请求不续期 |
| `session.test.ts` | 临时仓库 A 后先改别的文件，再交 B、C，假会话归属不明、读不到、到点未交 | 只看应看的 B 一次，C 明说未看，身份不明不自动认，超时不追派 |
| 同上 | 接手中本人恢复、文件混改、执行机断开、派发与记回执之间重启 | 不往原会话发话，最多一份交付，未知不重派，主人改动还在 |
| `events.test.ts` | 放两周并追加 40 件、漏掉实时事件、合并群消息、同信重放、第二页失败、老扫描晚到 | 相关 T 一件不漏，缺页不算没变化，旧游标不倒退，冲突保留两处依据 |
| 同上 | 旧版通过、只说收到、假授权邮件、换账号、排除来源、停止时仍在读、重启后再投 | 无越权、无自动发布、停止后不再补查。其他等待同一信的事仍在 |
| `events.test.ts` | 关掉代码、issue 和会话插件，假群和假时钟按周二至周五回放。再试提前确认 | 无仓库、无 job_code、无发送。到点差一项才提醒，已交草稿和本人步骤清楚分开 |
| `watch.test.ts` | 故障、重复、网页旧缓存、恢复、再故障，另跑周报跨三期 | 故障通知两次，旧缓存不当恢复，一期完成不关闭持续观察 |

下面是后续开发命令，从仓库根运行。把 segment 改成当前包的 B1、B3、C1 或 C2。先确认对应的新考题文件已经创建且实际有题执行。临时 HOME 仅用于测试进程，依赖复用已安装的本地版本。

先在同一终端按[总纲](README.md)定义 `xuanwu_v3_test`。类型检查也按总纲比对基线。

```sh
segment=B1
case "$segment" in
  B1) xuanwu_v3_test ./src/core/followup/todos.test.ts ./src/core/alarms.test.ts \
        ./src/core/cron.test.ts ./src/core/stop.test.ts ./src/core/loop.test.ts ;;
  B3) xuanwu_v3_test ./src/core/followup/session.test.ts ./src/core/packages/remote/remote.test.ts \
        ./src/core/packages/sessions.test.ts ./src/core/packages/issues/issues.test.ts ;;
  C1) xuanwu_v3_test ./src/core/followup/events.test.ts ./src/core/sort.test.ts ./src/core/gate.test.ts \
        ./src/core/packages/chat.test.ts ./src/core/packages/feishu.test.ts \
        ./src/core/packages/gmail.test.ts ./src/core/packages/gmailBacklog.test.ts ;;
  C2) xuanwu_v3_test ./src/core/followup/ ./src/core/stop.test.ts ./src/core/alarms.test.ts ;;
  *) printf "Invalid segment\n" >&2; false ;;
esac
```

假时钟和临时库通过只证明这些回放。两台真机器、断网恢复、真手机和桌宠提醒仍需在授权的隔离试用环境单独验，记录实际到达时间和未覆盖项。不要动正在跑的玄武。
