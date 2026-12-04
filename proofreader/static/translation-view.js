(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TranslationView = factory();
})(globalThis, function () {
  "use strict";

  return class TranslationView {
    constructor(root, renderers, mode = "auto") {
      this.root = root;
      this.renderers = renderers;
      this.mode = mode;
      this.raw = "";
      this.hasContent = false;
      this.timer = null;
      this.mathCache = new Map();
    }

    showMessage(message) {
      clearTimeout(this.timer);
      this.timer = null;
      this.raw = "";
      this.hasContent = false;
      this.mathCache.clear();
      this.root.classList.add("placeholder");
      this.root.classList.remove("translation-source");
      this.root.textContent = message;
    }

    setText(text, {streaming = false} = {}) {
      const firstContent = !this.hasContent;
      this.raw = String(text ?? "");
      this.hasContent = this.raw.length > 0;
      if (!streaming || firstContent) return this.flush();
      // 合并频繁到达的词片段，避免每个词都重建段落与公式。
      if (!this.timer) this.timer = setTimeout(() => this.flush(), 140);
    }

    setMode(mode) {
      this.mode = ["auto", "tex", "md", "txt"].includes(mode) ? mode : "auto";
      return this.flush();
    }

    async flush() {
      clearTimeout(this.timer);
      this.timer = null;
      if (!this.hasContent) return;
      const panel = this.root.closest(".tab-panel"), scrollTop = panel?.scrollTop;
      this.root.classList.remove("placeholder");
      this.root.classList.toggle("translation-source", this.mode === "txt");
      if (this.mode === "txt") this.root.textContent = this.raw;
      else {
        // 先做有原文依据的本地修复，再识别格式；保留模型原始返回值供复制与排查。
        const text = this.renderers.prepare ? this.renderers.prepare(this.raw) : this.raw;
        let type = this.mode === "auto" ? this.renderers.detectType(text) : this.mode;
        if (type === "txt" && /(?<!\\)\$|\\\(|\\\[|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)|`[^`\n]+`/.test(text)) type = "md";
        this.root.innerHTML = this.renderers[type](text);
      }
      if (panel) panel.scrollTop = scrollTop;
      if (this.mode !== "txt") await this.typesetMath();
    }

    async typesetMath() {
      const mathJax = this.root.ownerDocument.defaultView.MathJax;
      if (!mathJax?.tex2svgPromise) return;
      const tokens = [...this.root.querySelectorAll(".math-token")];
      for (const token of tokens) {
        if (!this.root.contains(token)) continue;
        const source = token.dataset.source, display = token.dataset.display === "true";
        const key = JSON.stringify([source, display]);
        try {
          let pending = this.mathCache.get(key);
          if (!pending) {
            pending = mathJax.tex2svgPromise(source, {display});
            this.mathCache.set(key, pending);
            if (this.mathCache.size > 64) this.mathCache.delete(this.mathCache.keys().next().value);
          }
          const result = await pending;
          // 新译文或显示模式切换后，旧公式只允许更新仍属于当前内容的节点。
          if (!this.root.contains(token)) continue;
          const node = result.cloneNode(true);
          for (const attribute of token.attributes) if (attribute.name.startsWith("data-")) node.setAttribute(attribute.name, attribute.value);
          token.replaceWith(node);
        } catch {
          this.mathCache.delete(key);
          // 无法排版的公式保留原始文字，其他译文继续显示。
        }
      }
    }
  };
});
