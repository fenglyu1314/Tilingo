import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PanelWindow } from './panels/PanelWindow';
import { bootstrapTheme } from './theme/store';
import './styles.css';

bootstrapTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PanelWindow />
  </StrictMode>,
);
