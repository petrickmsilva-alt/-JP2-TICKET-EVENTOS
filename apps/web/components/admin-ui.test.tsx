import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyState, ErrorAlert, KpiCard, LoadingState, StatusPill, SectionHead } from './admin-ui';

describe('admin-ui primitives', () => {
  it('StatusPill maps known and unknown statuses to tones', () => {
    const html = renderToStaticMarkup(<StatusPill status="PUBLISHED" />);
    expect(html).toContain('mp-pill--success');
    expect(html).toContain('PUBLISHED');
    const unknown = renderToStaticMarkup(<StatusPill status="SOMETHING_NEW" />);
    expect(unknown).toContain('mp-pill--info');
    const empty = renderToStaticMarkup(<StatusPill status={null} />);
    expect(empty).toContain('—');
  });

  it('StatusPill accepts label overrides', () => {
    const html = renderToStaticMarkup(<StatusPill status="PENDING_APPROVAL" labels={{ PENDING_APPROVAL: 'Pendente' }} />);
    expect(html).toContain('Pendente');
  });

  it('KpiCard renders label/value/sub and tone', () => {
    const html = renderToStaticMarkup(<KpiCard label="Publicados" value={7} sub="de 10 no escopo" tone="success" />);
    expect(html).toContain('Publicados');
    expect(html).toContain('7');
    expect(html).toContain('de 10 no escopo');
    expect(html).toContain('mp-kpi--success');
  });

  it('EmptyState renders a non-interactive status region', () => {
    const html = renderToStaticMarkup(<EmptyState title="Nada por aqui" description="Sem registros no escopo." />);
    expect(html).toContain('Nada por aqui');
    expect(html).toContain('role="status"');
    // never fakes data
    expect(html).not.toContain('class="mp-kpi"');
  });

  it('LoadingState exposes the label via sr-only text', () => {
    const html = renderToStaticMarkup(<LoadingState label="Carregando visão geral…" />);
    expect(html).toContain('Carregando visão geral');
    expect(html).toContain('role="status"');
  });

  it('ErrorAlert renders role=alert and an optional retry button', () => {
    const withRetry = renderToStaticMarkup(<ErrorAlert message="Falha" onRetry={() => undefined} />);
    expect(withRetry).toContain('role="alert"');
    expect(withRetry).toContain('Tentar novamente');
    const withoutRetry = renderToStaticMarkup(<ErrorAlert message="Falha" />);
    expect(withoutRetry).not.toContain('Tentar novamente');
  });

  it('SectionHead renders the heading id for aria-labelledby wiring', () => {
    const html = renderToStaticMarkup(<SectionHead eyebrow="Operação" title="Título" headingId="sec-title" description="Descrição" />);
    expect(html).toContain('id="sec-title"');
    expect(html).toContain('Operação');
    expect(html).toContain('Título');
    expect(html).toContain('Descrição');
  });
});
