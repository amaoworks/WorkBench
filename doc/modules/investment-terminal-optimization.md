# 投资终端体验差距分析与优化清单

本文档对照 TradingView Trading Terminal（`https://trading-terminal.tradingview-widget.com/`）与当前基于 Lightweight Charts 实现的投资终端（[web/src/modules/investment/preview](../../web/src/modules/investment/preview)），梳理功能、交互与视觉细节差距及分阶段优化方案。模块现有设计见 [Investment 投资](investment.md)。

## 优先级总览

| 阶段 | 核心改造项 | 预期收益 |
|---|---|---|
| **P0：质感与基础看盘手感（已完成）** | 价格/涨跌/成交量格式化、4px 面板间隙与可拖拽分隔条、自定义下拉控件、图表底部区间/刻度/时钟栏、滚左自动加载历史、图例指标实时读数与行内操作、全局键入搜股与防抖联想 | 快速消除“半成品感”，视觉密度与基础看盘效率对齐主流交易终端 |
| **P1：图表内交易联动（已完成）** | 主图持仓成本线与活动挂单线、图例 Bid/Ask 快捷买卖按钮、右侧可停靠下单面板（预填价/预估金额/快捷仓位）、持仓行一键平仓、右侧栏接入价格监控 | 打通看图与下单闭环，具备完整的 Trading Terminal 核心体验 |
| **P2：画线、指标与自选深度优化（已完成）** | 画线实时预览/点选拖拽/浮动属性条、测距尺与磁铁模式、水平线价签与斐波那契色带、补齐 EMA/BOLL/VWAP、自选拖拽/列排序/分组折叠/报价闪烁、详情区当日区间条与买卖盘条 | 补齐高频技术分析与自选管理能力 |
| **暂不投入** | 4/8 联屏多图同步、DOM 深度订单簿、复杂波浪/谐波画线、自定义指标脚本语言 | 在 Lightweight Charts 上维护成本高，不符合个人工作台定位 |

---

## 一、图表内交易联动

当前交易面板与主图割裂，缺少 Trading Terminal 核心的“所见即交易”能力。

| 差距项 | 当前实现 | 优化目标 | 涉及文件 |
|---|---|---|---|
| 主图持仓线与挂单线 | 仅切换至「成交」标签时渲染历史成交箭头；`TradingDock` 默认折叠延迟挂载，看图期间看不到当前标的仓位与挂单 | Schwab 授权有效时后台同步当前账户持仓与活动订单，在主图绘制持仓成本线（方向/数量/浮盈/快捷平仓）与活动挂单虚线（限价/止损价/改单/撤单） | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[TradingPanel.tsx](../../web/src/modules/investment/preview/TradingPanel.tsx) |
| 图例区 Bid / Ask 快捷买卖 | 报价 schema 已包含 `bid` / `ask` 字段，但终端未展示 | 图例下方提供可开关的 `卖出价 \| 点差 \| 买入价` 快捷按钮，点击直接带入方向与价格打开下单面板 | [schema.ts](../../web/src/modules/investment/schema.ts)、[InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx) |
| 下单面板形态与交互 | 居中模态框 + 原生 `<select>`，遮挡 K 线；限价单不显示最新价/买一卖一，也不自动预填；无预估金额与购买力/可卖持仓提示 | 支持右侧栏停靠的 Order Panel；红绿分段大按钮区分买卖；标签页切换市价/限价/止损/止损限价；自动预填当前价并计算预估成交额；提供快捷数量/仓位比例按钮 | [OrderPanel.tsx](../../web/src/modules/investment/preview/OrderPanel.tsx) |
| 持仓表快捷操作 | 持仓表纯展示，无盈亏百分比、市值列及快捷交易操作 | 补充市值与盈亏百分比列，行内提供一键「平仓」/「加仓」回填下单面板 | [TradingPanel.tsx](../../web/src/modules/investment/preview/TradingPanel.tsx) |

---

## 二、图表核心交互与看盘细节

