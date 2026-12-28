import type { ReactNode } from 'react';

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
      <div className="mp-admin-section-head">
        <div>
          {eyebrow && <p className="mp-eyebrow">{eyebrow}</p>}
          <h2 id={`${id}-section-title`}>{title}</h2>
          {description && <p className="muted mp-admin-section-desc">{description}</p>}
        </div>
        {actions && <div className="mp-admin-section-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
