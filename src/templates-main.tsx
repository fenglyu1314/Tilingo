import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TemplatesWindow } from './templates/TemplatesWindow';
import { bootstrapTheme } from './theme/store';
import './styles.css';

bootstrapTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TemplatesWindow />
  </StrictMode>,
);
