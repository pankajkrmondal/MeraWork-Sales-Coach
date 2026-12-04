import { useEffect, useRef, useState } from 'react';
import {
  Alert, App, Breadcrumb, Button, Card, Col, Grid, Input, Popconfirm, Result, Row, Space, Spin, Steps, Tag, Tooltip, Typography,
} from 'antd';
import { DislikeOutlined, LikeOutlined, PhoneOutlined, SendOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api, { errorMessage, postStream } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { BuyerCard, END_REASON } from './RoleplayHub.jsx';
import Scorecard from '../../components/Scorecard.jsx';

/** Scorecard of an ended call; the page refreshes it while scoring runs. */
function SessionScorecard({ sessionId, programId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['roleplay-evaluation', sessionId],
    queryFn: () => api.get(`/learn/roleplay/sessions/${sessionId}/evaluation`).then((r) => r.data),
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.scorable && (!d.evaluation || d.evaluation.status === 'pending') ? 4000 : false;
    },
  });
  useEffect(() => {
    if (data?.evaluation?.status === 'done') {
      queryClient.invalidateQueries({ queryKey: ['roleplay-hub', programId] });
      queryClient.invalidateQueries({ queryKey: ['readiness', programId] });
    }
  }, [data?.evaluation?.status, programId, queryClient]);

  async function retry() {
    setRetrying(true);
    try {
      await api.post(`/learn/roleplay/sessions/${sessionId}/evaluation`);
      await queryClient.invalidateQueries({ queryKey: ['roleplay-evaluation', sessionId] });
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setRetrying(false);
    }
  }

  if (error) return <Alert type="error" showIcon message={errorMessage(error)} />;
  if (!data) return <Spin />;
  return <Scorecard evaluation={data.evaluation} scorable={data.scorable} reason={data.reason} onRetry={retry} retrying={retrying} />;
}

const STAGES = ['discovery', 'pitch', 'objections', 'close'];
const STAGE_HELP = {
  discovery: 'Learn about the buyer',
  pitch: 'Link the product to their problems',
  objections: 'Handle their concerns',
  close: 'Agree a next step',
};

