import { PageHeader } from '../page-header';

/**
 * Roadmap — the modules the governança shell advertises before they exist.
 *
 * These modules have NO backend, contract or operational data yet — they are
 * shown as honest roadmap cards (objective, planned features, real development
 * state), never as available pages. A module does NOT appear as available here
 * until it has a real route, a contract and a working surface.
 *
 * The per-module state is derived from what the codebase actually ships today:
 * nothing is invented for a module that has no implementation.
 */

interface RoadmapModule {
  id: string;
  icon: string;
  name: string;
  objective: string;
  plannedFeatures: string[];
  state: 'not-started' | 'planned' | 'designed';
  stateLabel: string;
  todayWhatExists: string;
}

const ROADMAP_MODULES: readonly RoadmapModule[] = [
  {
    id: 'reports',
    icon: '▥',
    name: 'Relatórios',
    objective: 'Relatórios operacionais e executivos a partir dos eventos, auditorias e dados de operação já registrados.',
    plannedFeatures: [
      'Relatórios operacionais por escopo (organizadores, eventos, financeiros)',
      'Exportação CSV/PDF de relatórios autorizados',
      'Dashboards executivos com SLA e SLA por operação',
      'Relatórios pré-definidos por perfil (não pelo próprio operador)',
    ],
    state: 'not-started',
    stateLabel: 'Não implementado',
    todayWhatExists: 'Catálogo de permissões reports.operational.read e reports.export existe, mas não há service, contrato ou tela.',
  },
  {
    id: 'notifications',
    icon: '◐',
    name: 'Notificações',
    objective: 'Avisos e entregas dos eventos sensíveis da operação — falhas de login, ações administrativas, alterações de permissão.',
    plannedFeatures: [
      'Feed de notificações em-app por escopo',
      'Entrega por e-mail ou webhook para eventos sensíveis',
      'Preferências por perfil (MASTER_ADMIN, operadores)',
      'Rastreabilidade das entregas (nunca segredos)',
    ],
    state: 'not-started',
    stateLabel: 'Não implementado',
    todayWhatExists: 'Nenhum service, contrato ou tela de notificações existe no momento.',
  },
  {
    id: 'settings',
    icon: '⚙',
    name: 'Configurações',
    objective: 'Configuração runtime da plataforma — parâmetros de operação, marca e comportamento — controlada e auditada.',
    plannedFeatures: [
      'Definição de parâmetros por perfil (operacional, financeiro, auditoria)',
      'Alterações com trilha de auditoria e revisão',
      'Escopo por ambiente (homologação ≠ produção)',
    ],
    state: 'not-started',
    stateLabel: 'Não implementado',
    todayWhatExists: 'Catálogo de permissões settings.read e settings.update existe, mas não há service, contrato ou tela.',
  },
  {
    id: 'support',
    icon: '?',
    name: 'Suporte',
    objective: 'Atendimento operacional — fila de chamados e notas internas para cobrar validações, aprovações e problemas da operação.',
    plannedFeatures: [
      'Fila de chamados (criação, atribuição, transições)',
      'Notas internas por chamada (sem segredos)',
      'Atribuição por perfil de atendimento',
    ],
    state: 'not-started',
    stateLabel: 'Não implementado',
    todayWhatExists: 'Catálogo de permissões support.* existe (5 permissões), mas não há service, contrato ou tela.',
  },
];

export function RoadmapPage() {
  return (
    <>
      <PageHeader
        eyebrow="Governança"
        title="Roadmap"
        description="Módulos previstos na governança, com objetivo, funcionalidades planejadas e estado real de desenvolvimento. Nada aparece como disponível antes disso."
      />

      <section className="mp-admin-section" aria-labelledby="roadmap-note-title">
        <h2 id="roadmap-note-title" className="mp-eyebrow">Estado real dos módulos</h2>
        <p className="muted" style={{ margin: 0 }}>
          Cada módulo abaixo mostra o que existe hoje e o que está planejado. Módulos que ainda não
          têm service, contrato ou tela não são exibidos como disponíveis — o selo <strong>EM BREVE</strong>
          indica exatamente esse estado. Para acompanhar a evolução, veja os demais módulos operacionais em Operação e Governança.
        </p>
      </section>

      <div className="mp-roadmap-grid">
        {ROADMAP_MODULES.map((module) => (
          <article key={module.id} className="mp-roadmap-card" aria-labelledby={`roadmap-${module.id}`}>
            <header className="mp-roadmap-card-head">
              <span className="mp-roadmap-card-icon" aria-hidden="true">{module.icon}</span>
              <div>
                <h3 id={`roadmap-${module.id}`}>{module.name}</h3>
                <span className="badge">{module.stateLabel}</span>
              </div>
            </header>
            <p className="mp-roadmap-objective">{module.objective}</p>
            <div className="mp-roadmap-features">
              <p className="mp-roadmap-features-label">Funcionalidades planejadas</p>
              <ul>
                {module.plannedFeatures.map((feature) => <li key={feature}>{feature}</li>)}
              </ul>
            </div>
            <div className="mp-roadmap-status">
              <p className="mp-roadmap-status-label">Estado real hoje</p>
              <p className="muted" style={{ margin: 0 }}>{module.todayWhatExists}</p>
            </div>
          </article>
        ))}
      </div>

      <footer className="mp-admin-footnote">
        Roadmap interno e documental — não representa compromisso de entrega nem disponibilidade operacional.
        Para avançar um módulo, o caminho é: service + contrato + tela + auditoria + testes, nesta ordem.
      </footer>
    </>
  );
}
