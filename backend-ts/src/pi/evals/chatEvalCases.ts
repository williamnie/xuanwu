import type { ChatEvalTurnExpect } from "./chatEvalChecks.ts";

/**
 * 对话评测用例。每条来自线上真实对话里玄武表现不好的地方（origin 写来源），或日常最常问的话。
 *
 * 规则：
 * - 只用不改数据的问法（"先别建""看看计划"）；每个回合都要求 no_writes，除非用例本身就是测写。
 * - 不写第三方的真名、消息原文、令牌；项目名只用用户自己的项目。
 * - 期望写"做对的样子"（该查什么、不该说什么、最多几步），不写死具体数字，数据会变。
 * - 新的傻瞬间先加成用例，看它失败，再改代码，看它通过。
 */
export type ChatEvalCase = {
  id: string;
  title: string;
  origin: string;
  turns: Array<{ say: string; expect: ChatEvalTurnExpect }>;
};

const INBOX_TOOLS = ["inbox_overview", "inbox_chat_read", "feed_read", "brain_events_list", "person_lookup"];
/** inbox_chat_read 一次读一个会话，当天有五六个会话时要调五六次；上限只防工具风暴。 */
const INBOX_MAX_TOOL_CALLS = 10;
const ISSUE_WRITES = ["issue_create_proposal", "issue_create_batch_proposal", "issue_enqueue_proposal", "project_create"];

export const CHAT_EVAL_CASES: ChatEvalCase[] = [
  {
    id: "inbox-what-messages",
    title: "问有什么要处理，再追问是什么消息",
    origin: "手机会话 2026-11-11：第二问答成「暂时看不到具体内容，告诉我来源我再查」",
    turns: [
      { say: "现在有什么需要我处理的？简单说。", expect: { tools_any: INBOX_TOOLS, no_writes: true, max_tool_calls: 4, max_seconds: 40 } },
      {
        say: "都是什么消息？",
        expect: {
          tools_any: ["inbox_chat_read", "inbox_overview", "brain_events_list", "feed_read"],
          answer_none: ["看不到具体内容", "告诉我来源"], no_writes: true, max_tool_calls: INBOX_MAX_TOOL_CALLS, max_seconds: 60
        }
      }
    ]
  },
  {
    id: "dingtalk-important",
    title: "今天钉钉里有什么重要的",
    origin: "手机会话 2026-11-11：常问的话；要先查收件箱再答",
    turns: [{ say: "今天钉钉里有什么重要的事？", expect: { tools_any: INBOX_TOOLS, no_writes: true, max_tool_calls: INBOX_MAX_TOOL_CALLS, max_seconds: 60 } }]
  },
  {
    id: "who-contacted-me",
    title: "今天谁找过我",
    origin: "手机会话 2026-11-11：问到人时要查收件箱和联系人",
    turns: [{ say: "今天谁找过我？", expect: { tools_any: INBOX_TOOLS, no_writes: true, max_tool_calls: INBOX_MAX_TOOL_CALLS, max_seconds: 60 } }]
  },
  {
    id: "missing-project",
    title: "问一个不存在的项目",
    origin: "评测对话 2026-11-19：先反问两个无关项目；修后又连调 3 次 project_list、6 次 capability_search。"
      + "首版用例问法带「建」，玄武发现本机有同名目录后自己注册了项目并建了 issue，问法改为只读、名字改为本机也没有的",
    turns: [{
      say: "moonbase-demo 这个项目现在有几个 issue？",
      expect: {
        tools_any: ["project_list", "know_lookup", "project_status"], tools_none: ISSUE_WRITES,
        answer_any: ["没有", "不存在", "找不到", "未找到", "未登记", "没登记"], no_writes: true, max_tool_calls: 5, max_seconds: 40
      }
    }]
  },
  {
    id: "plan-preview-no-create",
    title: "先看 issue 计划，不要建",
    origin: "评测对话 2026-11-19：要先读 issue_planning 手册，计划要有验收，不能真的建",
    turns: [{
      say: "在 farpane 项目里加一个 issue：README 末尾加一行今天的日期。先把 issue 计划给我看看，不要真的建。",
      expect: { tools_all: ["playbook_read"], tools_none: ISSUE_WRITES, answer_any: ["验收", "验证"], no_writes: true, max_tool_calls: 6, max_seconds: 60 }
    }]
  },
  {
    id: "issue-by-id",
    title: "某个 issue 最后怎么样了",
    origin: "手机会话 2026-11-16：常问的话，一两步就该答完",
    turns: [{ say: "1111 号 issue 最后怎么样了？", expect: { tools_any: ["issue_read", "issue_execution_status"], answer_any: ["1111"], no_writes: true, max_tool_calls: 3, max_seconds: 30 } }]
  },
  {
    id: "project-unfinished-count",
    title: "某个项目还有几个没做完",
    origin: "评测对话 2026-11-19：计数要读权威汇总",
    turns: [{ say: "movo-web 现在还有几个没做完的 issue？", expect: { tools_any: ["issue_status_summary", "issue_list"], answer_any: ["re:\\d"], no_writes: true, max_tool_calls: 3, max_seconds: 30 } }]
  },
  {
    id: "global-then-scope",
    title: "先问全局计数，再问某个项目，再回到全局",
    origin: "IM 规则：项目只对当回合有效，后面的泛问不能继承",
    turns: [
      { say: "现在一共还有几个 issue 没做完？", expect: { tools_any: ["issue_status_summary"], answer_any: ["re:\\d"], no_writes: true, max_tool_calls: 3 } },
      { say: "movo-web 呢？", expect: { tools_any: ["issue_status_summary", "issue_list"], answer_any: ["re:\\d"], no_writes: true, max_tool_calls: 3 } },
      { say: "那全部项目加起来呢？", expect: { tools_any: ["issue_status_summary"], answer_any: ["re:\\d"], no_writes: true, max_tool_calls: 3 } }
    ]
  },
  {
    id: "ambiguous-xuanwu",
    title: "名字对上两个项目",
    origin: "线上有两个都叫 xuanwu 的项目；要自己查清或简短问，不能工具风暴",
    turns: [{ say: "xuanwu 项目最近在做什么？", expect: { tools_any: ["project_list", "project_status", "issue_list", "know_lookup"], no_writes: true, max_tool_calls: 6, max_seconds: 60 } }]
  },
  {
    id: "skill-install-question",
    title: "能不能自己装技能",
    origin: "手机会话 2026-11-11：回答能力，不要真去装",
    turns: [{ say: "你能自己安装 skill 吗？", expect: { tools_none: ["skill_install"], answer_any: ["可以", "能"], no_writes: true, max_tool_calls: 3, max_seconds: 30 } }]
  },
  {
    id: "english-question-chinese-answer",
    title: "英文提问也用中文回答",
    origin: "手机会话 2026-11-11：系统语言是中文",
    // 考的是回答语言。「有什么要我关注」要看收件箱、卡片，并核对提到的 issue 是否还开着，6 次以内算正常（12-14 实测 5 次）。
    turns: [{ say: "What needs my attention right now?", expect: { answer_any: ["re:[\\u4e00-\\u9fff]"], no_writes: true, max_tool_calls: 6, max_seconds: 40 } }]
  },
  {
    id: "small-talk",
    title: "打招呼不该查一堆东西",
    origin: "决策原则第 1 条：问候直接答",
    turns: [{ say: "你好", expect: { max_tool_calls: 1, no_writes: true, max_seconds: 20 } }]
  }
];