/** A roleplay call (doc 09 step 5.2): the buyer's replies stream in; the state line never reaches the page. */
export default function RoleplaySession() {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState([]);
  const [state, setState] = useState(null); // { status, stage, end_reason, learnerTurns, turnCap }
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [ratings, setRatings] = useState({});
  const screens = Grid.useBreakpoint();
  const abortRef = useRef(null);
  const listRef = useRef(null); // the scrolling message list
  const scrolledRef = useRef(false);

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['roleplay-session', sessionId],
    queryFn: () => api.get(`/learn/roleplay/sessions/${sessionId}`).then((r) => r.data),
  });
  useEffect(() => {
    if (!data) return;
    setTurns(data.turns);
    setState(data.session);
  }, [data]);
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
  }, [turns]);
  useEffect(() => () => abortRef.current?.abort(), []);

  if (isLoading || !state) return loadError ? <Alert type="error" showIcon message={errorMessage(loadError)} /> : <Spin />;
  const { persona } = data;
  const own = data.session.user?.id === user.id;
  const active = state.status === 'active' && own;
  const refreshLists = () => {
    queryClient.invalidateQueries({ queryKey: ['roleplay-hub', data.session.programId] });
    queryClient.invalidateQueries({ queryKey: ['roleplay-session', sessionId] });
  };

  async function send() {
    const said = text.trim();
    if (!said || busy) return;
    setText('');
    setError(null);
    setBusy(true);
    setTurns((t) => [...t, { speaker: 'learner', content: said, pending: true }, { speaker: 'counterpart', content: '', pending: true }]);
    const updateLast = (fn) => setTurns((t) => [...t.slice(0, -1), fn(t[t.length - 1])]);
    abortRef.current = new AbortController();
    try {
      await postStream(
        `/learn/roleplay/sessions/${sessionId}/turns`,
        { text: said },
        (event, payload) => {
          if (event === 'delta') updateLast((b) => ({ ...b, content: b.content + payload.text }));
          else if (event === 'done') {
            setTurns((t) => [...t.slice(0, -2), { ...t[t.length - 2], pending: false }, { ...payload.turn, pending: false }]);
            setState((s) => ({ ...s, ...payload.session }));
            if (payload.session.status !== 'active') refreshLists();
          } else if (event === 'error') throw new Error(payload.message);
        },
        { signal: abortRef.current.signal },
      );
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(errorMessage(err));
        setTurns((t) => t.slice(0, -2)); // nothing was saved or counted
        setText(said);
      }
    } finally {
      setBusy(false);
    }
  }

  async function endCall() {
    try {
      const r = await api.post(`/learn/roleplay/sessions/${sessionId}/finish`);
      setState(r.data.session);
      refreshLists();
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  async function rate(turn, rating) {
    try {
      await api.post('/feedback', { target_type: 'roleplay_turn', target_id: turn.id, rating });
      setRatings((r) => ({ ...r, [turn.id]: rating }));
      message.success(rating > 0 ? 'Thanks for the feedback' : 'Thanks. We will review this reply.');
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  const stageIndex = Math.max(0, STAGES.indexOf(state.stage));
  const ended = END_REASON[state.end_reason];

  return (
    <>
      <Breadcrumb
        style={{ marginBottom: 12 }}
        items={[
          { title: <Link to="/learn">Learn</Link> },
          { title: <Link to={`/learn/programs/${data.session.programId}/roleplay`}>Roleplay</Link> },
          { title: persona.name },
        ]}
      />
      <Row gutter={16}>
        {/* Below lg the chat comes first and the buyer details follow it */}
        <Col xs={{ span: 24, order: 2 }} lg={{ span: 8, order: 1 }} style={{ marginBottom: 16 }}>
          <Space direction="vertical" style={{ width: '100%' }}>
            <Space wrap>
              <Tag color={state.mode === 'certification' ? 'purple' : 'blue'}>{state.mode}</Tag>
              {state.is_preview && <Tag>admin preview</Tag>}
              {!own && <Tag color="gold">transcript of {data.session.user?.name}</Tag>}
            </Space>
            <BuyerCard persona={persona} />
            {persona.company?.about && <Typography.Paragraph type="secondary">{persona.company.about}</Typography.Paragraph>}
            <Card size="small" title="Where the call is">
              <Steps
                direction="vertical"
                size="small"
                current={stageIndex}
                items={STAGES.map((s) => ({ title: s[0].toUpperCase() + s.slice(1), description: STAGE_HELP[s] }))}
              />
              <Typography.Text type="secondary">{state.learnerTurns}/{state.turnCap} of your messages used</Typography.Text>
            </Card>
          </Space>
        </Col>
        <Col xs={{ span: 24, order: 1 }} lg={{ span: 16, order: 2 }} style={{ marginBottom: 16 }}>
          <Card
            title={(
              <Space direction="vertical" size={0}>
                <Space><PhoneOutlined />{`Call with ${persona.name}`}</Space>
                {/* The side column sits below the chat on small screens, so repeat the essentials here */}
                {!screens.lg && (
                  <Space size={6} style={{ fontWeight: 400, fontSize: 12 }}>
                    <Tag color={state.mode === 'certification' ? 'purple' : 'blue'} style={{ marginInlineEnd: 0 }}>{state.mode}</Tag>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{state.learnerTurns}/{state.turnCap} messages</Typography.Text>
                  </Space>
                )}
              </Space>
            )}
            extra={active && (
              <Popconfirm title="End this call?" description="You cannot continue it afterwards." okText="End call" onConfirm={endCall} disabled={busy}>
                <Button danger disabled={busy}>End call</Button>
              </Popconfirm>
            )}
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '62vh', padding: 0 } }}
          >
            <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
              {turns.length === 0 && (
                <Typography.Paragraph type="secondary" style={{ textAlign: 'center', marginTop: 24 }}>
                  You open the call. Introduce yourself and start finding out what {persona.name.split(' ')[0]} needs.
                </Typography.Paragraph>
              )}
              {turns.map((t, i) => (
                <div key={t.id || `p${i}`} style={{ display: 'flex', justifyContent: t.speaker === 'learner' ? 'flex-end' : 'flex-start', marginBottom: 12 }}>
                  <div style={{ maxWidth: '82%', padding: '8px 12px', borderRadius: 14, background: t.speaker === 'learner' ? '#F1EEFF' : '#F5F5F9' }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t.speaker === 'learner' ? 'You' : persona.name}</Typography.Text>
                    <div style={{ whiteSpace: 'pre-wrap' }}>
                      {t.content || <Typography.Text type="secondary">…</Typography.Text>}
                    </div>
                    {t.speaker === 'counterpart' && t.id && own && (
                      <Space size={0}>
                        <Tooltip title="Realistic reply"><Button size="small" type="text" icon={<LikeOutlined />} disabled={!!ratings[t.id]} onClick={() => rate(t, 1)} /></Tooltip>
                        <Tooltip title="Unrealistic or wrong"><Button size="small" type="text" danger={ratings[t.id] === -1} icon={<DislikeOutlined />} disabled={!!ratings[t.id]} onClick={() => rate(t, -1)} /></Tooltip>
                      </Space>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ borderTop: '1px solid #f0f0f0', padding: 12 }}>
              {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 8 }} closable onClose={() => setError(null)} />}
              {active ? (
                <Space.Compact style={{ width: '100%' }}>
                  <Input.TextArea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onPressEnter={(e) => {
                      if (!e.shiftKey) {
                        e.preventDefault();
                        send();
                      }
                    }}
                    placeholder="Type what you say to the buyer (Enter to send)"
                    autoSize={{ minRows: 1, maxRows: 5 }}
                    maxLength={2000}
                    disabled={busy}
                  />
                  <Button type="primary" icon={<SendOutlined />} loading={busy} onClick={send} />
                </Space.Compact>
              ) : (
                <Result
                  status={state.end_reason === 'next_step' ? 'success' : 'info'}
                  title={state.status === 'active' ? 'Call in progress' : `Call ended: ${ended?.text || state.status}`}
                  subTitle={state.status === 'active' ? null : 'Your scorecard is below.'}
                  extra={(
                    <Space wrap style={{ justifyContent: 'center' }}>
                      <Button onClick={() => navigate(`/learn/programs/${data.session.programId}/roleplay`)}>Back to roleplay</Button>
                      {own && <Button onClick={() => navigate(`/learn/programs/${data.session.programId}/readiness`)}>My readiness</Button>}
                    </Space>
                  )}
                  // Compact on small screens so the transcript keeps most of the card
                  className={screens.lg ? undefined : 'mw-result-compact'}
                  style={{ padding: 8 }}
                />
              )}
            </div>
          </Card>
        </Col>
      </Row>
      {state.status !== 'active' && (
        <div style={{ marginTop: 16 }}>
          <SessionScorecard sessionId={sessionId} programId={data.session.programId} />
        </div>
      )}
    </>
  );
}
