# Margin · 论文批注与翻译

[English](README.en.md)

Margin 是一个在本机浏览器里运行的论文校对工具。它把源码、排版预览、译文和修改意见放在同一个页面，适合阅读英文稿件、比较修订版本，也可以把选区及批注整理成 Prompt。

## 安装与启动

1. 安装 [Python 3.10+](https://www.python.org/downloads/) 和 [Node.js 22+（含 npm）](https://nodejs.org/en/download)。如果已有 Conda 环境，也可以使用其中的 Python。无需安装 TeX 发行版或 Python 第三方库。
2. 克隆或下载本仓库，在源码目录执行：

   ```bash
   npm ci
   npm run build:vendor
   python main.py
   ```

   Windows 可用 `npm.cmd` 代替 `npm`；构建以后也可双击 [start.bat](start.bat)。如果系统的 Python 命令是 `python3`，请相应替换。
3. 浏览器会打开 [http://127.0.0.1:8765](http://127.0.0.1:8765)。把稿件放在启动目录的 `papers/` 下，或使用「临时输入」直接粘贴。也可以在独立的稿件目录中运行 `python "源码目录/main.py"`，应用会以当前目录为工作区。

## 校对工作流

- 编辑 `.tex`、`.md` 或 `.txt`，在源码、分屏和渲染视图之间切换。LaTeX 预览支持常见标题、表格、图注占位、引用和公式，但不代替完整的 LaTeX 编译。
- 按 `Ctrl+Shift+S` 给选区加批注，左键点批注可以修改。编辑批注时，`Enter` 保存，`Ctrl+Enter` 换行。`Ctrl+F` 在源码中查找和替换。
- 文段对比按词显示增删改；翻译对照可以分别查看原文、修改稿和差异，并按句联动滚动、高亮。翻译对照优先复用已完成且未受修改影响的句子。
- 鼠标上侧键触发翻译（未选中时翻译全文）；下侧键或 `Ctrl+Alt+Enter` 打开选区 AI。AI 改写需要确认才写回。划词翻译也可用 `Ctrl+Shift+T` 或侧栏按钮。
- 可以保存术语表预设，或者将论文与批注复制到自己的 Prompt 模板。支持 `{{ANNOTATED_TEXT}}`、`{{SELECTED_ANNOTATED_TEXT}}`、`{{PLAIN_TEXT}}` 和 `{{COMMENTS}}`。

## 翻译与选区 AI

编辑、对比和批注不需要 API 密钥。使用翻译或选区 AI 时，在右侧选择引擎并打开「设置」：

| 引擎 | 获取与配置 |
| --- | --- |
| 免密翻译 | 使用 [Google 翻译](https://translate.google.com/) 的免密入口，无需安装或填 Key。该入口不是正式的 Google Cloud API，可能限流；应用会复用结果并在限流后等待。 |
| 百度翻译 API | 到[百度翻译开放平台](https://fanyi-api.baidu.com/product/11)开通通用文本翻译，在应用中填写自己的 APP ID 和密钥。 |
| Google Cloud Translation | 按 [Cloud Translation Basic 设置指南](https://cloud.google.com/translate/docs/basic/setup-basic)启用 Cloud Translation API，并在[控制台创建 API Key](https://cloud.google.com/docs/authentication/api-keys)。将 Key 填入应用。 |
| OpenAI 兼容 LLM | 从你选择的服务获取 API 地址和模型名；需要认证时填写其 API Key。应用调用 Chat Completions 接口；本地服务可以不填 Key。例如，可按 [Ollama 的兼容接口文档](https://docs.ollama.com/api/openai-compatibility)配置本地兼容地址。 |
| 本地 Ollama | 从 [Ollama 官网](https://ollama.com/download)安装并启动服务。在终端运行 `ollama pull translategemma:4b`，或在[模型库](https://ollama.com/library)选择其他适用模型。应用中填入 `http://localhost:11434`，选择或填写已下载的模型名。原生 Ollama 翻译不要求 API Key。 |

「选区 AI」可使用 OpenAI 兼容 LLM 或本地 Ollama。模型、权重和服务账号均需自行准备，本仓库不提供。

## 第三方组件

- [jsdiff](https://github.com/kpdecker/jsdiff) 提供词级差异；[unified-latex](https://github.com/siefkenj/unified-latex) 解析 LaTeX；[esbuild](https://esbuild.github.io/getting-started/) 打包前端依赖。它们由 `npm ci` 从 npm 安装，再由 `npm run build:vendor` 生成本地资源。安装包和构建产物不在仓库内。
- 公式由 [MathJax 3](https://docs.mathjax.org/en/v3.2/web/start.html) 渲染，默认从 jsDelivr 加载；字体 Lora 和 DM Sans 从 [Google Fonts](https://fonts.google.com/) 加载。无需手动下载。网络不可用时可能无法排版公式，界面会回退到本机字体。

## 隐私与数据

- 稿件在本机工作区。批注保存在文稿旁的 `*.annotations.json`；自定义模板和术语表放在工作区的 `.proofreading_editor/`。移动稿件时可以一并备份批注。临时输入不会保存为文件，请在刷新或关闭前复制需要保留的内容。
- 密钥填在应用设置中，由当前浏览器保存，不要写进源码、README 或提交。使用在线翻译或在线 AI 时，请求会把相应文本发送给所选服务。不希望把稿件发给第三方时，请选择本机运行的 Ollama 模型。
- Git 仓库不包含私人文稿、批注、用户设置、服务密钥、第三方构建产物或权重。服务默认只监听本机，不应裸露到公网。

## 本地测试

完成依赖构建后，在源码目录运行：

```bash
npm test
python -B -m unittest discover -s tests
```

测试不需要真实模型或 API 密钥。
