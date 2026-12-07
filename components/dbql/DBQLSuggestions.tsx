"use client";

import { useEffect, useRef } from "react";

interface DBQLSuggestionsProps {
  isOpen: boolean;
  suggestions: string[];
  activeField: string | null;
  onSelect: (value: string) => void;
  onClose: () => void;
}

export default function DBQLSuggestions({
  isOpen,
  suggestions,
  activeField,
  onSelect,
  onClose,
}: DBQLSuggestionsProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        onClose();
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, onClose]);

  if (!isOpen || suggestions.length === 0) return null;

  return (
    <div
      ref={dropdownRef}
      // 🔥 z-[999] para não competir com z-50 de outros overlays.
      // 🔥 shadow-md (box-shadow) em vez de hover:drop-shadow-lg
      //    (filter), que aplicava sombra no TEXTO das sugestões.
      // 🔥 bg-elevated e border-default (aliases criados no globals.css)
      //    garantem contraste correto nos dois temas.
      className="absolute left-0 top-full mt-1 w-full sm:w-auto min-w-62.5 max-w-full bg-elevated border border-default dark:border-strong rounded-lg shadow-md z-999 overflow-hidden"
    >
      <div className="px-3 py-2 border-b border-default dark:border-strong bg-surface/60 dark:bg-black/20">
        <span className="text-[10px] font-semibold text-muted uppercase tracking-wider">
          Sugestões para:{" "}
          <span className="text-brand lowercase">{activeField}</span>
        </span>
      </div>
      <ul className="max-h-64 overflow-y-auto py-1">
        {suggestions.map((suggestion, index) => (
          <li key={index}>
            <button
              type="button"
              onClick={() => onSelect(suggestion)}
              className="w-full text-left px-3 py-2 text-xs text-heading hover:bg-brand/10 hover:text-brand transition-colors truncate"
            >
              {suggestion}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
