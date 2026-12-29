import type { ReactNode } from 'react';

interface PageHeaderProps {
  eyebrow?: string | undefined;
  title: string;
  description?: string | undefined;
  actions?: ReactNode | undefined;
  className?: string | undefined;
}

/**
 * Command-center page header — institutional, compact, honest about scope.
 * The page never competes with the identity; it states what this module owns.
 */
export function PageHeader({ eyebrow, title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={`mp-page-head${className ? ` ${className}` : ''}`}>
      <div className="mp-page-head-text">
        {eyebrow ? <p className="mp-eyebrow">{eyebrow}</p> : null}
        <h2 className="mp-page-title">{title}</h2>
        {description ? <p className="mp-page-desc">{description}</p> : null}
      </div>
      {actions ? <div className="mp-page-actions">{actions}</div> : null}
    </div>
  );
}
