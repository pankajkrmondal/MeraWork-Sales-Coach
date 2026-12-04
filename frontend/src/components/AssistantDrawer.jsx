import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Drawer, Empty, Input, Space, Tag, Tooltip, Typography } from 'antd';
import { DislikeOutlined, LikeOutlined, SendOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import api, { errorMessage, postStream } from '../services/api.js';
import Markdown from './Markdown.jsx';
import SourceLink from './SourceLink.jsx';

/** Source chips under an answer: lessons link inside the app, pages to the website. */
function Sources({ sources, text }) {
  const cited = new Set([...(text || '').matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const shown = sources.filter((s) => cited.has(s.n));
  if (!shown.length) return null;
  return (
    <Space size={[4, 4]} wrap style={{ marginTop: 6 }}>
      {shown.map((s) => (
        <Tag key={s.n}>
          [{s.n}]{' '}
          {s.kind === 'lesson' ? <Link to={`/learn/lessons/${s.lesson_id}`}>{s.title}</Link> : <SourceLink url={s.url} label={s.title} />}
        </Tag>
      ))}
    </Space>
  );
}

/**
 * Learning Assistant side drawer (doc 06 Sprint 4). Answers stream in; each
 * answer shows its sources and can be rated. Questions are tied to the current
 * module when there is one.
 */
export default function AssistantDrawer({ open, onClose, programId, moduleId = null, moduleTitle = null }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState([]); // { role, content, sources?, id?, rating? }
  const [threadId, setThreadId] = useState(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);
  const listRef = useRef(null); // the scrolling message list
  const scrolledRef = useRef(false);

  const { data: status } = useQuery({
    queryKey: ['assistant-status'],
    queryFn: () => api.get('/learn/assistant/status').then((r) => r.data),
    enabled: open,
  });

  // A new module starts a new conversation
  useEffect(() => {
    setMessages([]);
    setThreadId(null);
    setError(null);
  }, [moduleId]);
  useEffect(() => {
    // Scroll only the message list, never the page (matters on phones)
    const el = listRef.current;
    if (!el) return;
    // First fill jumps (layout may still be settling); later messages glide
    if (scrolledRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      return;
    }
    scrolledRef.current = true;
    el.scrollTop = el.scrollHeight;
    // Web fonts can re-wrap the text after this; snap to the bottom again once they load
    document.fonts?.ready.then(() => { el.scrollTop = el.scrollHeight; });
  }, [messages]);
  useEffect(() => () => abortRef.current?.abort(), []);

  async function ask() {
    const q = question.trim();
    if (q.length < 2 || busy) return;
    setQuestion('');
    setError(null);
    setBusy(true);
    setMessages((m) => [...m, { role: 'user', content: q }, { role: 'assistant', content: '', sources: [], pending: true }]);
    const updateLast = (fn) => setMessages((m) => [...m.slice(0, -1), fn(m[m.length - 1])]);
    abortRef.current = new AbortController();
    try {
      await postStream(
        '/learn/assistant/ask',
        { programId, moduleId, threadId, question: q },
        (event, data) => {
          if (event === 'meta') {
            setThreadId(data.threadId);
            updateLast((a) => ({ ...a, sources: data.sources }));
          } else if (event === 'delta') {
            updateLast((a) => ({ ...a, content: a.content + data.text }));
          } else if (event === 'done') {
            updateLast((a) => ({ ...a, id: data.messageId, pending: false }));
            queryClient.invalidateQueries({ queryKey: ['assistant-status'] });
          } else if (event === 'error') {
            throw new Error(data.message);
          }
        },
        { signal: abortRef.current.signal },
      );
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(errorMessage(err));
        setMessages((m) => m.slice(0, -1)); // drop the unfinished answer; it was not saved or counted
      }
    } finally {
      setBusy(false);
    }
  }

  async function rate(msg, rating) {
    try {
      await api.post('/feedback', { target_type: 'answer', target_id: msg.id, rating });
      setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, rating } : x)));
      message.success(rating > 0 ? 'Thanks for the feedback' : 'Thanks. We will review this answer.');
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={520}
      title={<Space direction="vertical" size={0}><span>Learning Assistant</span>{moduleTitle && <Typography.Text type="secondary" style={{ fontSize: 13 }}>{moduleTitle}</Typography.Text>}</Space>}
      extra={status && <Typography.Text type="secondary">{status.used}/{status.limit} today</Typography.Text>}
      styles={{ body: { display: 'flex', flexDirection: 'column', padding: 0 } }}
    >
      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
        {messages.length === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Typography.Text type="secondary">
                Ask about the product, buyers, competitors or how to answer an objection. Answers come from the course and the website, with sources.
              </Typography.Text>
            }
          />
        )}
        {messages.map((m, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start', marginBottom: 12 }}>
            <div
              style={{
                maxWidth: '88%',
                padding: '8px 12px',
                borderRadius: 10,
                background: m.role === 'user' ? '#F1EEFF' : '#F5F5F9',
              }}
            >
              {m.role === 'user' ? (
                <Typography.Text>{m.content}</Typography.Text>
              ) : (
                <>
                  {m.content ? <Markdown compact>{m.content}</Markdown> : <Typography.Text type="secondary">Thinking…</Typography.Text>}
                  <Sources sources={m.sources || []} text={m.content} />
                  {m.id && (
                    <Space style={{ marginTop: 6 }}>
                      <Tooltip title="Helpful"><Button size="small" type={m.rating === 1 ? 'primary' : 'text'} icon={<LikeOutlined />} disabled={!!m.rating} onClick={() => rate(m, 1)} /></Tooltip>
                      <Tooltip title="Wrong or unhelpful"><Button size="small" type={m.rating === -1 ? 'primary' : 'text'} danger={m.rating === -1} icon={<DislikeOutlined />} disabled={!!m.rating} onClick={() => rate(m, -1)} /></Tooltip>
                    </Space>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      <div style={{ borderTop: '1px solid #f0f0f0', padding: 12 }}>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 8 }} closable onClose={() => setError(null)} />}
        <Space.Compact style={{ width: '100%' }}>
          <Input.TextArea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault();
                ask();
              }
            }}
            placeholder="Ask a question (Enter to send)"
            autoSize={{ minRows: 1, maxRows: 4 }}
            maxLength={1000}
            disabled={busy}
          />
          <Button type="primary" icon={<SendOutlined />} loading={busy} onClick={ask} />
        </Space.Compact>
      </div>
    </Drawer>
  );
}
