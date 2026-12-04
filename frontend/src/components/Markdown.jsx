import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Renders AI-written Markdown (lessons, assistant answers). Raw HTML is not
 * rendered, so content cannot inject markup. Links open in a new tab.
 */
export default function Markdown({ children, compact = false }) {
  return (
    <div className={compact ? 'md md-compact' : 'md'} style={{ lineHeight: 1.65 }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> }}
      >
        {children || ''}
      </ReactMarkdown>
    </div>
  );
}
