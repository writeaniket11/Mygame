'use client';

import { GameProvider } from '@/components/game/GameProvider';
import { ToastProvider } from '@/components/ui/Toasts';
import Sidebar from './Sidebar';
import RightPanel from './RightPanel';

export default function GameShell({ children }) {
  return (
    <ToastProvider>
      <GameProvider>
        <div className="shell">
          <Sidebar />
          <main className="main" id="main">{children}</main>
          <RightPanel />
        </div>
      </GameProvider>
    </ToastProvider>
  );
}