| 差距项 | 当前实现 | 优化目标 | 涉及文件 |
|---|---|---|---|
| 历史 K 线加载 | 依赖左下角「加载更早」手动按钮 | 监听 `subscribeVisibleLogicalRangeChange`，向左拖动接近历史边界时自动静默回补 | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx) |
| 底部区间栏、刻度与时钟 | 底部 footer 仅展示行情源与版权文本 | 左侧增加 `1D / 5D / 1M / 3M / 6M / YTD / 1Y / 5Y / All` 快捷区间；右侧增加实时美东时钟（`HH:mm:ss ET`）、`%`（百分比）/ `log`（对数）/ `auto`（自动缩放）切换及「回到最新」悬浮按钮 | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[preview.css](../../web/src/modules/investment/preview/preview.css) |
| 图表类型与参考线 | 写死 `CandlestickSeries`；扩展/24H 时段无盘前盘后背景区分；无昨收线和收盘倒计时 | 顶栏提供蜡烛图/空心蜡烛/美国线/折线/面积图切换（Lightweight Charts v5 原生支持）；盘前/盘后/夜盘区域增加浅色背景带；补充昨收虚线与当前 K 线收盘倒计时 | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx) |
| 图例 OHLC 与指标数值 | 涨跌按单根 K 线 `close - open` 计算；指标芯片仅展示静态名称（如 `MA (20)`），无法直接隐藏/编辑/删除 | 涨跌改为相对前一根收盘价计算；十字线移动时同步展示各主/副图指标实时数值；图例指标芯片内嵌「显隐 / 编辑 / 删除」按钮；RSI 副图补充 30/70 参考线及背景带 | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[chartOverlay.ts](../../web/src/modules/investment/preview/chartOverlay.ts) |
| 全局快捷键与右键菜单 | 搜股需点击按钮并回车触发，无防抖即时搜索；无图表右键菜单 | 支持任意处键入字母唤起搜索、输入防抖即时联想、上下键选择结果；`Esc` 取消画线、`Delete` 删除选中画线、方向键切换自选；图表右键支持「在此价位下单 / 添加水平线 / 添加价格监控 / 复位视图」 | [SymbolSearch.tsx](../../web/src/modules/investment/preview/SymbolSearch.tsx)、[InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx) |

---

## 三、画线工具与技术指标

| 差距项 | 当前实现 | 优化目标 | 涉及文件 |
|---|---|---|---|
| 画线交互方式 | 确定首点后无实时橡皮筋预览；画完后不可点选、不可拖拽锚点，修改需进对象弹窗手填 UTC 时间和数字价格 | 绘制过程跟随光标实时预览；支持点击命中选中与拖拽端点/整线移动；选中后弹出浮动属性条（颜色/线宽/线型/删除） | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[chartOverlay.ts](../../web/src/modules/investment/preview/chartOverlay.ts)、[ChartTools.tsx](../../web/src/modules/investment/preview/ChartTools.tsx) |
| 画线渲染细节 | 水平线走自定义 Canvas 未在价格轴显示标签；斐波那契仅画线条和比例数字 | 水平线在右侧价格轴显示价位标签；斐波那契增加半透明色带填充与各档对应价位标注 | [chartOverlay.ts](../../web/src/modules/investment/preview/chartOverlay.ts) |
| 画线工具覆盖度 | 仅支持趋势线、水平线、斐波那契回撤 3 种 | 左侧工具栏补齐测距尺（显示涨跌幅/点数/K 线数/耗时）、磁铁吸附（吸附 OHLC）、射线、矩形/价格区间、一键隐藏/清空所有画线 | [ChartTools.tsx](../../web/src/modules/investment/preview/ChartTools.tsx)、[layoutSchema.ts](../../web/src/modules/investment/preview/layoutSchema.ts) |
| 技术指标种类与添加流程 | 仅暴露 MA、RSI、MACD（`ema()` 已实现但未暴露）；添加需 4 步表单操作，不支持暂隐 | 暴露并补齐 EMA、布林带（BOLL）、VWAP；弹窗改为「搜索 + 一键点击添加」列表；支持显隐切换而非只能删除 | [ChartTools.tsx](../../web/src/modules/investment/preview/ChartTools.tsx)、[chartOverlay.ts](../../web/src/modules/investment/preview/chartOverlay.ts)、[layoutSchema.ts](../../web/src/modules/investment/preview/layoutSchema.ts) |

