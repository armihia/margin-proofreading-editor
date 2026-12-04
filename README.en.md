# Margin · Paper proofreading and translation

[简体中文](README.md)

Margin is a local browser-based editor for proofreading academic writing. It brings source text, rendered previews, translations, and comments into one workspace. Use it to read a paper, compare revisions, or assemble a prompt from a selection and its comments.

## Installation and startup

1. Install [Python 3.10+](https://www.python.org/downloads/) and [Node.js 22+ with npm](https://nodejs.org/en/download). Python from an existing Conda environment works too. No TeX distribution or third-party Python package is required.
2. Clone or download this repository, then run the following in its source directory:

   ```bash
   npm ci
   npm run build:vendor
   python main.py
   ```

   On Windows, you can use `npm.cmd` in place of `npm`. After building the assets, you can also double-click [start.bat](start.bat). Use `python3` if that is your system's Python command.
3. The browser opens [http://127.0.0.1:8765](http://127.0.0.1:8765). Put your papers under `papers/` in the startup directory, or paste text into the scratch editor. To keep papers separate from the source, run `python "path/to/source/main.py"` from your paper directory. Margin uses the current directory as its workspace.

## Proofreading workflow

- Edit `.tex`, `.md`, or `.txt` files in source, split, or rendered view. The LaTeX preview handles common headings, tables, figure-caption placeholders, citations, and equations. It is not a full LaTeX compiler.
- Press `Ctrl+Shift+S` to comment on a selection and click an existing comment to edit it. In the comment editor, `Enter` saves and `Ctrl+Enter` inserts a line break. `Ctrl+F` opens source search and replace.
- The comparison view shows word-level additions, deletions, and edits. The translation comparison displays the original, revision, or their differences and synchronises scrolling and highlights by sentence. Completed translations are reused for sentences unaffected by edits.
- Use the upper mouse side button to translate a selection or, if nothing is selected, the full text. The lower side button or `Ctrl+Alt+Enter` opens Selection AI. Rewrites are only applied after confirmation. You can also translate a selection with `Ctrl+Shift+T` or the sidebar button.
- Save glossary presets or copy text and comments using a custom prompt template. Available placeholders: `{{ANNOTATED_TEXT}}`, `{{SELECTED_ANNOTATED_TEXT}}`, `{{PLAIN_TEXT}}`, and `{{COMMENTS}}`.

## Translation and Selection AI

Editing, comparison, and comments do not require an API key. To use translation or Selection AI, choose a provider and open its settings in the sidebar:

| Provider | Installation and settings |
| --- | --- |
| Keyless translation | Uses a keyless [Google Translate](https://translate.google.com/) endpoint. Nothing to install or enter. It is not the official Google Cloud API and may be rate-limited. Margin reuses results and waits before retrying. |
| Baidu Translate API | Enable text translation on the [Baidu Translate Open Platform](https://fanyi-api.baidu.com/product/11). Enter your APP ID and secret key in Margin. |
| Google Cloud Translation | Follow the [Cloud Translation Basic setup guide](https://cloud.google.com/translate/docs/basic/setup-basic) to enable the Cloud Translation API, then [create an API key](https://cloud.google.com/docs/authentication/api-keys) in the console. Enter that key in Margin. |
| OpenAI-compatible LLM | Obtain the API URL and model name from your provider. Enter its API key if required. Margin uses Chat Completions. A local endpoint can run without a key; see the [Ollama compatibility guide](https://docs.ollama.com/api/openai-compatibility) for one example. |
| Local Ollama | Install and start [Ollama](https://ollama.com/download). Run `ollama pull translategemma:4b` or choose another suitable model from the [model library](https://ollama.com/library). In Margin, use `http://localhost:11434` and select or enter the downloaded model name. Native Ollama translation does not require an API key. |

Selection AI supports an OpenAI-compatible LLM or local Ollama. The repository does not supply models, weights, or service accounts.

## Third-party components

- [jsdiff](https://github.com/kpdecker/jsdiff) computes word-level differences, [unified-latex](https://github.com/siefkenj/unified-latex) parses LaTeX, and [esbuild](https://esbuild.github.io/getting-started/) builds the browser assets. `npm ci` installs the packages from npm; `npm run build:vendor` generates the local assets. Neither the installed packages nor the generated bundles are committed.
- [MathJax 3](https://docs.mathjax.org/en/v3.2/web/start.html) renders equations and is loaded from jsDelivr by default. The Lora and DM Sans fonts come from [Google Fonts](https://fonts.google.com/). No manual download is needed. Offline, equations may not be typeset and the interface uses local fallback fonts.

## Privacy and local data

- Papers remain in the local workspace. Comments are stored beside each paper as `*.annotations.json`, and custom templates and glossaries are stored under `.proofreading_editor/`. Back up the comment file when moving a paper. Copy any scratch text you want to keep before refreshing or closing the page.
- Enter keys only in the app settings; they are saved by the current browser. Do not add them to the source, README, or Git commits. Online providers receive the text needed for the selected translation or AI request. Choose a model running on your machine through Ollama if you prefer not to send your text to a third party.
- Private papers, comments, user settings, service keys, third-party bundles, and model weights are not part of this repository. The server listens on loopback by default and should not be exposed directly to the public internet.

## Tests

After building the dependencies, run from the source directory:

```bash
npm test
python -B -m unittest discover -s tests
```

The tests do not need live models or API credentials.
