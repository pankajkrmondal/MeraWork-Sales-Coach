import { FileTextOutlined } from '@ant-design/icons';

/** "doc://<id>/<file name>": an uploaded document (G2), not a web page. */
export function isDocumentRef(url) {
  return typeof url === 'string' && url.startsWith('doc://');
}

export function documentName(url) {
  const rest = url.slice('doc://'.length);
  const slash = rest.indexOf('/');
  try {
    return decodeURIComponent(slash >= 0 ? rest.slice(slash + 1) : rest);
  } catch {
    return rest;
  }
}

/**
 * A knowledge source: a web page opens in a new tab; an uploaded document is shown
 * as its file name (there is no address to open).
 * @param {{ url: string, label?: string, short?: boolean }} props  short: show the path without the site
 */
export default function SourceLink({ url, label, short = false }) {
  if (!url) return null;
  if (isDocumentRef(url)) {
    return (
      <span title="Uploaded document">
        <FileTextOutlined style={{ marginRight: 4 }} />
        {label || documentName(url)}
      </span>
    );
  }
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {label || (short ? url.replace(/^https?:\/\/[^/]+/, '') : url)}
    </a>
  );
}
