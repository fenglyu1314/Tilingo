import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PreviewWindow } from './preview/PreviewWindow';
import { bootstrapTheme } from './theme/store';
import './styles.css';

bootstrapTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreviewWindow />
  </StrictMode>,
);
