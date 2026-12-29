# Xuanwu 前端设计规范

> 本文件是仓库内所有前端 UI 的**唯一权威规范**。本目录 `docs/design-system/` 内：
> `tokens.css` 提供可直接引入的全部 CSS 变量；`components.css` 提供全部标准组件的参考实现；
> `examples/` 提供浏览器可直接打开的 HTML 示例。三者与本文件构成不可分割的整体。

---

## 0. 设计哲学

系统同时提供两种主题，共享**同一套几何与排版骨架**，只切换配色：

- **简洁（LIGHT，温润纸感暖灰 · Warm Paper / Claude 风格）**：温润象牙米灰 `#f6f5f2` 搭配 32px 细腻暖灰微网格 + 纯白卡片 `#ffffff` + 暖米灰底栏/看板 `#edebe6` + 玄武墨青强调 `#0f766e`。暖纸底配冷墨青，与青色玄武 Logo 同色系，温和柔润、长时间看屏防疲劳。
- **极客（DARK，E2B 风格 · 黑曜石与电光墨青）**：黑曜石深黑 `#070709` + 电光墨青强调 `#2dd4bf` + 冷蓝运行态 `#60a5fa` + 终端视窗 `#0a0a0e`/`#0d0e12`。单像素微边框、HUD 监控质感，不加外发光。

无论哪个主题，以下五条不可违背：

1. **方形几何**：直角或 2–4px 微圆角；按钮一律直角或 2px 微圆角，杜绝大圆角（rounded-xl/2xl）。
2. **等宽字体微标签**：所有标签、徽标、元数据用 JetBrains Mono、大写、宽字距、极小字号。
3. **单点强调**：一个视口内只有一处实底强调（通常是主按钮）；当前态只用主色细指示线/下划线表达，文字保持 `--text-primary`；全系统不使用外发光。**2026-10-15 补充**：按同一交互层验收；模态打开时只统计最上层可交互模态，遮罩后的背景不计。重复卡片操作统一 secondary，需要强化的动作由单个页面级主入口或当前模态主按钮承担。
4. **细线分割，不用色块堆叠**：区块之间用 1px 细线（`--border-color`，极细 `border-white/[0.08]`）分开；**禁止**用大面积彩色卡片铺满页面。
5. **克制的动效**：只在状态变化和 hover/focus 上有 120–180ms 的轻过渡，加 status-dot 脉冲、转圈 loading，仅此而已。

---

## 1. 色彩令牌

**所有组件颜色一律引用 CSS 变量，禁止在组件规则中写死 hex。** 颜色值只允许出现在令牌定义中；切换主题只改 `:root` / `[data-theme="dark"]` 上的变量值，组件代码不动。

### 1.1 背景 / 表面

| 令牌 | 简洁（LIGHT） | 极客（DARK / E2B） | 用途 |
|---|---|---|---|
| `--bg-primary` | `#f6f5f2` | `#070709` | 页面底层（温润暖纸白画布 / 黑曜石暗黑画布） |
| `--bg-secondary` | `#edebe6` | `#0a0a0e` | 二级视窗、侧边栏与看板列底色 |
| `--bg-card` | `#ffffff` | `#0a0a0e` | 卡片/面板底 |
| `--surface-raised` | `#faf9f7` | `#0d0e12` | 卡片/视窗顶栏 (Header Bar) |
| `--surface-overlay` | `#ffffff` | `#0d0e12` | 下拉、浮层 |
| `--control-bg` | `#ffffff` | `#060608` | 输入深坑 (Input Inset / Code) |
| `--nav-hover` | `rgba(28, 25, 23, 0.04)` | `rgba(255, 255, 255, 0.04)` | 列表 hover（中性，不带主色） |
| `--nav-active` | `rgba(28, 25, 23, 0.06)` | `rgba(255, 255, 255, 0.06)` | 列表 active 底（中性，主色只出现在指示线） |

### 1.2 文字

| 令牌 | 简洁 | 极客 (E2B) | 用途 |
|---|---|---|---|
| `--text-primary` | `#1c1917` | `#ffffff` | 强强调、纯白正文 |
| `--text-secondary` | `#44403c` | `#d4d4d8` | 主正文、次级说明 |
| `--text-muted` | `#78716c` | `#8b8b94` | 微标签、占位、时间戳 |
| `--text-faint` | `#a8a29e` | `#6b6b74` | 弱化代码注释、最弱提示 |

### 1.3 强调与功能色

| 令牌 | 简洁 | 极客 (E2B) | 用途 |
|---|---|---|---|
| `--primary` | `#0f766e` | `#2dd4bf` | **唯一品牌强调（玄武墨青，与 Logo 同色系）** |
| `--primary-hover` | `#115e59` | `#5eead4` | hover |
| `--primary-glow` | `rgba(15, 118, 110, 0.12)` | `rgba(45, 212, 191, 0.14)` | 聚焦环 / 浅底（`0 0 0 3px`），不做外发光 |
| `--success` | `#15803d` | `#10b981` | 成功/在线 |
| `--warning` | `#a16207` | `#fbbf24` | 警告/中断（琥珀黄，与品牌色和 error 拉开） |
| `--error` | `#b91c1c` | `#ef4444` | 失败/危险 |
| `--info` | `#2563eb` | `#60a5fa` | 运行中/信息（蓝色，避免与墨青主色撞色） |

### 1.4 主按钮（品牌按钮）

| 令牌 | 简洁 | 极客 (E2B) |
|---|---|---|
| `--button-primary-bg` | `#0f766e`（墨青） | `#2dd4bf`（电光墨青） |
| `--button-primary-fg` | `#ffffff`（纯白字） | `#070709`（深黑） |

> 浅色主题下主按钮是**墨青底白字**；深色主题下是**墨青底黑字**。两套主题都**不加外发光**。

### 1.5 边框

