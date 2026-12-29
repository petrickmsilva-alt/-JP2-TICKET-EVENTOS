import { ApiError } from './api';

/**
 * Admin-facing error formatter.
 *
 * Every failure the operator sees is readable and actionable (pt-BR) — never a raw
 * `[CODE]` tag. Technical details (server detail, bounded validation issues,
 * correlation id) are kept visible — never hidden.
 */

const KNOWN_CODES: Record<string, string> = {
  VALIDATION_ERROR: 'Os dados enviados não são válidos.',
  UNAUTHORIZED: 'Sessão inválida ou expirada. Faça login novamente.',
  FORBIDDEN: 'Você não tem permissão para esta operação.',
  NOT_FOUND: 'O recurso solicitado não foi encontrado.',
  CONFLICT: 'A operação não pôde ser concluída agora. Atualize e tente novamente.',
  RATE_LIMITED: 'Muitas tentativas. Aguarde um instante e tente novamente.',
  INTERNAL_ERROR: 'Erro interno do servidor.',
  NOT_AVAILABLE: 'Serviço indisponível no momento.',
  INVALID_RESPONSE: 'Resposta inválida do servidor — a fonte está indisponível.',
};

function describeIssue(issue: { path: string; message: string }): string {
  const path = issue.path?.trim() ? issue.path.trim() : null;
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Maps an error to a safe, operator-readable message.
 * - ApiError → known message + bounded validation issues + correlation ref
 * - other Errors → their message
 * - unknown → fallback
 */
export function adminErrorMessage(error: unknown, fallback = 'Não foi possível concluir a operação.'): string {
  if (error instanceof ApiError) {
    const { code, detail, correlationId, issues } = error.problem;
    const base = KNOWN_CODES[code] ?? (detail && detail.trim() ? detail.trim() : fallback);
    const segments = [base];
    if (issues && issues.length) {
      const bounded = issues.slice(0, 4);
      const visible = bounded.map(describeIssue).join('; ');
      const hidden = issues.length - bounded.length;
      segments.push(`Itens inválidos: ${visible}${hidden > 0 ? ` (+${hidden} a mais)` : ''}`);
    }
    if (correlationId) segments.push(`referência ${correlationId}`);
    return segments.join(' ');
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}
