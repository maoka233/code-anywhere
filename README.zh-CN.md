# Code Anywhere

Code Anywhere 将 Mac 上的 Pi、Claude Code 和 Antigravity CLI 接到同一个网页工作台。浏览器或手机可以按工作区打开会话、查看流式回答和工具执行进度，断线后回到原会话。项目早期名为 Pi Anywhere，部分命令、应用标识和数据目录沿用这个名称。

[English](README.md) · [手机界面](docs/media/workbench-mobile.png)

![Code Anywhere 桌面工作台中的会话列表、消息和输入框](docs/media/workbench-desktop.png)

截图来自独立工作区中运行的真实界面，桌面和手机视图显示同一段预先编写的示例对话。

## 从源码运行

需要 Node.js 22.19 或更高版本和 npm。Pi 通过 npm 依赖安装。使用 Claude Code 或 Antigravity 时，还需要对应的本机客户端和你自己的授权。

在项目根目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

保持服务运行，在另一个终端进入相同目录，生成一次性配对链接。

```sh
npm run pair
```

打开终端输出的链接，或访问 `http://127.0.0.1:4317` 并输入配对码。进入工作台后选择本地工作区，在相应引擎中配置自己的上游或账户。配对链接和配对码应由你自己保管。

## 从手机访问

宿主只监听本机回环地址。将自己的 HTTPS 反向代理或隧道指向 `http://127.0.0.1:4317`，并在应用数据目录的 `config.json` 中设置 `publicOrigin` 为该 HTTPS 入口，例如 `https://code.example.com`。保留文件中其他配置项，重启宿主使设置生效，然后在手机上打开该入口并使用新配对码连接。

macOS 默认数据目录为 `~/Library/Application Support/Pi Anywhere`，也可用 `PI_ANYWHERE_DATA` 指定独立目录。生成配对链接时使用与服务相同的数据目录。

## 通过 Pi 使用 Grok

在 Pi 页面打开 **设置 → 模型上游 → 新增上游**，填写自己的 xAI API Key、上游名称和基础地址 `https://api.x.ai/v1`。对支持 Responses 的模型选择相应协议，点击 **读取模型列表**，选中自己的账户可用的模型，点击 **保存上游**。随后可以在会话中切换，或为新对话设为默认上游。[上游设置界面](web/ProviderSettings.tsx) · [xAI Responses API](https://docs.x.ai/developers/rest-api-reference/inference/responses)

当前代码在 Pi 的 xAI 模型目录中查询已知的 `grok-*` 模型，另为 `grok-4.7` 保留了 Responses、图文输入和推理强度配置。可用模型以账户实际返回为准。[模型处理代码](server/providers.ts) · [版本内的模型配置](server/model-profile-updates.ts)

安装依赖后，可以在项目根目录运行以下测试，无需 API Key。

```sh
node --import tsx --test tests/model-discovery.test.ts tests/providers.test.ts tests/request-compat.test.ts
```

测试使用本机回环 HTTP 服务和临时配置，检查模型列表去重、密钥只发送给原上游、会话切换时保留推理偏好，以及 Grok 测试模型的可选推理等级。实际模型调用需要自己的凭据。

## 断线和并发

手机恢复连接后，会从事件游标继续读取，必要时重新获取会话快照。恢复连接不会重新发送上一条提示词。同一个工作区里的独立会话可以并行，涉及同一份原生会话历史的操作会协调执行。[连接测试](tests/connection-transport.test.ts) · [浏览器断线用例](scripts/connection-recovery-e2e.ts) · [会话并发测试](tests/session-concurrency.test.ts)

## 开发与验证

```sh
npm test
npm run build
```

`server/` 管理本机宿主、会话和 CLI 连接，`shared/` 包含共享协议，`web/` 和 `public/` 提供网页和 PWA，`src-tauri/` 提供桌面外壳。macOS 用户可在构建后运行 `npm run install:mac` 安装用户级启动服务。桌面应用可用 `npm run desktop:build` 构建，需要 Rust 和 macOS 开发工具。

## 许可

项目代码采用 [MIT 许可证](LICENSE)。内置字体 Inter 和 JetBrains Mono 的授权见 [web/fonts/](web/fonts/)。