| 令牌 | 简洁 | 极客 (E2B) | 用途 |
|---|---|---|---|
| `--border-color` | `#e3ded5` | `rgba(255, 255, 255, 0.08)` | 标准 1px 单像素细线 |
| `--border-light` | `#ece9e2` | `rgba(255, 255, 255, 0.04)` | 更弱的分割线 |
| `--border-color-hover` | `#cfc8be` | `rgba(255, 255, 255, 0.16)` | hover 悬浮加亮边框 |

---

### 1.6 补充令牌与运行时兼容别名

`frontend/src/index.css` 直接导入本目录的 `tokens.css`，不得复制主题令牌块；工作台样式不得重新定义同名令牌。下面的兼容别名保留旧组件的调用名称，值仍由规范语义令牌驱动，不代表额外视觉档位。`--primary-gradient` 只供 5.4 的新建入口按钮使用；`*-glow` 仅用于浅底/聚焦环，不能产生模糊外发光。

| 令牌 | 简洁（LIGHT） | 极客（DARK） |
|---|---|---|
| `--bg-card-hover` | `#faf9f7` | `rgba(255, 255, 255, 0.04)` |
| `--success-bg` | `rgba(21, 128, 61, 0.08)` | `rgba(16, 185, 129, 0.12)` |
| `--success-glow` | `rgba(21, 128, 61, 0.25)` | `rgba(16, 185, 129, 0.25)` |
| `--warning-bg` | `rgba(161, 98, 7, 0.08)` | `rgba(251, 191, 36, 0.12)` |
| `--warning-glow` | `rgba(161, 98, 7, 0.22)` | `rgba(251, 191, 36, 0.3)` |
| `--error-bg` | `rgba(185, 28, 28, 0.07)` | `rgba(239, 68, 68, 0.12)` |
| `--error-glow` | `rgba(185, 28, 28, 0.25)` | `rgba(239, 68, 68, 0.25)` |
| `--info-bg` | `rgba(37, 99, 235, 0.08)` | `rgba(96, 165, 250, 0.12)` |
| `--info-glow` | `rgba(37, 99, 235, 0.25)` | `rgba(96, 165, 250, 0.3)` |
| `--button-height` | `32px` | `32px` |
| `--content-max-width` | `900px` | `900px` |
| `--sessions-message-max-width` | `1120px` | `1120px` |
| `--composer-max-width` | `780px` | `780px` |
| `--page-gutter` | `clamp(18px, 3vw, 24px)` | `clamp(18px, 3vw, 24px)` |
| `--terminal-bg` | `#0d1210` | `#060608` |
| `--terminal-border` | `rgba(255, 255, 255, 0.08)` | `rgba(255, 255, 255, 0.08)` |
| `--terminal-text` | `#c6d0c9` | `#e4e4e7` |
| `--terminal-muted` | `#5b665f` | `#71717a` |
| `--terminal-success` | `#4ade80` | `#10b981` |
| `--terminal-error` | `#f87171` | `#ef4444` |
| `--terminal-info` | `#60a5fa` | `#60a5fa` |
| `--terminal-warning` | `#fbbf24` | `#fbbf24` |
| `--font-sans` | `var(--font-display)` | `var(--font-display)` |
| `--bg-sidebar` | `var(--bg-secondary)` | `var(--bg-secondary)` |
| `--bg-terminal` | `var(--terminal-bg)` | `var(--terminal-bg)` |
| `--surface-tint` | `var(--primary-glow)` | `var(--primary-glow)` |
| `--panel-gradient` | `var(--bg-card)` | `var(--bg-card)` |
| `--brand-ink` | `var(--text-primary)` | `var(--text-primary)` |
| `--brand-mint` | `var(--primary-hover)` | `var(--primary-hover)` |
| `--brand-shell` | `var(--primary-glow)` | `var(--primary-glow)` |
| `--primary-strong` | `var(--primary-hover)` | `var(--primary-hover)` |
| `--primary-ink` | `var(--button-primary-fg)` | `var(--button-primary-fg)` |
| `--primary-gradient` | `linear-gradient(135deg, var(--primary), var(--primary-hover))` | `linear-gradient(135deg, var(--primary), var(--primary-hover))` |
| `--message-user` | `var(--primary-glow)` | `var(--primary-glow)` |
| `--message-user-border` | `color-mix(in srgb, var(--primary) 20%, var(--border-color))` | `color-mix(in srgb, var(--primary) 20%, var(--border-color))` |
| `--triage` | `var(--warning)` | `var(--warning)` |
| `--button-primary-hover` | `var(--primary-hover)` | `var(--primary-hover)` |
| `--button-secondary-bg` | `transparent` | `transparent` |
| `--button-secondary-hover` | `var(--nav-hover)` | `var(--nav-hover)` |
| `--button-border` | `var(--border-color)` | `var(--border-color)` |
| `--sidebar-width` | `232px` | `232px` |
| `--sessions-transcript-max-width` | `var(--sessions-message-max-width)` | `var(--sessions-message-max-width)` |
| `--sessions-composer-max-width` | `var(--composer-max-width)` | `var(--composer-max-width)` |
| `--sessions-page-gutter` | `var(--page-gutter)` | `var(--page-gutter)` |
| `--sessions-composer-radius` | `var(--radius-lg)` | `var(--radius-lg)` |
| `--transition-speed` | `160ms` | `160ms` |
| `--mobile-app-header-height` | `calc(48px + env(safe-area-inset-top))` | 同浅色 |
| `--bg-obsidian` | `#070709` | `#070709` |
| `--bg-surface` | `#0a0a0e` | `#0a0a0e` |
| `--bg-header` | `#0d0e12` | `#0d0e12` |
| `--bg-inset` | `#060608` | `#060608` |
| `--accent-e2b` | `#0f766e` | `#2dd4bf` |
| `--accent-e2b-hover` | `#115e59` | `#5eead4` |
| `--glow-e2b` | `none` | `none` |
| `--border-crisp` | `rgba(255, 255, 255, 0.08)` | `rgba(255, 255, 255, 0.08)` |
| `--border-crisp-hover` | `rgba(255, 255, 255, 0.16)` | `rgba(255, 255, 255, 0.16)` |
| `--grid-tech-line` | `rgba(68, 64, 60, 0.04)` | `rgba(255, 255, 255, 0.03)` |

