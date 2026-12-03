import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, Descriptions, Result, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import api from '../../services/api.js';
import { Brand } from '../../components/ui.jsx';

/** Public page opened by the certificate's QR code. */
export default function VerifyCertificate() {
  const { code } = useParams();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['verify', code],
    queryFn: () => api.get(`/verify/${encodeURIComponent(code)}`).then((r) => r.data.certificate),
    retry: false,
  });

  return (
    <div className="mw-center-screen mw-glow">
      <div style={{ marginBottom: 24, textAlign: 'center' }}><Brand to="/" sub="Certificate verification" /></div>
      <Card style={{ width: '100%', maxWidth: 560, borderRadius: 24 }} styles={{ body: { padding: 32 } }}>
        {isLoading && <Spin />}
        {isError && <Result status="warning" title="Certificate not found" subTitle="Check the code and try again." />}
        {data && (
          <Result
            status={data.status === 'valid' ? 'success' : 'error'}
            title={data.status === 'valid' ? 'Valid certificate' : 'This certificate has been revoked'}
            extra={
              <Descriptions column={1} bordered size="small">
                <Descriptions.Item label="Name">{data.learnerName}</Descriptions.Item>
                <Descriptions.Item label="Certificate">{data.title}</Descriptions.Item>
                <Descriptions.Item label="Program">{data.program}</Descriptions.Item>
                <Descriptions.Item label="Issued">{dayjs(data.issuedAt).format('DD MMM YYYY')}</Descriptions.Item>
                {data.pilot && (
                  <Descriptions.Item label="Note">
                    <Tag color="blue">Pilot</Tag> Issued during the pilot, before scoring was confirmed by a sales lead.
                  </Descriptions.Item>
                )}
              </Descriptions>
            }
          />
        )}
      </Card>
    </div>
  );
}
