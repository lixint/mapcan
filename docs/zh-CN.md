# mapcan 简体中文本地化（开发分支）

本分支仅修改本地化资源、界面语言选择、文档标签和版本差异文字，不调整 CAN 数据模型、DBC 编解码或 Excel 表格布局。

## 从源码体验（Windows PowerShell）

需要 Python 3.12+、Node.js（建议使用 CI 的 Node.js 24）、Git、uv。

```powershell
git clone -b feature/zh-cn https://github.com/lixint/mapcan.git
cd mapcan
npm ci
npm run build -w mapcan-web
uv sync --locked --extra desktop
$env:MAPCAN_UI_LANG = "zh"
uv run mapcan app
```

必须先构建 Web 前端，因为官方仓库中已提交的静态资源并未随本分支重新生成。构建后的 Web/桌面编辑器可通过右上方“更多”菜单选择简体中文、English 或 Русский；未保存时不能切换。首次打开默认跟随浏览器语言，也可用 URL 查询参数 ui_lang=zh、en 或 ru。界面语言与协议文档语言独立，新建/导入对话框默认跟随界面语言。

后端 CLI 和服务端提示由启动时的 MAPCAN_UI_LANG 环境变量控制，默认英文；当前中文目录只覆盖常见消息，未翻译项回退英文。界面语言切换不会改变已启动后端进程的语言。生成官方 JSON Schema 时应使用默认英文环境。不要将中文字段标签用于 YAML key 或 DBC 标识符。

## 中文文档导出

协议文档语言使用 ISO 639-1 代码 zh。在导出菜单选择简体中文，或通过 CLI 使用 --lang zh。Excel / HTML / Markdown 共用中文标签；未调整原始布局。PDF 标准模板增加了中文字体回退，需要系统安装思源黑体（Noto Sans CJK SC）、微软雅黑或宋体等可用字体；GOST 模板保持俄语。实际 PDF 排版、中文 DBC 注释编码需验证。

## 测试

```powershell
Remove-Item Env:MAPCAN_UI_LANG -ErrorAction SilentlyContinue
npm run typecheck
npm test
uv run pytest tests/test_i18n.py
uv run pytest
```

本分支新增目录完整性、占位符一致性和中文 HTML/Markdown 输出的测试。当前提交尚未完成构建或运行回归测试，也未生成 Windows 安装包。官方自动更新可能替换本分支构建的程序；试用期间请不要安装上游自动更新。
