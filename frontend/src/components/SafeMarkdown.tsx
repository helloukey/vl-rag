"use client";

import { Children, Fragment, cloneElement, isValidElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Principle V: document-derived text is rendered without raw HTML (no rehype-raw),
 * links are shown as plain text and images are dropped, so nothing in a document can
 * run code or load external resources.
 */
export const MARKER = /⟦(\d+)⟧/g;

function injectMarkers(children: ReactNode, renderMarker?: (n: number) => ReactNode): ReactNode {
  if (!renderMarker) return children;
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      const parts: ReactNode[] = [];
      let last = 0;
      for (const m of child.matchAll(MARKER)) {
        if (m.index! > last) parts.push(child.slice(last, m.index));
        parts.push(<Fragment key={`mk${m.index}`}>{renderMarker(Number(m[1]))}</Fragment>);
        last = m.index! + m[0].length;
      }
      if (last === 0) return child;
      if (last < child.length) parts.push(child.slice(last));
      return parts;
    }
    if (isValidElement<{ children?: ReactNode }>(child) && child.props.children) {
      return cloneElement(child, undefined, injectMarkers(child.props.children, renderMarker));
    }
    return child;
  });
}

export function SafeMarkdown({
  text,
  renderMarker,
  className = "prose-answer",
}: {
  text: string;
  renderMarker?: (n: number) => ReactNode;
  className?: string;
}) {
  const wrap =
    (Tag: "p" | "li" | "td" | "th" | "h1" | "h2" | "h3" | "h4" | "strong" | "em") =>
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    ({ children, node, ...rest }: { children?: ReactNode; node?: unknown }) => (
      <Tag {...rest}>{injectMarkers(children, renderMarker)}</Tag>
    );
  const components: Components = {
    a: ({ children }) => <span className="underline decoration-dotted">{children}</span>,
    img: () => null,
    p: wrap("p"),
    li: wrap("li"),
    td: wrap("td"),
    th: wrap("th"),
    h1: wrap("h3"),
    h2: wrap("h3"),
    h3: wrap("h4"),
    strong: wrap("strong"),
    em: wrap("em"),
    table: ({ children }) => (
      <div className="overflow-x-auto">
        <table>{children}</table>
      </div>
    ),
  };
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
}
