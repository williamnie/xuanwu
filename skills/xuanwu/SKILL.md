---
name: xuanwu
description: 把要做的事提成玄武（Xuanwu）看板上的 issue，一个或一批；看 issue 做到哪了；改还没开始的 issue。用户说“建 issue”“拆成 issue 交给玄武”“放到看板”“晚上让玄武做”“hand this to Xuanwu”“create issues”，或者问某个 issue 的情况时用。
---

# 给玄武提 issue

玄武是用户的个人助理，管着一块 issue 看板。你提的 issue 都停在**待定**，用户在看板上拖到排队，或者跟玄武说做哪几个，才会开始。开始以后它一个一个派给 Codex、Claude 做，做完玄武来验。

所以你只管一件事：写到一个没见过这段对话的人也能做对。

## 能做什么

脚本在这个技能目录里，用 node 跑：

```bash
node <技能目录>/scripts/issue.mjs list                    # 没完的都列出来，可以加 --status、--project
node <技能目录>/scripts/issue.mjs show "Issue #3"         # 正文、来龙去脉、最近的结果
node <技能目录>/scripts/issue.mjs create plan.json        # 一批一起建
node <技能目录>/scripts/issue.mjs edit "Issue #3" change.json  # 只能改待定的，没写到的不动
```

没有“开始”“取消”“完成”。用户就算跟你说“建好直接开始”，你也只能建，然后告诉他去看板拖一下，或者跟玄武说一声。别去改玄武的文件、数据库，也别换别的办法开始。

## 怎么建

1. 先 `list` 看有没有一样的，有就改那个
2. 照 [references/planning.md](references/planning.md) 拆和写，每个都要有验收标准
3. 写成一个 `plan.json`，放在临时目录，别放进仓库：

```json
[
  { "key": "store", "title": "撤掉的设备连不上", "body": "## 要的结果\n……\n\n## 验收标准\n- `bun test src/door.test.ts` 全过" },
  { "key": "page", "title": "设备页能撤掉一台", "body": "……", "after": ["store"] }
]
```

- `after` 写这一批里的 `key`，或者已经有的 `Issue #3`。真要等它做完才写
- `project` 不写就是现在这个仓库。别的项目写它在玄武“项目”页上的名字，没登记的写目录
- `machine` 只有用户点名要在哪台电脑上做才写。不写，登记过的项目就在用户定的默认电脑上做
- `then` 写 `push`（做完推送）或者 `deploy`（做完上线），用户要的才写。不写就是只改代码
- `agent` 用户点名要谁做才写

4. `create`。有一个不对，这一批就一个都不建；照它说的改好再来

建完告诉用户建了几个、各是什么、还差他做什么。提到具体编号时写 `Issue #134`，标题里不用重复编号。别说“已经开始”。

## 连不上的时候

脚本会说原因。凭据在 `~/.xuanwu/issues.json`，由玄武自己写，不用你管，也别打印出来。没有这个文件，是这台电脑还没接上玄武，告诉用户，别自己去配。
