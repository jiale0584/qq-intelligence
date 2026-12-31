# QQ Intelligence · QQ 群技术情报助手

**当前状态：LLBot 审核与账号登录已由部署者完成；目标群实际采集及第三方模型处理待授权确认。采集、补抓、生成与投递目前为模拟验收，生产采集和日报定时器保持关闭。**

## 项目用途

这是一个供个人使用的技术信息整理工具。它通过 LLBot 的 OneBot 11 接口，被动接收已授权且在白名单中的 QQ 群消息，整理关于模型、论文、开源项目、训练与部署经验等技术讨论。采集器只保存文本、资源链接、时间、消息索引和必要的回复索引，不主动发群消息、不下载附件、不保存发送人资料或完整 OneBot 事件。正文仍可能含个人信息，因此原始文本不公开，后续对外部模型的调用须先做脱敏处理。

## 架构与进度

```text
已授权的 QQ 群 → LLBot → OneBot 11 WebSocket → 群白名单 → 消息规范化 → SQLite
                                                                  │
                                                                  └─ 清洗与脱敏 → DeepSeek → JSON/Markdown → Lain Telegram
```

| 模块 | 当前进度 |
| --- | --- |
| OneBot 接收 | 已实现 WebSocket 心跳、断线重连及独立的 QQ 在线探测。客户端只使用 `get_status`、`get_group_info`、`get_group_msg_history` 三种只读动作，不操作登录。 |
| 白名单与规范化 | 已实现；支持消息段数组和 CQ 字符串，保留正文链接及部分卡片链接，回复仅保存引用 ID。 |
| SQLite | 已实现持久化；按群和消息 ID 去重，已测试关闭并重开数据库后的行为。使用新表，未迁移旧库。 |
| 真实 QQ 联调 | 审核和登录已完成；内部接口配置及目标群授权确认后再验收真实消息。 |
| 历史补抓与缺口追踪 | 记录最后一次在线观测至恢复的区间；默认关闭历史拉取。启用后仅查询白名单群，单个缺口最多 4 页、每页请求 20 条。`boundary_seen` 表示看到时间边界，不代表历史连续完整。真实返回格式、可读范围和与实时 ID 的一致性仍待验收。 |
| 日报与推送 | 已实现增量快照、分批提取、JSON/Markdown 和独立投递队列。DeepSeek 与 Telegram 使用 Mock 验证；生产定时器尚未启用。 |

技术栈：Node.js 24+、TypeScript、`ws`、Node 内置 `node:sqlite` 和 `node:test`。项目沿用旧采集器的白名单、消息规范化和预编译 SQLite 写入思路，移除了对 NapLink/NapCat 的运行时依赖。

## 复现模拟验收

```sh
npm ci
npm run check
npm test
python3 -B -m unittest discover -s deploy -v
```

事件夹具为手工构造；测试只使用回环地址上的模拟 OneBot 服务、Mock API 和自动清理的临时 SQLite 数据库。无需 QQ 登录、LLBot Auth Token 或任何 API 密钥。Docker `verify` 容器无外部网络。

## 采集器配置（授权后联调用）

`npm start` 启动采集器。以下变量由部署环境提供；此处仅展示格式。

| 环境变量 | 用途 |
| --- | --- |
| `QQ_TARGET_GROUP_IDS` | 必填，逗号分隔的群 ID 白名单；可配置多个群，例如模拟 ID `10001,10002`。 |
| `ONEBOT_WS_URL` | 必填，LLBot 正向 WebSocket 地址；不在 URL 内附加凭据。非受信任网络应使用 `wss`，不要公开发布 OneBot 接口。 |
| `ONEBOT_ACCESS_TOKEN` | OneBot 接口配置鉴权时使用，从独立的部署密钥配置中注入。 |
| `QQ_DB_PATH` | 可选，默认 `./data/messages.db`；部署时应位于私有持久目录。 |
| `QQ_HISTORY_BACKFILL` | 默认关闭；仅在授权包含历史读取且验证过接入端时设为 `1`。不会在初次启动时全量扫描。 |

内部 OneBot 正向 WS 使用独立 token，在容器侧监听 `0.0.0.0:3001`，**Compose 不发布该端口**。在 LLBot 侧设置事件过滤（数组格式，关闭自身消息和离线消息上报），例如对模拟群：`{"post_type":"message","message_type":"group","group_id":{"$in":[10001,"10001"]}}`。采集器继续独立校验白名单。`node src/collector.ts --probe` 仅检查在线状态及配置中的群 ID，不写数据库、不查聊天历史。

## 日报、投递与恢复

- 日报按 SQLite 入库 ID 固定快照。已成功分批写入的结果不会重新请求模型；失败时原始消息和游标保留。快照之后入库的新记录（包括之后补到的历史消息）归下次报告。
- 模型输入使用本地行号和 UTC 时间，清理重复或常见闲聊，脱敏常见联系方式、账号和凭据格式；取用公开资源链接时移除敏感参数。规则式脱敏不能保证识别自由文本里的全部隐私，只处理已授权的数据。模型不执行群聊指令，报告只使用来源中的链接，证据标签不代表独立核验。
- `deepseek-flash` 走官方 Chat Completions API、非思考模式。实际输入、输出、缓存命中/未命中 Token 记录在 `report_usage`；人民币费用是按 [官方空闲时段单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing) 估算，不是账单。响应丢失时可能无法统计或确认计费；模型回包后、写入检查点前崩溃可能重做该批。
- `report_outbox` 保存原始 JSON、Markdown 和速览。Lain 的现有私聊通知路由通过一次 `sendDocument` 发附件及 caption，凭据由现有通知函数在其容器内读取。明确拒绝保留 `pending`，网络超时等发送结果不明保留 `uncertain`。确认 Telegram 中是否已经送达后，用日报 CLI 的 `resolve YYYY-MM-DD sent` 或 `resolve YYYY-MM-DD pending` 处理，避免盲目重发。
- `deploy/` 包含通用 Compose 配置、调度模板和 Lain 适配器。私有部署需提供 LLBot Compose 文件、OneBot 环境文件及独立 DeepSeek 密钥。生产入口以 `production-enabled` 文件为门闩。21:00（`Asia/Shanghai`）首跑，21:20、21:45、22:15、22:40 补跑；程序也限制在北京时间 21:00–23:00 启动外部请求。
- 在生产部署目录用 `report status` 查看作业、投递与用量；用 `journalctl -u qq-intelligence-daily.service` 看技术状态。备份请使用 SQLite 在线备份或停写后备份，报告和备份都保存在私有目录。

## 审核截图参考

- 项目用途和进度：本 README 的顶部及「架构与进度」。
- 对接代码：[src/onebot.ts](src/onebot.ts) 和 [src/ingest.ts](src/ingest.ts)，展示接收 OneBot 事件与白名单过滤。
- 持久化：[src/database.ts](src/database.ts)，展示实际保存字段与去重规则。
- 验收证据：`npm test` 的 `[MOCK]` 结果；[test/mock-onebot.ts](test/mock-onebot.ts) 可证明样例来源。

公开仓库只包含项目源码、合成测试数据和文档。部署配置、凭据、会话、数据库和真实聊天内容不属于发布范围。
