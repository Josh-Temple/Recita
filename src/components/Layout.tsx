import type { ReactNode } from 'react';

interface LayoutProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Layout({ title, subtitle, actions, children }: LayoutProps): JSX.Element {
  return (
    <div className="app-shell">
      <header className="page-header page-divider">
        <div>
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {actions ? <div>{actions}</div> : null}
      </header>
      <main>{children}</main>
    </div>
  );
}
