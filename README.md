# gt-plugin

米游社极验自动过码的 Yunzai 插件。

- **自动**：监听 `mys.req.err`，遇到 `1034 / 5003 / 10035` 时后台过码，成功后重放原请求
- **手动**：`#米游社验证` 立即跑一次
- 过码方式：本地无头 Chrome 打开 bind 产品页，识别缺口 + 人类轨迹拖拽，拿 `geetest_validate`

## 安装

1. 目录放到 Yunzai 的 `plugins/gt-plugin`
2. 浏览器来源（按优先级）：
   - **复用 Yunzai 渲染器**：自动 `import('../../../lib/renderer/loader.js')`，取 `Renderer.getRenderer('puppeteer').browser`，只开 page、关 page，不关 browser
   - **自备 Chrome**：渲染器不可用时才回退，此时需要系统 Chrome 或 `config/config.json` 里的 `chromePath`
3. 需要手动命令时，把 `config/config.example.json` 复制成 `config/config.json` 再填；自动模式不需要 cookie
4. 重启 Yunzai

## 工作方式

自动：

```
miao 请求 → retcode 1034
  → 插件给当前 mysApi 注入 createVerification / verifyVerification
  → mysApi.getData('createVerification')   （DS、Cookie、device 全用 miao 的）
  → 本地 Chrome 过码 → geetest_validate
  → mysApi.getData('verifyVerification', validate)
  → e.isVerify = true → 重放原请求
```

失败返回原错误（`options.res`），不吞、不抛。

## 命令

- `#米游社验证`：手动跑一次
- `#米游社验证状态`：看上一次结果

## 配置

```json
{
  "cookie": "",
  "deviceId": "",
  "deviceFp": "",
  "appVersion": "2.40.1",
  "chromePath": "",
  "attempts": 3,
  "cooldown": 25000,
  "offset": 0
}
```

`attempts` 只影响手动命令；自动模式每次重新取 challenge 重试。

## 注意

- 同一时间只跑一个 Chrome，插件内部有串行队列
- 极验按 IP 限流，连续失败会 `forbidden`，冷却后重试
- GT-Manual 也占用 `#米游社验证`，两个插件同时装会重复响应，留一个即可
- 运行环境需要是 Miao-Yunzai / TRSS，它们会发 `mys.req.err`