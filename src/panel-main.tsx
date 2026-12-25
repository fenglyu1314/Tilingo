import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PanelWindow } from './panels/PanelWindow';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PanelWindow />
  </StrictMode>,
);
