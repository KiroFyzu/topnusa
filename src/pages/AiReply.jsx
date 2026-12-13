import { memo, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github-dark.css';
import './AiReply.css';

const highlightOptions = {
  detect: true,
  subset: ['bash', 'css', 'go', 'java', 'javascript', 'json', 'php', 'python', 'rust', 'sql', 'typescript', 'xml', 'yaml'],
  plainText: ['text', 'txt', 'plaintext']
};

const languageNames = {
  bash: 'Bash', css: 'CSS', html: 'HTML', java: 'Java', javascript: 'JavaScript',
  js: 'JavaScript', json: 'JSON', php: 'PHP', py: 'Python', python: 'Python',
  sh: 'Shell', sql: 'SQL', ts: 'TypeScript', typescript: 'TypeScript', xml: 'XML', yaml: 'YAML'
};

function CodeBlock({ node, children }) {
  const pre = useRef(null);
  const [copyStatus, setCopyStatus] = useState('');
  const languageClass = node?.children[0]?.properties?.className?.find((name) => name.startsWith('language-'));
  const language = languageClass?.slice('language-'.length);
  const label = language ? (Object.hasOwn(languageNames, language) ? languageNames[language] : language) : 'Kode';

  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(''), 2500);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(pre.current.textContent.replace(/\n$/, ''));
      setCopyStatus('Kode disalin.');
    } catch {
      setCopyStatus('Gagal menyalin kode.');
    }
  }

  return (
    <div className="ai-code">
      <div className="ai-code-toolbar">
        <span>{label}</span>
        <button className="ai-code-copy" type="button" onClick={copy}>Salin</button>
      </div>
      <pre ref={pre}>{children}</pre>
      {copyStatus && <div className="ai-code-status" role="status">{copyStatus}</div>}
    </div>
  );
}

const markdownComponents = {
  pre: CodeBlock,
  table: ({ children }) => <div className="ai-markdown-table"><table>{children}</table></div>,
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : children,
  img: ({ alt }) => alt || null
};

export default memo(function AiReply({ content }) {
  return (
    <div className="ai-markdown">
      <Markdown
        components={markdownComponents}
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, highlightOptions]]}
        skipHtml
      >
        {content}
      </Markdown>
    </div>
  );
});
