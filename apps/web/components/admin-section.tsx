import type { ReactNode } from 'react';
import { SectionHead } from './admin-ui';

interface AdminSectionProps {
  id: string;
  title: string;
  eyebrow?: string | undefined;
  description?: string | undefined;
  actions?: ReactNode | undefined;
  children: ReactNode;
}

/** Consistent section shell for the admin shell: header + action slot + body. */
export function AdminSection({ id, title, eyebrow, description, actions, children }: AdminSectionProps) {
  return (
    <section id={id} className="mp-admin-section" aria-labelledby={`${id}-section-title`}>
      <SectionHead
        eyebrow={eyebrow}
        title={title}
        description={description}
        actions={actions}
        headingId={`${id}-section-title`}
      />
      {children}
    </section>
  );
}
