'use client';

import { useMemo, useState } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { CrmOverview } from './overview';
import { CrmBuyers } from './buyers';
import { CrmSegments } from './segments';
import { CrmCampaigns } from './campaigns';
import { CrmTemplates } from './templates';
import { CrmSuppressions } from './suppressions';
import { CrmAutomations } from './automations';
import { CrmRecovery } from './recovery';
import { CrmProviders } from './providers';

type TabId = 'overview' | 'buyers' | 'segments' | 'campaigns' | 'templates' | 'suppressions' | 'automations' | 'recovery' | 'providers';

const TABS: Array<{ id: TabId; label: string; permission: string }> = [
  { id: 'overview', label: 'Visão geral', permission: 'crm.analytics.read' },
  { id: 'buyers', label: 'Compradores', permission: 'crm.buyers.read' },
  { id: 'segments', label: 'Segmentos', permission: 'crm.segments.read' },
  { id: 'campaigns', label: 'Campanhas', permission: 'crm.campaigns.read' },
  { id: 'templates', label: 'Templates', permission: 'crm.campaigns.read' },
  { id: 'suppressions', label: 'Supressões', permission: 'crm.admin.manage' },
  { id: 'automations', label: 'Automações', permission: 'crm.automations.read' },
  { id: 'recovery', label: 'Recuperação', permission: 'crm.buyers.read' },
  { id: 'providers', label: 'Provedores', permission: 'crm.admin.manage' },
];

export function CrmPanel({ session }: { session: SessionResponse }) {
  const visible = useMemo(() => TABS.filter((tab) => session.permissions.includes(tab.permission)), [session.permissions]);
  const [active, setActive] = useState<TabId>(visible[0]?.id ?? 'overview');
  const activeTab = visible.some((tab) => tab.id === active) ? active : (visible[0]?.id ?? 'overview');
  const canInternalReports = session.permissions.includes('crm.admin.manage');

  if (visible.length === 0) {
    return <section className="mp-admin-section" aria-labelledby="crm-title"><h2 id="crm-title">CRM</h2><p className="muted">Sem permissões de CRM nesta conta.</p></section>;
  }

  return (
    <>
      <div className="actions" role="tablist" aria-label="Seções do CRM" style={{ margin: '8px 0 4px', flexWrap: 'wrap' }}>
        {visible.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={activeTab === tab.id}
            onClick={() => setActive(tab.id)}
            className={activeTab === tab.id ? undefined : 'secondary'}
            style={activeTab === tab.id ? { fontWeight: 800 } : undefined}
          >{tab.label}</button>
        ))}
      </div>
      <div role="tabpanel">
        {activeTab === 'overview' && <CrmOverview canReadInternalReports={canInternalReports} />}
        {activeTab === 'buyers' && <CrmBuyers session={session} />}
        {activeTab === 'segments' && <CrmSegments session={session} />}
        {activeTab === 'campaigns' && <CrmCampaigns session={session} />}
        {activeTab === 'templates' && <CrmTemplates session={session} />}
        {activeTab === 'suppressions' && <CrmSuppressions session={session} />}
        {activeTab === 'automations' && <CrmAutomations session={session} />}
        {activeTab === 'recovery' && <CrmRecovery session={session} />}
        {activeTab === 'providers' && <CrmProviders session={session} />}
      </div>
    </>
  );
}