---

## 四、右侧边栏、自选表与报价详情

| 差距项 | 当前实现 | 优化目标 | 涉及文件 |
|---|---|---|---|
| 右侧图标栏与面板缩放 | 右侧栏固定宽 `292px`，底部交易栏仅 `248px` / `42vh` 两档硬切，无拖拽分隔条 | 增加图表/右栏、自选/详情、图表/底栏之间的可拖拽分隔条并持久化尺寸；最右侧增加垂直图标条切换「自选与详情」「下单面板」「价格监控」「对象树」 | [preview.css](../../web/src/modules/investment/preview/preview.css)、[InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx) |
| 自选表交互与空间利用 | `54px` 操作列常驻挤占数字空间；排序只能逐格点上下箭头；无法直接在自选内搜股添加；分组不可折叠 | 操作按钮改为悬停/聚焦浮层显示；支持列头点击排序（代码/现价/涨跌幅）、拖拽排序、分组折叠、列表内 `+` 直接搜索添加标的；报价变动时增加短暂涨跌色闪烁 | [WatchlistsPanel.tsx](../../web/src/modules/investment/preview/WatchlistsPanel.tsx)、[preview.css](../../web/src/modules/investment/preview/preview.css) |
| 报价详情信息与联动 | 仅平铺 5 项键值统计；未接入本仓库已有价格监控能力 | 利用已有行情数据增加当日价格区间进度条（`low` —●— `high`）与 Bid/Ask 买卖盘条；提供「添加价格监控」快捷入口，复用 `/api/modules/investment/monitor` | [QuoteDetails.tsx](../../web/src/modules/investment/preview/QuoteDetails.tsx)、[MonitorSidePanel.tsx](../../web/src/modules/investment/preview/MonitorSidePanel.tsx) |

---

## 五、视觉规范与金融终端质感

| 差距项 | 当前实现 | 优化目标 | 涉及文件 |
|---|---|---|---|
| 数字精度与紧凑单位 | `maximumFractionDigits: 6` 且无最小小数位，价格列小数点无法对齐（如 `185.5`、`185`）；成交量原样输出长数字易撑宽 | 常规股价固定 2 位小数（极低价位保留 4 位），涨跌幅固定 `±0.00%`；成交量格式化为 `K` / `M` / `B` 紧凑单位 | [quoteFormat.ts](../../web/src/modules/investment/preview/quoteFormat.ts) |
| 原生 `<select>` 与面板层次 | 行情时段、自选列表、交易账户使用原生 `<select>`，深色模式风格割裂；各区仅以 1px 细线分隔 | 替换为统一样式的自定义下拉菜单；主布局采用 4px 背景间隙槽（gutter）分隔顶栏、左栏、主图、底栏与右侧栏 | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[WatchlistsPanel.tsx](../../web/src/modules/investment/preview/WatchlistsPanel.tsx)、[TradingPanel.tsx](../../web/src/modules/investment/preview/TradingPanel.tsx)、[preview.css](../../web/src/modules/investment/preview/preview.css) |
| 窗口工具与截图 | 缺少全屏、隐藏工作台顶栏铺满及导出截图入口 | 顶栏右侧补齐页面铺满（沿用服务端 `view` 偏好）、浏览器全屏及图表截图导出（调用 `chart.takeScreenshot()`） | [InvestmentPreview.tsx](../../web/src/modules/investment/preview/InvestmentPreview.tsx)、[InvestmentPage.tsx](../../web/src/modules/investment/InvestmentPage.tsx) |
