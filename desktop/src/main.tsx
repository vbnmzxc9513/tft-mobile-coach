import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { HudOverlay } from './HudOverlay';
import './styles.css';

const isHudWindow = window.location.hash === '#hud';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{isHudWindow ? <HudOverlay /> : <App />}</React.StrictMode>
);
