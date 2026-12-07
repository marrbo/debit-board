"use client";

import React, { forwardRef } from "react";
import Link from "next/link";
import type { LucideProps } from "lucide-react"; // 🔥 Corrigido: type-only import

export interface HeaderActionsProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tooltip?: string;
  // 🔥 Corrigido: Adicionado "brand" e "orange"
  color?:
    | "default"
    | "success"
    | "error"
    | "warning"
    | "info"
    | "brand"
    | "orange";
  isActive?: boolean;
  badge?: React.ReactNode;
  href?: string;
  target?: string;
  rel?: string;
  icon?: React.ElementType<LucideProps>;
  requiredRoles?: string[]; // 🔥 Corrigido: Adicionado requiredRoles
}

const HeaderActions = forwardRef<HTMLButtonElement, HeaderActionsProps>(
  (
    {
      children,
      tooltip,
      color = "default",
      isActive,
      badge,
      href,
      target,
      rel,
      icon: Icon,
      className = "",
      requiredRoles, // Ignorado no componente, mas aceito para não quebrar o TS
      ...props
    },
    ref,
  ) => {
    const colorClasses = {
      default: "text-muted hover:text-heading hover:bg-elevated",
      success:
        "text-emerald-500 hover:text-emerald-400 hover:bg-emerald-500/10",
      error: "text-red-500 hover:text-red-400 hover:bg-red-500/10",
      warning: "text-amber-500 hover:text-amber-400 hover:bg-amber-500/10",
      info: "text-blue-500 hover:text-blue-400 hover:bg-blue-500/10",
      brand: "text-brand hover:text-brand/80 hover:bg-brand/10", // 🔥 Cor
      orange: "text-orange-500 hover:text-orange-400 hover:bg-orange-500/10", // 🔥 Cor
    };

    const activeClass = isActive
      ? "bg-elevated text-heading shadow-sm border-default border"
      : "border border-transparent";

    const baseClass = `relative flex items-center justify-center p-2 rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${colorClasses[color]} ${activeClass} ${className}`;

    const content = (
      <>
        {Icon ? <Icon className="w-4 h-4" /> : children}
        {badge}
      </>
    );

    if (href) {
      return (
        <Link
          href={href}
          target={target}
          rel={rel}
          title={tooltip}
          className={baseClass}
        >
          {content}
        </Link>
      );
    }

    return (
      <button
        ref={ref}
        type="button"
        title={tooltip}
        className={baseClass}
        {...props}
      >
        {content}
      </button>
    );
  },
);

HeaderActions.displayName = "HeaderActions";

export default HeaderActions;
