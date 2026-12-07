"use client";

import { useCallback, useRef, useState } from "react";
import {
  Bold,
  Code,
  Code2,
  Columns2,
  Eye,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pencil,
  Quote,
  Strikethrough,
  Table,
} from "lucide-react";
import MarkdownRenderer from "@/components/MarkdownRenderer";

export type MarkdownEditorViewMode = "split" | "edit" | "preview";

export interface MarkdownEditorProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  initialMode?: MarkdownEditorViewMode;
}

export default function MarkdownEditor({
  value,
  defaultValue = "# Digite seu Markdown aqui\n",
  onChange,
  placeholder = "Escreva em Markdown...",
  className = "",
  disabled = false,
  initialMode = "split",
}: MarkdownEditorProps) {
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [viewMode, setViewMode] = useState<MarkdownEditorViewMode>(initialMode);

  const isControlled = value !== undefined;
  const markdown = isControlled ? value : internalValue;

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const syncingRef = useRef<"editor" | "preview" | null>(null);

  const updateMarkdown = useCallback(
    (next: string) => {
      if (!isControlled) setInternalValue(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const handleScroll = (source: "editor" | "preview") => {
    if (viewMode !== "split") return;
    if (syncingRef.current && syncingRef.current !== source) return;

    const editor = editorRef.current;
    const preview = previewRef.current;
    if (!editor || !preview) return;

    const from = source === "editor" ? editor : preview;
    const to = source === "editor" ? preview : editor;

    const fromMax = from.scrollHeight - from.clientHeight;
    const toMax = to.scrollHeight - to.clientHeight;
    if (fromMax <= 0 || toMax <= 0) return;

    syncingRef.current = source;
    const percentage = from.scrollTop / fromMax;
    to.scrollTop = percentage * toMax;

    requestAnimationFrame(() => {
      syncingRef.current = null;
    });
  };

  const replaceSelection = (
    prefix: string,
    suffix = "",
    fallbackText = "texto",
  ) => {
    const textarea = editorRef.current;
    if (!textarea || disabled) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = markdown.slice(start, end) || fallbackText;
    const next =
      markdown.slice(0, start) +
      prefix +
      selected +
      suffix +
      markdown.slice(end);

    updateMarkdown(next);

    const cursorStart = start + prefix.length;
    const cursorEnd = cursorStart + selected.length;
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursorStart, cursorEnd);
    });
  };

  const prefixSelectedLines = (linePrefix: string) => {
    const textarea = editorRef.current;
    if (!textarea || disabled) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const lineStart = markdown.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEndIdx = markdown.indexOf("\n", end);
    const lineEnd = lineEndIdx === -1 ? markdown.length : lineEndIdx;

    const block = markdown.slice(lineStart, lineEnd);
    const prefixed = block
      .split("\n")
      .map((line) => `${linePrefix}${line}`)
      .join("\n");

    const next =
      markdown.slice(0, lineStart) + prefixed + markdown.slice(lineEnd);
    updateMarkdown(next);

    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(lineStart, lineStart + prefixed.length);
    });
  };

  const insertBlock = (snippet: string) => {
    const textarea = editorRef.current;
    if (!textarea || disabled) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const needsLeadingNewline = start > 0 && markdown[start - 1] !== "\n";
    const insertion = `${needsLeadingNewline ? "\n\n" : ""}${snippet}\n`;
    const next =
      markdown.slice(0, start) + insertion + markdown.slice(end);

    updateMarkdown(next);

    const caret = start + insertion.length;
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const textarea = e.currentTarget;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const next = markdown.slice(0, start) + "  " + markdown.slice(end);
      updateMarkdown(next);
      requestAnimationFrame(() => {
        textarea.setSelectionRange(start + 2, start + 2);
      });
    }
  };

  const showEditor = viewMode === "split" || viewMode === "edit";
  const showPreview = viewMode === "split" || viewMode === "preview";

  const toolbarBtnClass =
    "p-1.5 rounded text-muted hover:text-heading hover:bg-surface transition-colors disabled:opacity-40";

  return (
    <div
      className={`flex flex-col border border-default rounded-lg overflow-hidden bg-elevated ${className}`.trim()}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-surface border-b border-default shrink-0">
        <div className="flex flex-wrap items-center gap-0.5">
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("# ")}
            className={toolbarBtnClass}
            title="Título 1"
            aria-label="Título 1"
          >
            <Heading1 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("## ")}
            className={toolbarBtnClass}
            title="Título 2"
            aria-label="Título 2"
          >
            <Heading2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("### ")}
            className={toolbarBtnClass}
            title="Título 3"
            aria-label="Título 3"
          >
            <Heading3 className="w-4 h-4" />
          </button>

          <span className="divider-v" aria-hidden="true" />

          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => replaceSelection("**", "**", "negrito")}
            className={toolbarBtnClass}
            title="Negrito"
            aria-label="Negrito"
          >
            <Bold className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => replaceSelection("*", "*", "itálico")}
            className={toolbarBtnClass}
            title="Itálico"
            aria-label="Itálico"
          >
            <Italic className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => replaceSelection("~~", "~~", "tachado")}
            className={toolbarBtnClass}
            title="Tachado"
            aria-label="Tachado"
          >
            <Strikethrough className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => replaceSelection("`", "`", "código")}
            className={toolbarBtnClass}
            title="Código inline"
            aria-label="Código inline"
          >
            <Code className="w-4 h-4" />
          </button>

          <span className="divider-v" aria-hidden="true" />

          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("- ")}
            className={toolbarBtnClass}
            title="Lista com marcadores"
            aria-label="Lista com marcadores"
          >
            <List className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("1. ")}
            className={toolbarBtnClass}
            title="Lista numerada"
            aria-label="Lista numerada"
          >
            <ListOrdered className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("- [ ] ")}
            className={toolbarBtnClass}
            title="Lista de tarefas"
            aria-label="Lista de tarefas"
          >
            <ListTodo className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => prefixSelectedLines("> ")}
            className={toolbarBtnClass}
            title="Citação"
            aria-label="Citação"
          >
            <Quote className="w-4 h-4" />
          </button>

          <span className="divider-v" aria-hidden="true" />

          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => replaceSelection("[", "](https://)", "link")}
            className={toolbarBtnClass}
            title="Inserir link"
            aria-label="Inserir link"
          >
            <Link2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() =>
              replaceSelection("```ts\n", "\n```", "// código aqui")
            }
            className={toolbarBtnClass}
            title="Bloco de código"
            aria-label="Bloco de código"
          >
            <Code2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() =>
              insertBlock(
                "| Coluna 1 | Coluna 2 | Coluna 3 |\n| :--- | :--- | :--- |\n| Valor 1 | Valor 2 | Valor 3 |",
              )
            }
            className={toolbarBtnClass}
            title="Inserir tabela"
            aria-label="Inserir tabela"
          >
            <Table className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!showEditor || disabled}
            onClick={() => insertBlock("---")}
            className={toolbarBtnClass}
            title="Linha divisória"
            aria-label="Linha divisória"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>

        {/* View mode toggle */}
        <div
          className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-page border border-default"
          role="group"
          aria-label="Modo de visualização"
        >
          <button
            type="button"
            onClick={() => setViewMode("edit")}
            aria-pressed={viewMode === "edit"}
            title="Somente editor"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${
              viewMode === "edit"
                ? "bg-brand text-brand-foreground"
                : "text-muted hover:text-heading"
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Editor</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("split")}
            aria-pressed={viewMode === "split"}
            title="Editor e visualização lado a lado"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${
              viewMode === "split"
                ? "bg-brand text-brand-foreground"
                : "text-muted hover:text-heading"
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Dividido</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("preview")}
            aria-pressed={viewMode === "preview"}
            title="Somente visualização"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${
              viewMode === "preview"
                ? "bg-brand text-brand-foreground"
                : "text-muted hover:text-heading"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Preview</span>
          </button>
        </div>
      </div>

      {/* Panes */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {showEditor && (
          <div
            className={`${
              viewMode === "split" ? "w-1/2 border-r border-default" : "w-full"
            } flex flex-col min-h-0 bg-sunken/30`}
          >
            <textarea
              ref={editorRef}
              value={markdown}
              onChange={(e) => updateMarkdown(e.target.value)}
              onScroll={() => handleScroll("editor")}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              disabled={disabled}
              spellCheck={false}
              aria-label="Editor Markdown"
              className="flex-1 w-full h-full p-6 bg-transparent resize-none outline-none font-mono text-sm leading-relaxed text-heading placeholder:text-muted overflow-y-auto"
            />
          </div>
        )}

        {showPreview && (
          <div
            ref={previewRef}
            onScroll={() => handleScroll("preview")}
            aria-label="Visualização Markdown"
            className={`${
              viewMode === "split" ? "w-1/2" : "w-full"
            } h-full overflow-y-auto p-6 bg-page`}
          >
            {markdown.trim() ? (
              <MarkdownRenderer content={markdown} />
            ) : (
              <p className="text-sm text-muted italic">
                Nenhum conteúdo para visualizar.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
