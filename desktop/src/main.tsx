import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { HudOverlay } from './HudOverlay';
import './styles.css';

const RootRouter: React.FC = () => {
  const [isHud, setIsHud] = useState(() => window.location.hash === '#hud');

  useEffect(() => {
    const onHash = () => setIsHud(window.location.hash === '#hud');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return isHud ? <HudOverlay /> : <App />;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
