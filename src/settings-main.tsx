import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsWindow } from './settings/SettingsWindow';
import { bootstrapTheme } from './theme/store';
import './styles.css';

bootstrapTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsWindow />
  </StrictMode>,
);
