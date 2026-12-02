// Runs only for an explicit Browser Agent request, never automatic history.
// Read editor models/DOM without running code or collecting form values.
export function captureEditorContext() {
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) {
    for (const element of roots[i].querySelectorAll("*")) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const blocks = [];
  const seen = new Set();
  function add(text, coverage) {
    if (typeof text !== "string" || !text.trim() || seen.has(text)) return;
    seen.add(text);
    blocks.push({ text: text.slice(0, 150000), coverage });
  }
  // Monaco exposes mounted editor instances on some notebook/editor hosts.
  const modelNodes = new Set();
  try {
    for (const editor of globalThis.monaco?.editor?.getEditors?.() || []) {
      const node = editor.getDomNode?.();
      if (node?.isConnected) {
        const text = editor.getModel?.()?.getValue?.();
        if (text?.trim()) {
          add(text, "mounted editor model");
          modelNodes.add(node);
        }
      }
    }
  } catch {}
  for (const root of roots) {
    for (const node of root.querySelectorAll(".CodeMirror")) {
      try {
        const text = node.CodeMirror?.getValue?.();
        if (text?.trim()) {
          add(text, "mounted editor model");
          modelNodes.add(node);
        }
      } catch {}
    }
    for (const node of root.querySelectorAll(
      ".monaco-editor .view-lines,.CodeMirror-code,.cm-editor .cm-content,pre code,pre",
    )) {
      if ([...modelNodes].some((parent) => parent.contains(node))) continue;
      if (
        node.closest(
          ".output,.output_area,.output-area,colab-output,[data-output],form",
        )
      )
        continue;
      const lines = [
        ...node.querySelectorAll(".view-line,.CodeMirror-line,.cm-line"),
      ];
      const text = lines.length
        ? lines.map((line) => line.textContent).join("\n")
        : node.textContent;
      add(
        text,
        node.matches("pre,pre code")
          ? "rendered code block"
          : "rendered editor lines only; virtualized or unmounted cells may be missing",
      );
    }
  }
  return {
    url: location.href,
    title: document.title,
    notebook:
      location.hostname === "colab.research.google.com" ||
      !!document.querySelector(".jp-Notebook,.notebook"),
    blocks,
  };
}
