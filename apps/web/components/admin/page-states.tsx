import type { ReactNode } from 'react';

/**
 * Standardized page states — every page uses the same shapes so operators
 * read the same signal everywhere:
 * loading / partial loading / ready / verified-empty / API failure /
 * invalid response / no permission / busy / completed / not authorized.
 */

export function PageLoading({ label = 'Carregando…' }: { label?: string | undefined }) {
  return (
    <div className="mp-page-state" role="status" aria-live="polite">
      <div className="mp-skeleton mp-skeleton--title" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row mp-skeleton--short" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function PageEmpty({ title, description }: { title: string; description?: string | undefined }) {
  return (
    <div className="mp-page-state mp-empty" role="status">
      <h3 className="mp-empty-title">{title}</h3>
      {description ? <p className="mp-empty-desc">{description}</p> : null}
    </div>
  );
}

export function PageError({ title = 'Falha ao carregar', message, onRetry }: { title?: string; message: string; onRetry?: () => void | undefined }) {
  return (
    <div className="mp-page-state mp-alert mp-alert--with-action" role="alert">
      <div className="mp-alert-body">
        <p className="mp-alert-text"><strong>{title}.</strong> {message}</p>
      </div>
      {onRetry ? <button type="button" className="mp-alert-retry" onClick={onRetry}>Tentar novamente</button> : null}
    </div>
  );
}

export function PageInvalidResponse({ message, onRetry }: { message: string; onRetry?: () => void | undefined }) {
  return (
    <div className="mp-page-state mp-alert mp-alert--with-action" role="alert">
      <div className="mp-alert-body">
        <p className="mp-alert-text"><strong>Resposta inválida do servidor.</strong> {message}</p>
      </div>
      {onRetry ? <button type="button" className="mp-alert-retry" onClick={onRetry}>Tentar novamente</button> : null}
    </div>
  );
}

export function PagePermission({ title, reason }: { title: string; reason: string }) {
  return (
    <div className="mp-page-state mp-admin-denied" role="status">
      <p className="mp-eyebrow">Sem permissão</p>
      <h3 className="mp-admin-denied-title">{title}</h3>
      <p className="muted">{reason}</p>
    </div>
  );
}

export function PageBusy({ label = 'Processando…' }: { label?: string | undefined }) {
  return (
    <div className="mp-page-state mp-busy" role="status" aria-live="polite">
      <span className="mp-syncing-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function PageCompleted({ message }: { message: string }) {
  return (
    <div className="mp-page-state mp-completed" role="status">
      <span aria-hidden="true">✓</span> {message}
    </div>
  );
}

export function PageNotAuthorized({ reason }: { reason: string }) {
  return (
    <div className="mp-page-state mp-not-authorized" role="alert">
      <p className="mp-alert-text"><strong>Ação não autorizada.</strong> {reason}</p>
    </div>
  );
}

export function PageNotice({ children }: { children: ReactNode }) {
  return <div className="mp-page-state mp-page-notice" role="status">{children}</div>;
}
