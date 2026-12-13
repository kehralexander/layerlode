import ReactMarkdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import { cn } from '@/lib/cn'

/**
 * User-written markdown, such as a model's description.
 *
 * Raw HTML in the source is never rendered (react-markdown drops it unless a
 * rehype-raw plugin is added, and none is on purpose): descriptions reach the
 * public share page, so they must not be able to inject markup or script.
 *
 * remark-breaks keeps single newlines as line breaks. Descriptions were plain
 * text with `whitespace-pre-wrap` before markdown, and imported ones still are;
 * without it every hand-wrapped line would run together.
 *
 * Images are shown as links rather than loaded: an embedded remote image would
 * let whoever wrote the description see who opened a share link.
 */
const components: Components = {
  h1: ({ children }) => (
    <h3 className="mt-3 text-base font-semibold text-[var(--color-ink)]">{children}</h3>
  ),
  h2: ({ children }) => (
    <h3 className="mt-3 text-base font-semibold text-[var(--color-ink)]">{children}</h3>
  ),
  h3: ({ children }) => <h4 className="mt-3 font-semibold text-[var(--color-ink)]">{children}</h4>,
  h4: ({ children }) => <h4 className="mt-3 font-semibold text-[var(--color-ink)]">{children}</h4>,
  h5: ({ children }) => <h4 className="mt-3 font-semibold text-[var(--color-ink)]">{children}</h4>,
  h6: ({ children }) => <h4 className="mt-3 font-semibold text-[var(--color-ink)]">{children}</h4>,
  p: ({ children }) => <p className="mt-2 first:mt-0">{children}</p>,
  ul: ({ children }) => <ul className="mt-2 list-disc space-y-0.5 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="mt-2 list-decimal space-y-0.5 pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="mt-2 border-l-2 border-[var(--color-border)] pl-3">
      {children}
    </blockquote>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="text-[var(--color-accent)] hover:underline"
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="text-[var(--color-accent)] hover:underline"
      >
        {alt || 'Image'}
      </a>
    ) : null,
  code: ({ children }) => (
    <code className="rounded bg-[var(--color-surface-2)] px-1 py-0.5 font-mono text-[0.9em]">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="mt-2 overflow-x-auto rounded bg-[var(--color-surface-2)] p-2 [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  hr: () => <hr className="my-3 border-[var(--color-border)]" />,
  table: ({ children }) => (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-[var(--color-border)] px-2 py-1 font-semibold">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border-b border-[var(--color-border)] px-2 py-1">{children}</td>
  ),
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn('break-words', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
