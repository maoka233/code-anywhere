# Code Anywhere

Code Anywhere 将 Mac 上的 Pi、Claude Code 和 Antigravity CLI 接到同一个网页工作台。浏览器或手机可以按工作区打开会话、查看流式回答和工具执行进度，断线后回到原会话。项目早期名为 Pi Anywhere，部分命令、应用标识和数据目录沿用这个名称。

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

## 开发与验证

```sh
npm test
npm run build
```

`server/` 管理本机宿主、会话和 CLI 连接，`shared/` 包含共享协议，`web/` 和 `public/` 提供网页和 PWA，`src-tauri/` 提供桌面外壳。macOS 用户可在构建后运行 `npm run install:mac` 安装用户级启动服务。桌面应用可用 `npm run desktop:build` 构建，需要 Rust 和 macOS 开发工具。

网页内置 Inter 和 JetBrains Mono。对应字体的授权文件随字体保存在 `web/fonts/`。
