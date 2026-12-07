"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import MarkdownEditor from "@/components/MarkdownEditor";

interface WikiEditorProps {
  slug: string;
  initialContent: string;
}

export default function WikiEditor({ slug, initialContent }: WikiEditorProps) {
  const router = useRouter();
  const [content, setContent] = useState(initialContent);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/wiki/${slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });

      if (!res.ok) {
        let msg = "Erro ao salvar a página.";
        try {
          const data = await res.json();
          if (data?.error) msg = data.error;
        } catch {}
        throw new Error(msg);
      }

      router.push(`/wiki/${slug}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }, [content, router, saving, slug]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  return (
    <div className="relative h-full flex flex-col bg-page">
      <div className="h-14 border-b border-default bg-elevated px-6 flex items-center justify-between shrink-0">
        <h2 className="text-sm px-2 font-medium text-muted">
          Editando: <span className="text-heading font-semibold">{slug}</span>
        </h2>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="btn-secondary"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="btn-primary disabled:opacity-40"
          >
            {saving ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 p-4 flex flex-col">
        <MarkdownEditor
          value={content}
          onChange={setContent}
          disabled={saving}
          className="flex-1 min-h-0"
        />
      </div>

      {error && (
        <div className="absolute bottom-6 right-6 bg-error-50 dark:bg-error-500/15 border border-error/30 text-error px-4 py-2 rounded-lg text-sm shadow-md">
          {error}
        </div>
      )}
    </div>
  );
}
