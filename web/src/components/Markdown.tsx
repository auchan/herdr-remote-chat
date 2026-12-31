import { Check, Copy } from "lucide-react";
import { memo, type ReactNode, useEffect, useState } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { w } from "../lib/i18n";
import { useLanguage } from "../lib/look";
import { Diagram } from "./Diagram";
import { NamedPicture } from "./Pictures";

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? w.copied : w.copy}
      className="grid size-8 place-items-center rounded-md text-faint hover:bg-fill-strong hover:text-fg touch:size-10"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check size="0.9375rem" /> : <Copy size="0.9375rem" />}
    </button>
  );
}

function CodeBlock({ code, language, button }: { code: string; language: string; button?: ReactNode }) {
  useLanguage();
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    if (!language || code.length > 40_000) return;
    let current = true;
    void import("highlight.js/lib/common").then(({ default: hljs }) => {
      // Its output is escaped; only its own <span>s are markup.
      if (current && hljs.getLanguage(language)) setHtml(hljs.highlight(code, { language }).value);
    });
    return () => {
      current = false;
    };
  }, [code, language]);
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-side">
      <div className="flex items-center pr-1 pl-4 text-xs text-faint">
        <span className="mr-auto">{language || w.text}</span>
        {button}
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto px-4 pb-3.5 font-mono text-[0.8125rem] leading-[1.6]">
        {html === null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
      </pre>
    </div>
  );
}

const components: Components = {
  // The code element inside draws the whole block.
  pre: ({ children }) => <>{children}</>,
  code({ className, children }) {
    const text = textOf(children);
    const language = /language-([\w+#-]+)/.exec(className ?? "")?.[1];
    if (!language && !text.includes("\n")) return <code>{text}</code>;
    const block = (button?: ReactNode) => <CodeBlock code={text.replace(/\n$/, "")} language={language ?? ""} button={button} />;
    return language === "mermaid" ? <Diagram code={text}>{block}</Diagram> : block();
  },
  a({ href, children }) {
    // Links to local files cannot be opened from here; their text still names the file.
    if (!href || !/^(https?|mailto):/.test(href)) return <code>{children}</code>;
    return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
  },
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
  img: ({ src, alt }) => <NamedPicture src={typeof src === "string" ? src : ""} alt={alt ?? ""} />,
};

const plugins = [remarkGfm];
/** "C:" would be taken for a scheme. Only the service gets to see where a picture is. */
const keepPaths = (url: string, key: string) => (key === "src" ? url : defaultUrlTransform(url));

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={plugins} urlTransform={keepPaths} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
