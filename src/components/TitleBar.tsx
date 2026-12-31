import { useEffect, useState } from 'react';
import { api } from '../lib/ipc';

const controlClass = 'flex h-full w-11 cursor-pointer items-center justify-center hover:bg-secondary focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2';

export default function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const off = api.windowControls.onMaximized(setMaximized);
    void api.windowControls.isMaximized().then(setMaximized);
    return off;
  }, []);

  const restoreLabel = maximized ? 'Restore' : 'Maximize';

  return (
    <div className="title-bar flex h-9 shrink-0 select-none items-center border-b bg-sidebar text-sidebar-foreground">
      <button
        type="button"
        className={controlClass}
        aria-label="Application menu"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onMouseDown={(event) => event.preventDefault()}
        onClick={async (event) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMenuOpen(true);
          try {
            await api.windowControls.openMenu(left, bottom);
          } finally {
            setMenuOpen(false);
          }
        }}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor">
          <path d="M2 4h12M2 8h12M2 12h12" />
        </svg>
      </button>
      <span className="flex-1 truncate pl-2 text-xs font-semibold">OTP Automation</span>
      <button type="button" className={controlClass} aria-label="Minimize" title="Minimize" onClick={() => void api.windowControls.minimize()}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
          <path d="M1 6.5h10" />
        </svg>
      </button>
      <button type="button" className={controlClass} aria-label={restoreLabel} title={restoreLabel} onClick={() => void api.windowControls.toggleMaximize()}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
          {maximized ? <path d="M4.5 3.5v-2h6v6h-2M1.5 4.5h6v6h-6z" /> : <rect x="1.5" y="1.5" width="9" height="9" />}
        </svg>
      </button>
      <button type="button" className={`${controlClass} hover:bg-destructive hover:text-destructive-foreground`} aria-label="Close" title="Close" onClick={() => void api.windowControls.close()}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
          <path d="m1.5 1.5 9 9m0-9-9 9" />
        </svg>
      </button>
    </div>
  );
}
