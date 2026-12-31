# QQ Intelligence · QQ 群技术情报助手

**当前状态：采集器已通过本地模拟验收；真实 QQ 接入等待 LLBot 人工审核。**

## 项目用途

这是一个供个人使用的技术信息整理工具。它通过 LLBot 的 OneBot 11 接口，被动接收已授权且在白名单中的 QQ 群消息，整理关于模型、论文、开源项目、训练与部署经验等技术讨论。采集器只保存文本、资源链接、时间、消息索引和必要的回复索引，不主动发群消息、不下载附件、不保存发送人资料或完整 OneBot 事件。正文仍可能含个人信息，因此原始文本不公开，后续对外部模型的调用须先做脱敏处理。

## 架构与进度

```text
已授权的 QQ 群 → LLBot → OneBot 11 WebSocket → 群白名单 → 消息规范化 → SQLite
                                                                  │
                                                                  └─ 规划：脱敏 → DeepSeek → JSON/Markdown → 私人 Telegram
```

| 模块 | 当前进度 |
| --- | --- |
| OneBot 接收 | 已实现连接状态、心跳和断线重连；使用本地模拟 WebSocket 验证。此版本只消费事件，不发 OneBot API 动作。 |
| 白名单与规范化 | 已实现；支持消息段数组和 CQ 字符串，保留正文链接及部分卡片链接，回复仅保存引用 ID。 |
| SQLite | 已实现持久化；按群和消息 ID 去重，已测试关闭并重开数据库后的行为。使用新表，未迁移旧库。 |
| 真实 QQ 联调 | 等待项目方审核和本人授权。尚无来自真实 QQ 的验收记录。 |
| 历史补抓与缺口追踪 | 待验证 LLBot 历史扩展的实际返回与范围；当前重连不补抓，不能保证断线期间的消息完整。 |
| 日报与推送 | 规划使用 DeepSeek、Markdown 和官方 Telegram Bot API，使用 Docker Compose 和 systemd Timer 在北京时间 21:00 调度；尚未启用。 |

技术栈：Node.js 24+、TypeScript、`ws`、Node 内置 `node:sqlite` 和 `node:test`。项目沿用旧采集器的白名单、消息规范化和预编译 SQLite 写入思路，移除了对 NapLink/NapCat 的运行时依赖。

## 复现模拟验收

```sh
npm ci
npm run check
npm test
```

所有用例都以 `[MOCK]` 标记，事件夹具为手工构造；测试只使用回环地址上的模拟 OneBot 服务和自动清理的临时 SQLite 数据库。无需 QQ 登录、LLBot Auth Token 或任何 API 密钥。

## 采集器配置（授权后联调用）

`npm start` 启动采集器。以下变量由部署环境提供；此处仅展示格式。

| 环境变量 | 用途 |
| --- | --- |
| `QQ_TARGET_GROUP_IDS` | 必填，逗号分隔的群 ID 白名单；可配置多个群，例如模拟 ID `10001,10002`。 |
| `ONEBOT_WS_URL` | 必填，LLBot 正向 WebSocket 地址；不在 URL 内附加凭据。非受信任网络应使用 `wss`，不要公开发布 OneBot 接口。 |
| `ONEBOT_ACCESS_TOKEN` | OneBot 接口配置鉴权时使用，从独立的部署密钥配置中注入。 |
| `QQ_DB_PATH` | 可选，默认 `./data/messages.db`；部署时应位于私有持久目录。 |

## 审核截图参考

- 项目用途和进度：本 README 的顶部及「架构与进度」。
- 对接代码：[src/onebot.ts](src/onebot.ts) 和 [src/ingest.ts](src/ingest.ts)，展示接收 OneBot 事件与白名单过滤。
- 持久化：[src/database.ts](src/database.ts)，展示实际保存字段与去重规则。
- 验收证据：`npm test` 的 `[MOCK]` 结果；[test/mock-onebot.ts](test/mock-onebot.ts) 可证明样例来源。

公开仓库只包含项目源码、合成测试数据和文档。部署配置、凭据、会话、数据库和真实聊天内容不属于发布范围。