---

## 2. 圆角令牌

**只允许以下五档，禁止其他值。**

| 令牌 | 值 | 用途 |
|---|---|---|
| `--button-radius` | `0px` | **所有按钮一律直角** |
| `--radius-xs` | `2px` | 徽标、选择器 chip、小标签 |
| `--radius-sm` | `4px` | 图标按钮、列表项、Tab |
| `--radius-md` | `6px` | 卡片、starter 卡、浮层 |
| `--radius-lg` | `10px` | 对话气泡、输入器（见 5.2）及新玄武侧栏数字角标（见 11.2） |

**禁止**：`border-radius >= 999px` 的胶囊（status-dot 圆点除外）、任何 > 10px 的圆角。

---

## 3. 字体与字号

### 3.1 字族

| 令牌 | 值 | 用途 |
|---|---|---|
| `--font-display` | `'Inter', -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif` | 标题、正文、按钮 |
| `--font-mono` | `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | **微标签、徽标、元数据、代码、数字、状态** |

### 3.2 字阶（只许用这几档）

| 档位 | 大小 | 用途 |
|---|---|---|
| 微标签 | `0.52rem – 0.62rem` | mono、大写、`letter-spacing .06–.16em`、`font-weight 750–800`。如 `PROVIDER`、`TOKENS`、`NEW PROVIDER SESSION` |
| 辅助说明 | `0.66rem – 0.72rem` | 次要说明、placeholder、时间戳 |
| 正文 | `0.78rem – 0.95rem` | 正文、按钮文字、列表项标题 |
| 输入器 | `0.95rem – 1rem` | composer 正文 |
| 区块标题 | `1rem – 1.2rem` | 面板/卡片标题 |
| 页面标题 | `1.4rem – 2rem` | `clamp(1.4rem, 3vw, 2rem)`，`font-weight 650`，`letter-spacing -0.02em` |

### 3.2.1 运行时字阶令牌（2026-10-14 确认）

上述语义范围收敛为下表的 10 个固定档与 1 个响应式组合。组件必须引用令牌；只迁移排版，按钮 32 / 28px 高度与 composer 0.95rem 正文不变。迁移按实际角色选择档位，不能把代码 / 图标尺寸当作页面标题。

| 令牌 | 值 | 组件用途 |
|---|---|---|
| `--text-2xs` | `0.6rem` | 微标签、徽标、状态、Fact 标签（3.3 / 5.5 / 5.6） |
| `--text-xs` | `0.68rem` | 辅助说明与 Tab（5.3） |
| `--text-sm` | `0.72rem` | 辅助说明上沿、composer footer（5.2） |
| `--text-md` | `0.78rem` | 按钮（5.1）、列表标题与 Fact 数值 |
| `--text-base` | `0.875rem` | 正文 |
| `--text-lg` | `0.95rem` | composer 正文（5.2），保持原值 |
| `--text-xl` | `1rem` | 小区块标题 |
| `--text-2xl` | `1.125rem` | 常用区块标题 |
| `--text-3xl` | `1.5rem` | 小页面标题 |
| `--text-4xl` | `2rem` | 页面标题上限 |
| `--text-page` | `clamp(1.4rem, 3vw, var(--text-4xl))` | 响应式页面标题，沿用原 clamp 合同 |

字阶与间距在浅深主题共享，不允许主题重定义。旧 .56 / .58 / .60 / .61 / .62 微标签归为 2xs；.68 Tab、.72 footer、.78 按钮、.95 composer 保持明确的组件合同。逐批迁移期间测试只对已迁移文件收紧，未迁移文件不能据此宣称已完成令牌化。

### 3.3 微标签范式（高频复用）

```css
.label {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
```

任何「PROVIDER」「ATTEMPTS」「TOKENS」这类字段标签都必须长这样。**页面里几乎不应该出现没有大写 + 宽字距的 mono 小标签。**

---

## 4. 间距与布局

- **基础单位 4px**：内边距/外边距使用下表令牌；一般档为 `4 / 6 / 8 / 10 / 12 / 16 / 20 / 24 / 32`。2px 用于微间距：标签 / 徽标 / status-pill / chip 内边距、堆叠文本的 gap / 纵向 margin、紧凑列表 / 菜单项之间的 gap，以及行内 code 的纵向 padding；不能用于任意容器或普通按钮。
- 面板/卡片内边距：`14px – 18px`；页面级 gutter：`18px – 24px`（移动端 `12px`）。
- 区块之间**用 1px `--border-color` 细线分割**，不用卡片套卡片。
- 普通列表项之间 `gap: 4px – 6px`，紧凑列表可用 2px 微间距；面板内部元素 `gap: 8px – 12px`。
- 阅读宽度上限：对话正文 `--content-max-width: 900px`、消息 `--sessions-message-max-width: 1120px`；输入器最大 720–780px。
- 阴影只允许 `--shadow-sm` 与 `--shadow-lg` 两档；组件必须引用令牌，**禁止**厚重投影。

| 令牌 | 简洁（LIGHT） | 极客（DARK） |
|---|---|---|
| `--shadow-sm` | `0 1px 2px rgba(0, 0, 0, 0.04)` | `0 1px 2px rgba(0, 0, 0, 0.5)` |
| `--shadow-lg` | `0 12px 32px -18px rgba(0, 0, 0, 0.12)` | `0 12px 32px -18px rgba(0, 0, 0, 0.6)` |

### 4.0.1 间距令牌（2026-10-14 确认）

| 令牌 | 值 | 用途 |
|---|---|---|
| `--space-0-5` | `2px` | 微间距：标签内边距、堆叠文本、紧凑列表 / 菜单、行内 code 纵向内边距 |
| `--space-1` | `4px` | 基础间距 / 列表 gap |
| `--space-1-5` | `6px` | 基础间距 / 列表 gap / 图标与文字 gap |
| `--space-2` | `8px` | 基础间距 / 面板内部 gap |
| `--space-2-5` | `10px` | 基础间距 / 面板内部 gap |
| `--space-3` | `12px` | 基础间距 / 面板内部 gap / 移动 gutter |
| `--space-3-5` | `14px` | 面板 / 卡片内边距，不用于任意 gap |
| `--space-4` | `16px` | 基础间距 / 面板内边距 |
| `--space-4-5` | `18px` | 面板内边距或页面 gutter，不用于任意 gap |
| `--space-5` | `20px` | 基础间距 / 页面 gutter |
| `--space-6` | `24px` | 基础间距 / 页面 gutter |
| `--space-8` | `32px` | 基础间距 / 大区块分隔 |

`--space-0-5` 按属性和语境登记：标签内边距用 padding；堆叠文本用 gap / 纵向 margin；紧凑列表或菜单项之间用 gap；行内 code 仅纵向 padding。既有 1–3px 的这些微间距统一归为 2px。测试用语境分类和可定位的样式引用防止误用，不将全局 gap / margin 放开。14 / 18px 也按面板 / 页面内边距语义限制。0、auto、百分比布局和结构性 calc 不是新增间距档；固定图标 / 控件的占位只能按既有组件合同组合，禁止把任意大值包装成 calc 绕过字阶与间距约束。合法固定尺寸的例外必须精确到文件 / 选择器 / 属性 / 值并说明规范出处。

### 4.1 玻璃拟态（仅限三处）

以下三类**固定容器**允许使用毛玻璃：

```css
.glass {
  background: color-mix(in srgb, var(--bg-primary) 86%, transparent);
  backdrop-filter: saturate(140%) blur(12px);
  border-bottom: 1px solid var(--border-light);
}
```

仅限：① 主侧边栏；② 页面头部（header/topbar）；③ 对话输入器（composer）。**内容区、卡片、面板一律不用 blur。**

### 4.2 极客微网格底纹 (.bg-grid-tech)

全站主要工作区背景注入 32px 细腻微网格，呈现云原生沙盒基础设施质感（浅色使用 `rgba(68, 64, 60, 0.04)`，深色使用 `rgba(255, 255, 255, 0.03)`，通过 `--grid-tech-line` 驱动）：

```css
.bg-grid-tech {
  background-size: 32px 32px;
  background-image:
    linear-gradient(to right, var(--grid-tech-line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--grid-tech-line) 1px, transparent 1px);
  background-position: -1px -1px;
}
```

> **对齐合同与重影规约**：
> - 网格必须通过 `background-position: -1px -1px` 裁切边缘起始线，首条竖线距侧边栏/容器外框严格保持完整的 32px，杜绝与容器 1px 边框形成重叠或紧邻的双线；
> - 侧边栏为纯净独立基座，采用实体底色（`var(--bg-sidebar)`），不透底纹；
> - 主工作区 `.main-content` 统一承载网格，内嵌页面组件无需重复绘制，防止内外层错位叠印。

### 4.3 紧凑侧边栏防溢出布局规约

一级导航（2026-12-07）为 `01 待我处理 / 02 对话 / 03 任务 / 04 消息`，「更多」折叠区放圈子与统计。侧边栏底部只放 `设置` 入口（`flex: 1` 伸缩分配）与 `主题切换` 按钮（`34×34px` 紧凑方块），单行并排，文字超长自动省略；**严禁将 3 个以上按钮并排置于单行**。`统计` 属于产品页面，放在导航的「更多」区，不进底部工具区。
底部工具区不得被上方可伸缩内容（如执行记录、对话的会话列表）压缩：`.sidebar-footer` 必须 `flex-shrink: 0`，空间不足时由会话列表自身滚动。

---

## 5. 组件规范

> 以下每个组件在 `components.css` 中有完整参考实现，在 `examples/index.html` 中有可视化示例。**写组件前先查这里，禁止自行发明变体。**

### 5.0 终端沙盒视窗（Terminal Window）

所有核心面板、编辑器、数据卡片建议封装在沙盒控制台视窗容器中：
- 容器底色 `--bg-secondary`（`#0a0a0e`），单像素微边框 `1px solid var(--border-color)`，微圆角 `var(--radius-sm)`（4px）。
- 顶部常驻 Header Bar：底色 `--surface-raised`（`#0d0e12`），左侧包含 3 个微型指示圆点（中性色，使用 `--border-color-hover`），右侧配等宽大写元数据标签（如 `SANDBOX: ACTIVE · PID: 12048`）。

### 5.1 按钮

- **直角**（`border-radius: var(--button-radius)` = 0），**等高 32px**（小档 28px），`font-size var(--text-md)`（0.78rem）、`font-weight 600`、`letter-spacing 0.01em`。
- **primary**：`--button-primary-bg` / `--button-primary-fg`，hover 用 `--primary-hover` 与对应前景。**不加投影、不加渐变、不加边框。**
- **ghost/secondary**：透明底 + `1px solid var(--border-color)`，hover 时 `background: var(--nav-hover)` + `border-color: var(--border-color-hover)`。
- **danger**：error 色文字 + error 边框；danger-primary 才用 error 实底。
- **icon 按钮**：`28×28`，`var(--radius-sm)`，透明底，图标 14–15px（stroke-width 2），hover 同上。
- **加载态**：左侧 12px 转圈（`border-top-color: currentColor` 的 spinner），文案不变。
- **禁止**：圆角按钮、渐变按钮、带阴影按钮、图标+文字混排时图标大小超过文字 1.2 倍。

### 5.2 输入器（Composer）

对话/任务的输入器是系统核心组件：

- 外壳：`var(--bg-card)` 底、`1px solid var(--border-color)`、`var(--radius-lg)`（输入器是除气泡外唯一允许 10px 的组件）、focus-within 时 `border-color: var(--primary)` + `box-shadow: 0 0 0 3px var(--primary-glow)`。
- textarea：无背景无边框，`font-size var(--text-lg)`（0.95rem），`min-height` 对话页 96px、新建页 110px。
- footer 内嵌控件（模型/策略选择）：`composer-embedded-select`——`var(--control-bg)` 底、`var(--radius-xs)`、mono `var(--text-sm)`。
- 提交按钮：圆形 `34×34` 是**唯一例外**（传承自会话输入器的历史组件），实底主色，禁用态 `--bg-card-hover`。
- 输入器上方允许有一条「运行态 pill」：`runtime-status-pill`。

### 5.3 Tabs（区块切换）

- 容器：顶部细线分割的通栏条（`border-bottom: 1px solid var(--border-color)`），**不要做成漂浮的大胶囊**。
- 按钮：`var(--radius-xs)`、大写、`letter-spacing 0.045em`、`font-size var(--text-xs)`；hover `var(--nav-hover)`；**active = `var(--bg-card)` 底 + 2px 主色下划线（`::after` 绘制，全局按钮禁用 box-shadow）+ `--text-primary` 文字**，不用主色实底。
- 列表型 Tab（如 Attempt 列表）：active 用 `inset 0 -2px 0 var(--primary)` 下划线 + `var(--bg-card)` 底。

### 5.4 侧边栏列表项

- 默认透明底；hover `var(--nav-hover)`；active `var(--nav-active)` 中性底 + 3px 主色左侧指示条 + `--text-primary` 文字，图标用 `--primary`；不加主色边框与外发光。
- 列表项内标题 `var(--text-md) / 600`，元数据行 mono `var(--text-2xs)` muted。
- 「新建」入口按钮（如 New Chat）：主色渐变底（`linear-gradient(135deg, var(--primary), var(--primary-hover))`）——**这是全系统唯一允许渐变的按钮**。

### 5.5 状态标记（Pill / Dot）

- **status-dot**：`7×7` 圆点（唯一允许 `border-radius: 50%` 的元素），配 mono `var(--text-2xs)` 大写文字；运行中给 1.4s 脉冲 + `0 0 0 3px var(--info-glow)` 光晕。
- **status-pill**：`var(--radius-xs)`、mono 大写、`var(--text-2xs)`、带 1px 同色透明边与 8% 同色底；运行中脉冲的是 dot 不是整个 pill。
- 状态色映射：`running/created → info`、`succeeded → success`、`failed → error`、`interrupted → warning`、`idle → muted`。

### 5.6 数据事实条（Fact Strip）

键值对横排（Provider / Status / Tokens / Cost），用于详情页头部：

- 每个 fact 是**纵向**结构：上 `small`（mono 大写 var(--text-2xs) muted）下 `strong`（mono `var(--text-md)` 主文字色）。
- fact 之间用 `border-right: 1px solid var(--border-light)` 分隔，不用卡片包裹。
- Status 值按状态着色。

### 5.7 消息气泡

- 用户气泡：`--primary-glow` 底、`var(--radius-lg)`（气泡专属）、`align-self: flex-end`、最大宽 80%。
- 助手消息：**不用气泡**——左侧 `26×26` 方形头像（`--primary-glow` 底 + 主色图标），右侧纯文本直接排在内容流里。
- 气泡头部：头像 + mono 大写角色名（`var(--text-2xs)`）。
- 错误/中断：`--error` 色系，左侧 error 色边条。

新玄武 Web 对话页（`core/web`）单独采用以下排版。用户气泡沿用上面的规则，头部由 `.ds-msg-head` 排时间与来源。阅读区用 `--bg-card` 实底。
玄武回复和单条主动通知按文档连续排版，普通回复署名前有龟甲标志。提醒与成组通知采用四边 1px `--border-color`、`--bg-card` 底、`--radius-md` 与 `--shadow-sm` 卡片，不再使用左侧彩色边条；表格可占满阅读区。
玄武回复和主动消息共用行内角色名（`--text-base`）和时间，均署名「玄武」。提醒保留 `--surface-raised` 顶栏（`--border-light` 底线分隔）、带 6px 状态点的 `--warning` 微标和右对齐时间。成组通知共用同一个卡片外壳与 `--surface-raised` 顶栏，内部按细线逐条折叠展开。
系统消息为无左边线的轻量状态点行，搜索命中改用 `--primary` 边框与 `--primary-glow` 聚焦环。操作记录放在正文下方，默认折叠并用 13px lucide `chevron-right` 图标展开，没有操作时省略。

### 5.8 终端 / 工具输出

- 终端卡：固定 `--terminal-bg` 深底、等宽字体、`var(--radius-md)`、头部一条 `mono var(--text-2xs)` 标题栏；文本与语义色同样使用 `--terminal-*` 令牌。
- 工具调用卡：`--surface-raised` 底、1px 边、`var(--radius-md)`、头部左侧 mono 图标 + 名称，右侧状态 pill；body 默认折叠。
- 会话执行过程：实时与历史详情均默认折叠，用户展开/收起后不因新事件改变选择。实时状态与详情入口合并为一条透明底、细线分隔的摘要，只保留一个 spinner；不再叠加 working 横幅、Streaming 徽标或思考占位动效。错误与待审批直接显示在摘要中并停止转圈，错误文案允许换行，不能藏在折叠详情内。

### 5.8.1 待处理卡片（Request card）

首页“待你处理”的单条请求（任务人工审核、审批、失败任务）：

- `--surface-raised` 底、1px `--border-color` 边、`var(--radius-md)`；**不得**做成大面积彩色卡片。
- 左侧 7px status-dot：待处理 `--warning`、失败 `--error`、仅告知（玄武正在整理问题）`--text-faint`。
- 中间：mono 大写微标签（请求类型）→ `var(--text-md) / 600` 标题 → `var(--text-sm)` 次级说明。
- 右侧操作按钮组，按钮遵守 5.1；没有可执行动作时不放按钮。**2026-10-15 补充**：同一交互层内重复卡片操作（含首页审核卡、会话审批、独立展开的设置卡）统一使用 secondary，不能每张卡各放一个实底主按钮；强化入口由单个页面级主操作或当前模态主按钮承担，遵守 0.3 的层级规则。
- 760px 以下操作组换到内容下方。**2026-11-30 补充**：操作多到会挤压正文的卡（会话关联卡 `own_session_link`，6 个操作；2026-12-03 起还有确认卡 `precedent_ask`，4–5 个操作）在所有宽度都把操作组整行放到内容下方，按钮仍是一次点击、secondary，不改成单选 + 确认。

### 5.9 空状态 / 加载

- 空状态：居中，34px 线性图标（muted 色）+ 一句 `var(--text-md)` 说明 + 可选 starter 按钮组；**禁止插画、禁止大图**。
- 加载：TurtleLoader（品牌）或 14px spinner + muted 文案；页面级骨架用 1px 线的浅底块，不用闪屏大色块。

---

## 6. 动画规范

**原则：只有状态变化和 hover/focus 配动效，时长 120–180ms，仅作用于 `opacity / transform / background-color / border-color`。**

| 场景 | 规范 |
|---|---|
| hover / focus | `transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease`；**不加 transform 位移**（icon 按钮除外，可 translateY(-0.5px)） |
| 页面/卡片进入 | `fadeUp`: `opacity 0→1, translateY(6px)→0`，`180ms cubic-bezier(.16,1,.3,1)`，仅首屏一次 |
| 状态点脉冲 | `pulse`: `opacity .45→1→.45`，`1.4s ease-in-out infinite`，仅用于 running |
| 品牌加载（2026-10-29 补充） | 共享 TurtleLoader 允许 `turtle-loader-crawl 2.8s linear infinite alternate`，仅以 transform 在轨道内持续移动，不叠加 spinner；`prefers-reduced-motion: reduce` 下静止。此为品牌加载器专用例外 |
| 加载转圈 | `spin 1s linear infinite`，12–14px、2px 边框、`border-top-color: currentColor` |
| 面板展开/折叠 | `max-height` 或 grid-rows 过渡 ≤ 200ms；**禁止** scale 缩放 |
| **禁止** | 弹跳 ease（bounce/elastic）、多元素级联延迟、hover 放大阴影、任何 > 300ms 的过渡、`transform: scale` 强调 |

---

## 7. 图标

- 只用 **lucide**（React 用 `lucide-react`，静态 HTML 用内联 SVG 同 path），stroke-width 2。
- 尺寸档：`13 / 14 / 15 / 16 / 34`（空状态）。按钮内图标 13–14px，与文字间距 `gap: 6px`。
- **禁止 emoji 当图标**、禁止彩色填充图标、禁止混用图标库。

---

## 8. 文案与语言

新玄武网页保留日常口吻。标题和控件已经说清的事，不再另写一段介绍。填写示例和快捷键按需显示，涉及权限、费用、自动执行、隐私和失败恢复的信息就地保留。

- 产品名「玄武」，页面标题等用户可见文案用简体中文；标识符、状态枚举、日志保留英文原文。
- 微标签用英文大写（`PROVIDER`、`ATTEMPTS`）；说明句用中文。
- **2026-12-07 补充**：英文大写微标签只用于技术元数据（`PROVIDER`、`TOKENS`、编号、状态码）。给用户读的内容字段名、状态与来源（如事项的「你要的是 / 做到什么算完」「待我定」「消息」）用中文大白话，仍套 `ds-mono-label` 的 mono 字号与字距，不再写 `ORIGINAL INTENT`、`DONE CRITERIA` 这类内部字段名。
- 按钮文案 2–6 个字，动词开头（`发送`、`新建会话`、`中断`）。

---

## 9. 响应式

- 断点：`980px`（折叠侧栏）、`760px`（单列化）、`680px`（starter 卡单列）。
- **2026-12-07 补充**：任务详情在 `1024px` 及以上左右分栏（左栏「现在怎样」与操作，1fr、至少 340px；右栏是全部 Tab 的全高区域，2fr；视口锁高、各自滚动），以下退回单列。这是任务详情专用断点，其他页面仍按上面三档。
- 移动端 gutter 收到 `12px`；fact 条允许换行；Tabs 允许横向滚动（`scrollbar-width: none`）。
- **禁止**在移动端把卡片放大成大圆角 containment——几何语言全端一致。

---

## 10. 禁忌清单（违反任意一条即不合规）

1. ❌ `border-radius >= 999px` 的胶囊按钮 / 大胶囊 Tab / 大胶囊输入框（status-dot、composer 提交钮除外）。
2. ❌ 任何 > 10px 的圆角。
3. ❌ 大面积彩色卡片铺满内容区；卡片套卡片。
4. ❌ 硬编码颜色 hex / rgb（必须走 `var(--*)`）；为暗色主题写独立硬编码覆盖。
5. ❌ 厚重投影、`box-shadow` 大于规范档。
6. ❌ 渐变按钮（除「新建」入口的唯一品牌渐变）、渐变背景大块使用。
7. ❌ emoji 当图标；混用图标库。
8. ❌ 正文超过 1rem、页面标题超过 2rem、出现非规范档字号。
9. ❌ 微标签不用 mono / 不大写 / 不加宽字距。
10. ❌ hover 位移动画（除 icon 按钮 -0.5px）、scale 动画、>300ms 过渡、级联延迟。
11. ❌ 玻璃拟态用在内容卡片上。
12. ❌ 出现设计规范之外的新强调色。

---

## 11. 验收 Checklist

提交前端改动前逐条自查：

- [x] 所有颜色/圆角/字号/间距均来自 `tokens.css` 变量，无硬编码。
- [x] 按钮直角；组件圆角 ≤ 6px（气泡/输入器 10px）；无胶囊。
- [x] 所有标签/徽标/元数据为 mono + 大写 + 宽字距。
- [x] 页面只有一处主色实底强调；主按钮浅主题墨青底白字、深主题电光墨青底黑字；无外发光。
- [x] 区块分割用 1px 细线，没有色块堆叠。
- [x] 动效 ≤180ms 且仅 opacity/transform/颜色；loading 用转圈或脉冲点。
- [x] 图标全部 lucide、stroke 2、规范尺寸。
- [x] 明暗两主题均目检通过（对照 `examples/index.html`）。
- [x] 移动端 760px 下单列、几何语言不变。


### 11.1 验收证据与保留项（2026-10-15）

当前为 **9/9**。第五轮完成原生字段标签 / 元数据、按交互层的单点强调，以及全局对话入口的滚动安全区。完整前端测试 **751 pass / 0 fail**（178 个文件），lint、build、`git diff --check` 通过。自动合同由 `Global.styles.test.js`、`Global.typescale-contract.json`、`Global.inlineStyles.test.js`、`Sessions.styles.test.js`、`Metadata.styles.test.js` 与组件测试共同覆盖。0.3 / 5.8.1 的多卡与模态层解释经用户于 2026-10-15 确认；其余条文未放宽。

| 已验收条款 | 证据 |
|---|---|
| 颜色 / 圆角 / 字号 / 间距令牌 | 全部 78 个前端 CSS 纳入同一合同，禁止 hex / rgba、数值圆角、未登记字号 / padding / margin / gap；新文件不能跳过检查。10 个固定字号档 + 响应式标题、12 个间距档由规范与唯一 tokens 定义共同检查。局部变量只可引用规范令牌，font 简写不能藏入裸字号；JSX 仍仅允许 7 处动态几何表达式。第 4 节结构例外精确登记 12 条，见下文 |
| 圆角与按钮几何 | 非气泡 / 输入器的 `--radius-lg` 已迁移到 `--radius-md`；数值圆角只保留 0 与明确圆形例外；全局测试精确限制 6 组大圆角选择器，圆形白名单不可隐式扩展。真实页面可见按钮圆角检测通过 |
| 细线分割 | 延续前三轮证据；本轮任务、运行、设置分区仍使用中性底和 1px 边框，测试禁止渐变卡片与外发光 |
| 动效 | 全量 CSS 扫描只允许 ≤180ms 的 opacity / transform / 颜色过渡；删除 left / width / scale 等动效。循环动画精确白名单只含 1s spinner、1.4s running pulse；品牌加载器现按 6 节的 2026-10-29 补充使用持续爬行动画。参考组件入场同步为 180ms |
| 图标 | JSX 全量检查 lucide 导入、13 / 14 / 15 / 16 / 34px 尺寸及 stroke 2；CSS 描边同查，按钮图标为 14px。真实页面检测所有可见 lucide 的计算尺寸；无彩色实心闪电 |
| 双主题与参考页 | 示例页 textarea 和字体 URL 转义修复，html5lib 全页解析 0 错误。参考 Tab 同步中性底 + 2px 下划线；换新本地端口复核以排除浏览器旧 CSS 缓存。参考页完整 light / dark × 980 / 760 截图与真实页逐项对照 |
| 760px 几何 | 首页、任务列表 / 看板 / 详情、执行记录 Coding Tool、会话、项目与设置各分区 light / dark × 980 / 760 检查；高级六节另行展开检查。无页面横向溢出，发送按钮命中通过；看板保留其既有容器内横向滚动 |

证据目录：`/tmp/xuanwu-round4/`。`home-*`、`tasks-list-*`、`tasks-board-*`、`task-detail-*`、`run-conversation-*`、`session-*`、`projects-*`、`settings-*` 和 `global-composer-*` 含原始截图、`.txt` 布局 / 发送按钮命中、`*-audit.json` 可见主按钮 / 图标 / 圆角检测；`example-*-full.png` 是参考页全页截图，`example-html-validation.json` 是 HTML 解析结果。早期加载态截图已以加载完成截图替换；加载器本身也做了目检。没有发送消息、点击实际审批 / 命令或保存配置。

| 第五轮补齐的条款 | 证据与边界 |
|---|---|
| 所有标签 / 徽标 / 元数据统一排版 | 165 个共享语义选择器：字段文本独立 `ds-mono-label` span；原生 time / dt / th 分别作为时间戳、事实键、列标题，未将 dd / td 值、表单正文、按钮统一大写。执行预设、自动化、连接与技能字段保留原控件、选项、关联与事件；19 个 JSX 文件去除样式 span 后的语义 AST 等价。源码回归与真实页面计算样式逐项检查 mono / uppercase / tracking，控件值不继承大写 |
| 同一交互层仅一处主色实底强调 | 重复审核 / 会话审批 / 命令 / 设置卡操作统一 secondary；OAuth 入口、自动化单卡操作及重复空态入口让位于页面主操作。检测脚本识别实际最上层模态并排除遮罩后背景。56 组复杂视图均 ≤1 个主色实底：6 个高级分区同时打开、MCP / 记忆有效未保存草稿、OAuth 登录与可用保存按钮同屏、全局 composer 展开、3 张首页审核卡、2 张会话审批卡及双模态叠层。双模态仅计顶层 1 个按钮，明确排除底层 2 个 |
| 浮窗与底部内容可达性 | 主 flex 视口预留折叠条高度 + 既有底偏移 + 8px 间隙，内部设置 / 任务 / 执行记录滚动视口随之让位；页面已有 composer 时沿用隐藏全局入口规则。52 组浅深 × 980 / 760 滚到底检查，0 个内容控件与折叠条相交；普通页仍可展开并输入，全局发送按钮命中通过 |

第五轮证据：`/tmp/xuanwu-round5/`。`metadata/` 含真实页面截图和 `*-labels.json`（正向元数据、反向控件大小写）；`safearea-before/` / `safearea-after/` 复现与验证底部入口；`emphasis/` 含层级识别、背景排除与主按钮计算颜色；`fixtures-manifest.json` 标明临时前端夹具。首页多审核卡、自动化非空数据、会话双审批与双模态为夹具；设置、OAuth、任务、执行记录与滚动安全区为真实页面。夹具入口已从仓库删除，仅在 `/tmp` 保留复现副本。未提交表单、触发 OAuth 登录、发送消息或执行真实审批 / 命令。没有剩余未勾项；完整待处理聚合与 D 阶段后端合同仍属于产品计划，不属于已完成的视觉验收。

白名单边界：大圆角仅 6 组气泡 / composer 选择器；50% 仅状态点、中性指示点、spinner 与 composer 提交钮；15 个循环动画选择器加 1 处执行摘要 spinner 时长覆盖。JSX 内联为 3 处数据进度宽度、2 处编辑器 minHeight、1 处看板列数宽度、1 处浮层坐标（定位函数也检查）。未新增 rgba / hex 颜色例外；字号 / 间距三批迁移已完成。2px 微间距按标签内边距、堆叠文本、紧凑列表、行内代码四类语境与属性登记，14 / 18px 仅面板 / 页面内边距。


三批迁移记录（2026-10-14）：`501fb20f` 定义字号 / 间距合同；`ec99831b` 基础 / 会话 / 编辑器；`b1cc0503` 按确认后的微间距语境回调 35 条声明；`1e93d891` 任务 / 首页 / 执行记录；`e247de0f` 完成设置 / 连接 / 历史和记忆标签区分。第一、二批分别 744 tests，第三批 746 tests，均通过 lint / build / diff 检查。

新增证据：`/tmp/xuanwu-typescale/` 下 `tokens/`、`batch-1/`、`micro-fix/`、`batch-2/`、`batch-3/`。每批 `before/`、`after/` 与 `compare-*.png` 保留浅 / 深 × 980 / 760 对照；`changes.json` 与 `changes-over-1px.md` 记录声明映射及较大变化。第三批 60 个视图包括设置分区、高级六节、项目编辑及三种连接抽屉；AI 页面证据已等待工具列表加载完成，记忆页 `*-labels.json` 区分标签和控件计算样式。未保存配置、创建任务 / 记忆、发送消息或执行真实审批 / 命令。

数值结构例外共 12 条，全部精确限定文件 / 选择器 / 属性 / 值并注明原因：品牌标记 46px + 标签内边距、侧栏折叠菜单 32px + 两侧 16px、登录显隐控件 36px + 8px、两处 26px 头像加 20px 会话对齐、`.sr-only` 的 -1px 裁切、行内代码相对父字号缩放、首次引导的 58px 密码动作避让、助手连接的 64px 密码动作避让、86px 运行字段列 + 10px 间隙。它们保持既有控件几何，不是任意字号或留白豁免；测试同时拒绝未知别名、任意 calc 及过期例外。

全局对话入口与正文共用纵向 flex 容器，折叠和展开都按实际高度占位。页面或模态自带输入器时沿用隐藏全局入口的规则。手机底部内边距取 `--space-2` 与系统安全区的较大值，列表末项及消息「立即分拣」在两种状态下都应可见、可点。

### 11.2 新玄武工作台（2026-12-28）

以下约定仅用于 `backend-ts/src/core/web`，由 `shell.css`、`workspace.css` 和 `projectSettings.css` 实现。共享组件、明暗主题和令牌保持一致。

- 左栏使用 `--sidebar-width`、`--bg-primary` 和龟甲标志。搜索用字标旁的放大镜，收起侧栏和切到窄屏后仍可用。一级导航依次为待我处理、对话、看板、会话、日报，按插件可用性显示。当前项使用 `--primary-glow` 浅底和 `--primary` 文字，无编号。底部只保留设置和主题切换。980px 及以下切换为顶部菜单。
- 首页、对话、看板、会话、日报和任务单页使用 `--bg-card` 实底。首页和任务单页内容最大宽度为 `--sessions-message-max-width`，采用 1.9fr、1fr 两栏，760px 及以下单栏。对话阅读区为 `--composer-max-width`。主要正文和按钮用 `--text-base`，对话桌面正文及任务标题下的摘要用 `--text-xl`，窄屏回到 `--text-base`。
- 首页把决定、个人待办、稍后处理放在左边，进度、等待、交付和提醒放右边。请求卡复用 `ds-request-card`，操作统一放到标题下方。日常文案不强制等宽大写。待办角标和标题共享决定数，倒计时不计入。只在标题和操作真正露出后报告已看到。
- 网页和桌面工作台的侧栏数字角标统一靠右。单个数字显示为 20px 圆形，使用 `--radius-lg`，多位数字按需加宽，超过 99 显示 99+。零值不显示。对话角标只计未读回复、主动消息和提醒，读到最新消息后清零。
- 首页、对话和任务单页使用同一个贴底输入器。输入区随内容增高，其他页仍用右下角浮窗，滚动区预留 72px。首页输入可发送时，新建任务按钮退为次级。对话按需展开搜索和跟进栏，保留来信入口。用户可以用 `@项目名` 指明项目，筛选不改变消息内容。
- 任务单页按真实内容提供交付结果、执行过程、原始要求和历史记录。右侧放状态、操作、任务信息和提交。需要决定时用 `--warning`，窄屏将操作移到标题下。看板窄栏仍展示完整详情。
- 全局看板、会话和日报各自提供顶部项目筛选，选「全部项目」恢复全量视图。看板在 760px 及以下按状态纵向排列。日报选择项目后按当天归档的完整项目名显示记录和验收说明，跨天保留选择，当天没有记录时明确告知。全部项目下，当天有玄武写好、主人却自己回了的，末尾加「回话对照」一节：沿用日报的两栏条目，依次是对方说的、玄武写的、你发的，组与组之间用 `--border-light` 细线分开，没有就不显示。
- 项目插件开启时，在「设置」中提供「项目」分类。列表右上角提供「添加项目」，空列表也能使用。弹窗复用任务表单外壳，依次选择执行电脑、填写项目目录和可选名称，可展开填写默认执行配置、项目简介和别名。提交失败就地提示并保留输入。列表按名称、别名和目录搜索，详情集中管理项目资料、常用链接、默认设备、工作目录和执行助手。每台电脑的并发上限仍在「设置 → 连接 → 设备」。首次设置保留精简的项目确认步骤。
- 项目详情在标题下集中展示默认执行电脑、工作目录、Code Agent、模型名、思考深度、执行速度。桌面两列，760px 及以下单列。字段变动后统一「保存配置」，保存结果就地显示。选择电脑时限定已有目录和该电脑上报的助手，模型名允许手填或留空，助手不支持的选项禁用。项目资料编辑和目录移除各自独立操作。项目页不再提供推送和上线配置。
