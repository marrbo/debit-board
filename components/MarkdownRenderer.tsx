"use client";

import { Children, isValidElement, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import {
  oneDark,
  oneLight,
} from "react-syntax-highlighter/dist/esm/styles/prism";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";

interface MarkdownRendererProps {
  content: string;
  className?: string;
}

export default function MarkdownRenderer({
  content,
  className = "",
}: MarkdownRendererProps) {
  const isDark = useResolvedTheme() === "dark";

  if (!content) return null;

  const blockStyle: CSSProperties = {
    margin: "1em 0",
    borderRadius: "8px",
    fontSize: "0.8125rem",
    lineHeight: 1.6,
    padding: "0.875rem 1rem",
    border: "1px solid var(--border-default)",
    backgroundColor: isDark ? "#0d1117" : "#f8fafc",
  };

  return (
    <div className={`prose max-w-none text-body ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          pre({ children }) {
            const firstChild = Children.toArray(children)[0];
            if (
              isValidElement<{
                className?: string;
                children?: React.ReactNode;
              }>(firstChild)
            ) {
              const childClass = firstChild.props.className || "";
              const match = /language-([\w-]+)/.exec(childClass);
              const rawCode = String(firstChild.props.children ?? "").replace(
                /\n$/,
                "",
              );

              if (match) {
                return (
                  <SyntaxHighlighter
                    language={match[1]}
                    style={isDark ? oneDark : oneLight}
                    showLineNumbers
                    customStyle={blockStyle}
                  >
                    {rawCode}
                  </SyntaxHighlighter>
                );
              }

              return (
                <pre className="my-4 p-4 rounded-lg overflow-x-auto bg-surface border border-default text-[13px] leading-relaxed font-mono text-heading">
                  <code>{rawCode}</code>
                </pre>
              );
            }

            return (
              <pre className="my-4 p-4 rounded-lg overflow-x-auto bg-surface border border-default text-[13px] leading-relaxed font-mono text-heading">
                {children}
              </pre>
            );
          },
          code({ className: codeClassName, children, ...props }) {
            return (
              <code className={codeClassName} {...props}>
                {children}
              </code>
            );
          },
          table({ children, ...props }) {
            return (
              <div className="my-4 w-full overflow-x-auto rounded-lg border border-default bg-elevated">
                <table className="!my-0" {...props}>
                  {children}
                </table>
              </div>
            );
          },
          a({ href, children, ...props }) {
            const isExternal =
              typeof href === "string" && /^https?:\/\//i.test(href);
            return (
              <a
                href={href}
                {...(isExternal
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
                {...props}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
