import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';

export default function Home() {
  return (
    <Layout
      title="reData"
      description="Documentation for reData — a self-hosted storage service for hardware test data.">
      <main className="container" style={{padding: '4rem 1.5rem', maxWidth: 720, margin: '0 auto'}}>
        <h1 style={{marginBottom: '0.5rem'}}>reData</h1>
        <p style={{fontSize: '1.15rem', opacity: 0.85}}>
          Self-hosted storage for hardware test data: runs, run metadata, and
          (planned) blobs and timeseries.
        </p>
        <p>
          <Link to="/docs/" style={{fontWeight: 600}}>
            Read the docs →
          </Link>
        </p>
        <blockquote
          style={{
            borderLeft: '4px solid var(--ifm-color-primary)',
            paddingLeft: '1rem',
            marginTop: '2rem',
            opacity: 0.9,
          }}>
          <strong>These docs are a contract.</strong> They describe only
          features that exist and are verified to work — nothing planned,
          nothing aspirational. See the{' '}
          <Link to="/docs/docs-policy">docs policy</Link> for the rules.
        </blockquote>
      </main>
    </Layout>
  );
}
